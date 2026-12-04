import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, relative, resolve, sep } from 'node:path';
import { loadBrandKit } from '../brand/kit.js';
import type { CliDeps } from '../cli/deps.js';
import { listApps, loadApp } from '../config/load.js';
import { isGoogleImageUrl } from '../play/client.js';
import type { ImageType, Lang, PlayListing } from '../types.js';
import { cacheRoot, getDashboardData, NotFoundError, readCache } from './data.js';
import { escapeHtml, renderAppPage, renderAppsPage } from './render.js';

export interface ActionResult { ok: boolean; message: string; url?: string }
export type EditHandler = (appId: string, body: { lang: Lang; fields: Partial<PlayListing> }) => Promise<ActionResult>;
export type PrHandler = (appId: string) => Promise<ActionResult>;
export type StudioHandler = (appId: string, body: { apk: string }) => Promise<ActionResult>;

export interface UiServer { url: string; csrf: string; close(): Promise<void> }

const MAX_BODY = 256 * 1024;
const CSP = "default-src 'self'; img-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'";
// Case-sensitive except for the extension.
const FILE_RE = /^apps\/[^/]+\/graphics\/(?:[^/]+\/)*[^/]+\.(?:[pP][nN][gG]|[jJ][pP][eE]?[gG]|[mM][pP]4)$/;
const FILE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.mp4': 'video/mp4' };
const IMAGE_TYPES = new Set<string>(['phoneScreenshots', 'featureGraphic', 'icon']);
const LIVE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const EDIT_FIELDS = ['title', 'shortDescription', 'fullDescription'] as const;
const NO_APK = 'Pass the release APK path to open the studio.';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

const sendJson = (res: ServerResponse, status: number, r: ActionResult) =>
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(r));

function sendPage(res: ServerResponse, status: number, title: string, message: string): void {
  send(res, status, 'text/html; charset=utf-8', `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><p><a href="/">Back to all apps</a></p></main></body></html>`);
}

/** Kind of the bytes, from their magic number; undefined when not an image we serve. */
function sniffImage(b: Buffer): string | undefined {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 4 && b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif';
  return undefined;
}

/** The whole body, or null when it is over the cap. Over-cap bodies are drained without being kept. */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolvePromise, reject) => {
    let over = Number(req.headers['content-length']) > MAX_BODY;
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > MAX_BODY) {
        over = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolvePromise(over ? null : Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Decodes path segments; any segment that is empty, a dot segment, or hides a separator or NUL fails. */
function decodeSegments(raw: string): string[] | null {
  const out: string[] = [];
  for (const s of raw.split('/')) {
    let v: string;
    try {
      v = decodeURIComponent(s);
    } catch {
      return null;
    }
    if (!v || v === '.' || v === '..' || /[/\\\0]/.test(v)) return null;
    out.push(v);
  }
  return out;
}

export async function createUiServer(
  d: CliDeps,
  o: { port: number; onEdit: EditHandler; onPr: PrHandler; onStudio: StudioHandler },
): Promise<UiServer> {
  const csrf = randomBytes(32).toString('hex');
  const csrfBytes = Buffer.from(csrf, 'utf8');
  const hubDir = resolve(d.hubDir);
  let port = 0;

  const allowedOrigins = () => new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const allowedHost = (h: string | undefined) => h === `127.0.0.1:${port}` || h === `localhost:${port}`;

  function csrfOk(req: IncomingMessage): boolean {
    const v = req.headers['x-storehub-csrf'];
    if (typeof v !== 'string') return false;
    const b = Buffer.from(v, 'utf8');
    return b.length === csrfBytes.length && timingSafeEqual(b, csrfBytes);
  }

  /** The Origin header when sent (even empty), else the Referer's origin; missing both fails. */
  function originOk(req: IncomingMessage): boolean {
    const allowed = allowedOrigins();
    const origin = req.headers.origin;
    if (origin !== undefined) return allowed.has(origin);
    const referer = req.headers.referer;
    if (!referer) return false;
    try {
      return allowed.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  async function accent(appId?: string): Promise<string> {
    try {
      const appDir = appId ? join(hubDir, 'apps', appId) : join(hubDir, 'brand');
      return (await loadBrandKit(hubDir, appDir)).tokens.colors.accent;
    } catch {
      return ''; // render falls back to its default accent
    }
  }

  async function serveFile(res: ServerResponse, rawRest: string): Promise<void> {
    const notFound = () => sendPage(res, 404, 'Not found', 'No such file.');
    const segs = decodeSegments(rawRest);
    if (!segs) return notFound();
    const rel = segs.join('/');
    if (!FILE_RE.test(rel)) return notFound();
    const abs = resolve(hubDir, rel);
    if (!abs.startsWith(hubDir + sep)) return notFound();
    let real: string;
    let realHub: string;
    try {
      [real, realHub] = await Promise.all([realpath(abs), realpath(hubDir)]);
      if (!(await stat(real)).isFile()) return notFound();
    } catch {
      return notFound();
    }
    // Symlinks must not lead out of the hub or out of graphics/.
    const realRel = relative(realHub, real).split(sep).join('/');
    if (!real.startsWith(realHub + sep) || !FILE_RE.test(realRel)) return notFound();
    const type = FILE_TYPES[extname(real).toLowerCase()];
    if (!type) return notFound();
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
    const stream = createReadStream(real);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  }

  async function serveLiveImage(res: ServerResponse, segs: string[]): Promise<void> {
    const notFound = () => sendPage(res, 404, 'Not found', 'No such live image.');
    const [appId, lang, type, index] = segs as [string, string, string, string];
    if (!IMAGE_TYPES.has(type) || !/^\d{1,4}$/.test(index)) return notFound();
    if (!(await listApps(hubDir)).includes(appId)) return notFound();
    const cached = await readCache(appId);
    const url = cached?.state.images?.[lang]?.[type as ImageType]?.[Number(index)]?.url;
    if (typeof url !== 'string' || !isGoogleImageUrl(url)) return notFound();

    const file = join(cacheRoot(), 'live-images', createHash('sha256').update(url).digest('hex'));
    try {
      const bytes = await readFile(file);
      const t = sniffImage(bytes);
      if (t) return send(res, 200, t, bytes);
    } catch {
      // Not cached yet.
    }
    let fetched: { bytes: Buffer; contentType: string };
    try {
      const app = await loadApp(hubDir, appId);
      fetched = await (await d.playClient(app.stores.play.packageName)).fetchImageBytes(url);
    } catch {
      // Includes images over the 10 MB cap, which the client aborts.
      return sendPage(res, 502, 'Live image unavailable', 'The image could not be read from Google Play.');
    }
    const liveType = fetched.contentType.split(';')[0]!.trim().toLowerCase();
    if (!LIVE_TYPES.has(liveType)) return sendPage(res, 502, 'Live image unavailable', 'Google Play did not return an image.');
    try {
      await mkdir(join(cacheRoot(), 'live-images'), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, fetched.bytes);
      await rename(tmp, file);
    } catch {
      // An unwritable cache must not lose the image just read.
    }
    send(res, 200, liveType, fetched.bytes);
  }

  async function handlePost(req: IncomingMessage, res: ServerResponse, segs: string[] | null): Promise<void> {
    if (!csrfOk(req) || !originOk(req)) {
      req.resume();
      return sendJson(res, 403, { ok: false, message: 'Forbidden.' });
    }
    const raw = await readBody(req);
    if (raw === null) return sendJson(res, 413, { ok: false, message: 'Request body too large.' });
    if (!segs || segs.length !== 3 || segs[0] !== 'apps' || !['edits', 'pr', 'studio'].includes(segs[2]!)) {
      return sendJson(res, 404, { ok: false, message: 'Not found.' });
    }
    let body: unknown;
    try {
      body = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return sendJson(res, 400, { ok: false, message: 'Invalid JSON body.' });
    }
    if (!isObj(body)) return sendJson(res, 400, { ok: false, message: 'Invalid JSON body.' });
    const appId = segs[1]!;
    if (!(await listApps(hubDir)).includes(appId)) return sendJson(res, 404, { ok: false, message: `Unknown app: ${appId}` });

    let run: () => Promise<ActionResult>;
    if (segs[2] === 'edits') {
      const { lang, fields } = body;
      const valid = typeof lang === 'string' && lang !== '' && isObj(fields) &&
        Object.entries(fields).every(([k, v]) => (EDIT_FIELDS as readonly string[]).includes(k) && typeof v === 'string');
      if (!valid) return sendJson(res, 400, { ok: false, message: 'Expected { lang, fields } with text fields only.' });
      const app = await loadApp(hubDir, appId);
      if (!app.stores.play.languages.includes(lang)) {
        return sendJson(res, 422, { ok: false, message: `${lang} is not one of ${app.id}'s languages.` });
      }
      // A fresh object with only the known text fields reaches the handler.
      const picked: Partial<PlayListing> = {};
      for (const f of EDIT_FIELDS) if (typeof fields[f] === 'string') picked[f] = fields[f];
      run = () => o.onEdit(appId, { lang, fields: picked });
    } else if (segs[2] === 'pr') {
      run = () => o.onPr(appId);
    } else {
      const apk = body.apk;
      if (typeof apk !== 'string' || !apk.trim()) return sendJson(res, 422, { ok: false, message: NO_APK });
      run = () => o.onStudio(appId, { apk });
    }
    let r: ActionResult;
    try {
      r = await run();
    } catch (e) {
      return sendJson(res, 500, { ok: false, message: messageOf(e) });
    }
    const out: ActionResult = { ok: r.ok === true, message: String(r.message ?? '') };
    if (typeof r.url === 'string') out.url = r.url;
    sendJson(res, out.ok ? 200 : 422, out);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('content-security-policy', CSP);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'same-origin');
    // DNS-rebinding guard: only our own host names, for every method.
    if (!allowedHost(req.headers.host)) {
      req.resume();
      return sendPage(res, 403, 'Forbidden', 'This dashboard only answers on 127.0.0.1 or localhost.');
    }
    const rawUrl = req.url ?? '/';
    const q = rawUrl.indexOf('?');
    const rawPath = q === -1 ? rawUrl : rawUrl.slice(0, q);
    const query = new URLSearchParams(q === -1 ? '' : rawUrl.slice(q + 1));
    const segs = rawPath === '/' ? [] : decodeSegments(rawPath.slice(1));

    if (req.method === 'POST') return handlePost(req, res, segs);
    if (req.method !== 'GET') {
      req.resume();
      return sendPage(res, 405, 'Method not allowed', 'Only GET and POST are supported.');
    }
    if (rawPath.startsWith('/files/')) return serveFile(res, rawPath.slice('/files/'.length));
    if (segs && segs.length === 0) {
      const data = await getDashboardData(d, {});
      return send(res, 200, 'text/html; charset=utf-8', renderAppsPage(data, { csrf, accent: await accent() }));
    }
    if (segs && segs.length === 2 && segs[0] === 'apps') {
      const appId = segs[1]!;
      let data;
      try {
        data = await getDashboardData(d, { appId, refresh: query.get('refresh') === '1' });
      } catch (e) {
        if (e instanceof NotFoundError) return sendPage(res, 404, 'App not found', `Unknown app: ${appId}`);
        throw e;
      }
      const app = data.apps[0]!;
      const lang = query.get('lang') || app.defaultLanguage;
      return send(res, 200, 'text/html; charset=utf-8', renderAppPage(app, { csrf, accent: await accent(appId), lang }));
    }
    if (segs && segs.length === 5 && segs[0] === 'live-image') return serveLiveImage(res, segs.slice(1));
    sendPage(res, 404, 'Not found', 'No such page.');
  }

  const server = createServer({ requireHostHeader: false }, (req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.destroy();
      // The message only, never a stack.
      if (req.method === 'POST') sendJson(res, 500, { ok: false, message: messageOf(e) });
      else sendPage(res, 500, 'Something went wrong', messageOf(e));
    });
  });

  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(o.port, '127.0.0.1', () => {
      server.off('error', reject);
      resolvePromise();
    });
  });
  port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}`,
    csrf,
    close: () =>
      new Promise<void>((resolvePromise) => {
        server.close(() => resolvePromise());
        server.closeAllConnections();
      }),
  };
}
