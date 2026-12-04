import { cp, mkdir, mkdtemp, readdir, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliDeps } from '../../src/cli/deps.js';
import { readPlayListings } from '../../src/content/listing.js';
import { createPlayClient } from '../../src/play/client.js';
import { createUiServer, type ActionResult } from '../../src/ui/server.js';
import { createFakePlay } from '../helpers/fake-play.js';
import { validImages, writeImages } from '../helpers/images.js';

const NOW = '2026-12-01T00:00:00Z';
const GOOGLE_URL = 'https://play-lh.googleusercontent.com/LIVE-ICON-SECRET';
const LIVE_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('LIVE-PNG-BYTES')]);
const CSP = "default-src 'self'; img-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'";

let cache: string;
const saved = process.env.STOREHUB_CACHE_DIR;
const servers: { close(): Promise<void> }[] = [];
beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), 'storehub-cache-'));
  process.env.STOREHUB_CACHE_DIR = cache;
});
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  if (saved === undefined) delete process.env.STOREHUB_CACHE_DIR;
  else process.env.STOREHUB_CACHE_DIR = saved;
});

interface Calls { edit: unknown[][]; pr: unknown[][]; studio: unknown[][]; imageFetches: { url: string; auth: string | null }[] }

async function start(o: { iconUrl?: string; onEdit?: () => Promise<ActionResult> } = {}) {
  const hubDir = await mkdtemp(join(tmpdir(), 'storehub-'));
  await cp(join(import.meta.dirname, '../fixtures/hub'), hubDir, { recursive: true });
  const appDir = join(hubDir, 'apps', 'muazzin');
  await writeImages(appDir, 'en-US', await validImages());
  const en = join(appDir, 'graphics', 'play', 'en-US');
  await writeFile(join(en, 'notes.yml'), 'secret: 1\n');
  // Symlinks named like graphics images that point out of graphics/, and out of the hub.
  await symlink(join(appDir, 'app.yml'), join(en, 'leak.png'));
  const outside = await mkdtemp(join(tmpdir(), 'storehub-outside-'));
  await writeFile(join(outside, 'secret.png'), 'secret outside');
  await symlink(join(outside, 'secret.png'), join(en, 'outside.png'));
  const fake = createFakePlay({
    details: { defaultLanguage: 'en-US' },
    listings: await readPlayListings(appDir),
    tracks: { production: [], internal: [] },
    images: { 'en-US': { icon: [{ url: o.iconUrl ?? GOOGLE_URL, sha256: 'abc' }] } },
  });
  const calls: Calls = { edit: [], pr: [], studio: [], imageFetches: [] };
  const fetchWithImages = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (new URL(url).hostname.endsWith('googleusercontent.com')) {
      calls.imageFetches.push({ url, auth: new Headers(init?.headers).get('authorization') });
      if (url.endsWith('/BIG')) return new Response(new Uint8Array(11 * 1024 * 1024), { headers: { 'content-type': 'image/png' } });
      return new Response(LIVE_BYTES, { headers: { 'content-type': 'image/png' } });
    }
    return fake.fetch(input, init);
  }) as typeof fetch;
  const deps = {
    hubDir,
    now: () => NOW,
    stderr: () => {},
    playClient: async (packageName: string) =>
      createPlayClient({ serviceAccountJson: '{}', packageName, fetch: fetchWithImages, getAccessToken: async () => 'PLAY-TOKEN' }),
  } as unknown as CliDeps;
  const ui = await createUiServer(deps, {
    port: 0,
    onEdit: async (...a) => (calls.edit.push(a), o.onEdit ? o.onEdit() : { ok: true, message: 'Saved.' }),
    onPr: async (...a) => (calls.pr.push(a), { ok: true, message: 'PR opened.', url: 'https://github.com/x/y/pull/1' }),
    onStudio: async (...a) => (calls.studio.push(a), { ok: true, message: 'Studio open.' }),
  });
  servers.push(ui);
  const origin = ui.url;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, 'x-storehub-csrf': ui.csrf, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  return { ui, origin, post, calls, hubDir };
}

/** A raw request, so the path is sent unnormalised and the Host header can be set. */
function raw(url: string, path: string, o: { method?: string; headers?: Record<string, string>; body?: string; setHost?: boolean } = {}) {
  const u = new URL(url);
  return new Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
    const req = request({ host: u.hostname, port: u.port, path, method: o.method ?? 'GET', headers: o.headers ?? {}, setHost: o.setHost ?? true }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(o.body);
  });
}

describe('createUiServer', () => {
  it('listens on 127.0.0.1 with a 32-byte hex CSRF token', async () => {
    const { ui } = await start();
    expect(new URL(ui.url).hostname).toBe('127.0.0.1');
    expect(ui.csrf).toMatch(/^[0-9a-f]{64}$/);
  });

  it('GET / gives HTML with app names, the CSRF token and the security headers', async () => {
    const { origin, ui } = await start();
    const r = await fetch(`${origin}/`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^text\/html/);
    expect(r.headers.get('content-security-policy')).toBe(CSP);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    const html = await r.text();
    expect(html).toContain('Muazzin');
    expect(html).toContain(ui.csrf);
  });

  it('GET /apps/:id renders the app page without Play image URLs; refresh=1 reads Play again', async () => {
    const { origin } = await start();
    const r = await fetch(`${origin}/apps/muazzin?lang=en-US`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('/live-image/muazzin/en-US/icon/0');
    expect(html).not.toContain('LIVE-ICON-SECRET');
    expect(html).not.toContain('PLAY-TOKEN');
    const cached = await readdir(join(cache, 'live'));
    expect(cached).toEqual(['muazzin.json']);
    expect((await fetch(`${origin}/apps/muazzin?refresh=1`)).status).toBe(200);
  });

  it('uses the brand accent even when the font files are missing', async () => {
    const { origin, hubDir } = await start();
    await mkdir(join(hubDir, 'brand'), { recursive: true });
    await writeFile(join(hubDir, 'brand/tokens.yml'), "colors: { primary: '#111111', background: '#FFFFFF', text: '#111111', accent: '#AB12CD' }\nfonts:\n  heading: { family: Inter, files: { '700': fonts/Nope.ttf } }\n  body: { family: Inter, files: { '400': fonts/Nope.ttf } }\n");
    expect(await (await fetch(`${origin}/apps/muazzin`)).text()).toContain('--accent:#AB12CD');
    expect(await (await fetch(`${origin}/`)).text()).toContain('--accent:#AB12CD');
  });

  it('an unknown app gives a 404 page with the id escaped', async () => {
    const { origin } = await start();
    const r = await fetch(`${origin}/apps/${encodeURIComponent('<img src=x onerror=alert(1)>')}`);
    expect(r.status).toBe(404);
    expect(r.headers.get('content-security-policy')).toBe(CSP);
    const html = await r.text();
    expect(html).toContain('Unknown app: &lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toMatch(/\s+at\s+\S+\s+\(/);
  });

  it('GET /files serves a graphics PNG', async () => {
    const { origin } = await start();
    const r = await fetch(`${origin}/files/apps/muazzin/graphics/play/en-US/icon.png`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await r.arrayBuffer()).subarray(1, 4).toString()).toBe('PNG');
  });

  it('GET /files refuses traversal, non-graphics paths and other extensions with 404', async () => {
    const { origin } = await start();
    for (const path of [
      '/files/../storehub.yml',
      '/files/..%2fstorehub.yml',
      '/files/%2e%2e/storehub.yml',
      '/files/apps/muazzin/graphics/../../../storehub.yml',
      '/files/apps/muazzin/graphics/..%2f..%2f..%2fstorehub.yml',
      '/files/apps/muazzin/state/ledger.yml',
      '/files/apps/muazzin/app.yml',
      '/files/apps/muazzin/graphics/play/en-US/notes.yml',
      '/files/apps/muazzin/graphics/play/en-US/missing.png',
      '/files/apps/muazzin/graphics/play/en-US',
      '/files//etc/passwd.png',
      '/files/apps/muazzin/graphics/play/en-US/icon.png%00.png',
      '/files/apps/muazzin/Graphics/play/en-US/icon.png',
      '/files/APPS/muazzin/graphics/play/en-US/icon.png',
      '/files/apps/muazzin/graphics/play/en-US/leak.png',
      '/files/apps/muazzin/graphics/play/en-US/outside.png',
    ]) {
      const r = await raw(origin, path, { headers: { host: new URL(origin).host } });
      expect([path, r.status]).toEqual([path, 404]);
      expect(r.body).not.toContain('secret');
      expect(r.body).not.toContain('packageName');
    }
  });

  it('rejects a foreign Host header with 403, for GETs too (DNS rebinding)', async () => {
    const { origin } = await start();
    const port = new URL(origin).port;
    for (const host of [`evil.test:${port}`, `127.0.0.1:${Number(port) + 1}`, 'localhost', `127.0.0.1:${port}.evil.test`]) {
      const r = await raw(origin, '/', { headers: { host } });
      expect([host, r.status]).toEqual([host, 403]);
      expect(r.headers['content-security-policy']).toBe(CSP);
    }
    expect((await raw(origin, '/', { setHost: false })).status).toBe(403);
    expect((await raw(origin, '/apps/muazzin/pr', { method: 'POST', body: '{}', headers: { host: `evil.test:${port}` } })).status).toBe(403);
    expect((await raw(origin, '/', { headers: { host: `localhost:${port}` } })).status).toBe(200);
  });

  it('POST without CSRF, with a wrong CSRF, or from a foreign origin gives 403 and never calls onEdit', async () => {
    const { post, calls, origin } = await start();
    const body = { lang: 'en-US', fields: { title: 'New' } };
    const cases: Record<string, string>[] = [
      { 'x-storehub-csrf': '' },
      { 'x-storehub-csrf': 'f'.repeat(64) },
      { 'x-storehub-csrf': 'short' },
      { origin: 'http://evil.test' },
      { origin: `http://127.0.0.1:${new URL(origin).port}.evil.test` },
      { origin: '' },
      { origin: 'null' },
    ];
    for (const headers of cases) {
      const r = await post('/apps/muazzin/edits', body, headers);
      expect([headers, r.status]).toEqual([headers, 403]);
      expect((await r.json()).ok).toBe(false);
    }
    expect(calls.edit).toEqual([]);
  });

  it('accepts a localhost Origin, or a same-origin Referer when there is no Origin', async () => {
    const { post, calls, origin, ui } = await start();
    const port = new URL(origin).port;
    expect((await post('/apps/muazzin/pr', {}, { origin: `http://localhost:${port}` })).status).toBe(200);
    const noOrigin = (referer?: string) => raw(origin, '/apps/muazzin/pr', {
      method: 'POST', body: '{}',
      headers: { host: new URL(origin).host, 'content-type': 'application/json', 'x-storehub-csrf': ui.csrf, ...(referer ? { referer } : {}) },
    });
    expect((await noOrigin(`${origin}/apps/muazzin`)).status).toBe(200);
    expect((await noOrigin('http://evil.test/apps/muazzin')).status).toBe(403);
    expect((await noOrigin()).status).toBe(403);
    expect(calls.pr).toEqual([['muazzin'], ['muazzin']]);
  });

  it('with a valid CSRF and origin, onEdit gets the parsed body and its result is returned', async () => {
    const { post, calls } = await start();
    const r = await post('/apps/muazzin/edits', { lang: 'en-US', fields: { shortDescription: 'Hi' } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, message: 'Saved.' });
    expect(calls.edit).toEqual([['muazzin', { lang: 'en-US', fields: { shortDescription: 'Hi' } }]]);
  });

  it('POST /pr and /studio call their handlers; the PR url is returned', async () => {
    const { post, calls } = await start();
    expect(await (await post('/apps/muazzin/pr', {})).json()).toEqual({ ok: true, message: 'PR opened.', url: 'https://github.com/x/y/pull/1' });
    expect(await (await post('/apps/muazzin/studio', { apk: '/tmp/app.apk' })).json()).toEqual({ ok: true, message: 'Studio open.' });
    expect(calls.pr).toEqual([['muazzin']]);
    expect(calls.studio).toEqual([['muazzin', { apk: '/tmp/app.apk' }]]);
  });

  it('rejects malformed bodies with 400 and unknown apps with 404, without calling handlers', async () => {
    const { post, calls } = await start();
    expect((await post('/apps/muazzin/edits', '{not json')).status).toBe(400);
    expect((await post('/apps/muazzin/edits', { lang: 'en-US', fields: { packageName: 'x' } })).status).toBe(400);
    expect((await post('/apps/muazzin/edits', { lang: 'en-US', fields: { title: 3 } })).status).toBe(400);
    expect((await post('/apps/muazzin/edits', { fields: {} })).status).toBe(400);
    expect((await post('/apps/nope/edits', { lang: 'en-US', fields: {} })).status).toBe(404);
    expect((await post('/refresh', {})).status).toBe(404);
    expect(calls).toMatchObject({ edit: [], pr: [], studio: [] });
  });

  it('POST /edits refuses a language the app does not have with 422, and passes only the text fields', async () => {
    const { post, calls } = await start();
    const r = await post('/apps/muazzin/edits', { lang: 'fr-FR', fields: { title: 'x' } });
    expect(r.status).toBe(422);
    expect(await r.json()).toEqual({ ok: false, message: "fr-FR is not one of muazzin's languages." });
    expect((await post('/apps/muazzin/edits', '{"lang":"en-US","fields":{"__proto__":{"title":"x"}}}')).status).toBe(400);
    expect(calls.edit).toEqual([]);
    await post('/apps/muazzin/edits', { lang: 'en-US', fields: { title: 'T', fullDescription: 'F' } });
    expect(calls.edit).toEqual([['muazzin', { lang: 'en-US', fields: { title: 'T', fullDescription: 'F' } }]]);
    expect(Object.getPrototypeOf((calls.edit[0]![1] as { fields: object }).fields)).toBe(Object.prototype);
  });

  it('POST /studio needs a non-empty apk path, else 422', async () => {
    const { post, calls } = await start();
    for (const body of [{}, { apk: '' }, { apk: '  ' }, { apk: 7 }]) {
      const r = await post('/apps/muazzin/studio', body);
      expect([body, r.status]).toEqual([body, 422]);
      expect(await r.json()).toEqual({ ok: false, message: 'Pass the release APK path to open the studio.' });
    }
    expect(calls.studio).toEqual([]);
  });

  it('a handler failure gives 500 JSON with the message only, never a stack', async () => {
    const { post } = await start({ onEdit: async () => { throw new Error('disk full'); } });
    const r = await post('/apps/muazzin/edits', { lang: 'en-US', fields: { title: 'x' } });
    expect(r.status).toBe(500);
    const text = await r.text();
    expect(JSON.parse(text)).toEqual({ ok: false, message: 'disk full' });
    expect(text).not.toContain('server.ts');
  });

  it('a 300 KB body gives 413 and does not call onEdit', async () => {
    const { post, calls } = await start();
    const r = await post('/apps/muazzin/edits', { lang: 'en-US', fields: { fullDescription: 'x'.repeat(300 * 1024) } });
    expect(r.status).toBe(413);
    expect(calls.edit).toEqual([]);
  });

  it('a chunked body over 256 KB without Content-Length gives 413', async () => {
    const { origin, ui, calls } = await start();
    const r = await new Promise<{ status: number; body: string }>((resolveP, reject) => {
      const req = request({
        host: '127.0.0.1', port: new URL(origin).port, path: '/apps/muazzin/edits', method: 'POST',
        headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked', origin, 'x-storehub-csrf': ui.csrf },
      }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => resolveP({ status: res.statusCode!, body }));
      });
      req.on('error', reject);
      req.write('{"lang":"en-US","fields":{"fullDescription":"');
      for (let i = 0; i < 5; i++) req.write('x'.repeat(64 * 1024));
      req.end('"}}');
    });
    expect(r.status).toBe(413);
    expect(JSON.parse(r.body)).toEqual({ ok: false, message: 'Request body too large.' });
    expect(calls.edit).toEqual([]);
  });

  it('GET /live-image refuses non-Play Google hosts (404) and images over 10 MB (502)', async () => {
    const evil = await start({ iconUrl: 'https://evil.googleusercontent.com/x' });
    await fetch(`${evil.origin}/apps/muazzin`);
    expect((await fetch(`${evil.origin}/live-image/muazzin/en-US/icon/0`)).status).toBe(404);
    expect(evil.calls.imageFetches).toEqual([]);

    const big = await start({ iconUrl: 'https://play-lh.googleusercontent.com/BIG' });
    await fetch(`${big.origin}/apps/muazzin?refresh=1`); // the cache is shared with the first server
    const r = await fetch(`${big.origin}/live-image/muazzin/en-US/icon/0`);
    expect(r.status).toBe(502);
    expect(await r.text()).not.toContain('BIG');
    expect(await readdir(join(cache, 'live-images')).catch(() => [])).toEqual([]);
  });

  it('GET /live-image proxies the cached Play URL with the token and caches the bytes', async () => {
    const { origin, calls } = await start();
    await fetch(`${origin}/apps/muazzin`);
    const r = await fetch(`${origin}/live-image/muazzin/en-US/icon/0`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await r.arrayBuffer())).toEqual(LIVE_BYTES);
    // Preview images are public: no credentials go with the request.
    expect(calls.imageFetches).toEqual([{ url: GOOGLE_URL, auth: null }]);
    expect(await readdir(join(cache, 'live-images'))).toHaveLength(1);
    const again = await fetch(`${origin}/live-image/muazzin/en-US/icon/0`);
    expect(Buffer.from(await again.arrayBuffer())).toEqual(LIVE_BYTES);
    expect(calls.imageFetches).toHaveLength(1);
  });

  it('GET /live-image gives 404 for unknown images, uncached apps and non-Google URLs', async () => {
    const { origin, calls } = await start({ iconUrl: 'https://evil.test/steal' });
    expect((await fetch(`${origin}/live-image/muazzin/en-US/icon/0`)).status).toBe(404);
    await fetch(`${origin}/apps/muazzin`);
    for (const path of [
      '/live-image/muazzin/en-US/icon/0',
      '/live-image/muazzin/en-US/icon/1',
      '/live-image/muazzin/en-US/bogus/0',
      '/live-image/muazzin/fr-FR/icon/0',
      '/live-image/nope/en-US/icon/0',
      '/live-image/muazzin/en-US/icon/x',
    ]) {
      expect([path, (await fetch(`${origin}${path}`)).status]).toEqual([path, 404]);
    }
    expect(calls.imageFetches).toEqual([]);
  });
});
