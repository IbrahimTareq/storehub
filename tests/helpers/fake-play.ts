import { createHash } from 'node:crypto';
import type { ImageType, Lang, LiveImage, PlayLiveState, TrackRelease } from '../../src/types.js';

/** Initial images: id/url are filled in deterministically; sha256 may be derived from `bytes`. */
export interface FakeImage { id?: string; sha256?: string; url?: string; bytes?: Buffer }
export type FakeInitial = Omit<PlayLiveState, 'images'> & {
  images?: Record<Lang, Partial<Record<ImageType, FakeImage[]>>>;
};
export interface FakeReq { method: string; path: string; callIndex: number; query: Record<string, string>; headers: Record<string, string> }
export interface FakePlayOpts {
  failOn?: (req: FakeReq) => { status: number; body?: unknown } | undefined;
  /** The sha256 Play reports for an upload, e.g. to model Play re-encoding the image; defaults to the bytes' hash. */
  uploadSha256?: (req: FakeReq, sha256: string) => string;
}
export interface FakePlay {
  fetch: typeof fetch;
  committed(): PlayLiveState;
  readonly editsOpened: number;
  readonly editsCommitted: number;
  readonly editsDeleted: number;
  readonly validateCalls: number;
  readonly calls: FakeReq[];
}

const BASE_RE = /^https:\/\/androidpublisher\.googleapis\.com\/androidpublisher\/v3\/applications\/[^/]+/;

const sha256 = (b: Buffer | Uint8Array) => createHash('sha256').update(b).digest('hex');
const UPLOAD_RE = /^https:\/\/androidpublisher\.googleapis\.com(\/upload\/androidpublisher\/v3\/applications\/[^/]+)(\/edits\/([^/:]+)\/listings\/([^/]+)\/([^/]+))$/;
const clone = <T>(v: T): T => structuredClone(v);
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const notFound = (what: string) =>
  json(404, { error: { code: 404, message: `${what} not found`, status: 'NOT_FOUND' } });

interface ApiRelease {
  versionCodes: string[]; status: string; userFraction?: number; name?: string;
  releaseNotes?: { language: string; text: string }[];
}

function toApi(r: TrackRelease): ApiRelease {
  return {
    versionCodes: r.versionCodes,
    status: r.status,
    ...(r.userFraction !== undefined ? { userFraction: r.userFraction } : {}),
    ...(r.name !== undefined ? { name: r.name } : {}),
    releaseNotes: Object.entries(r.releaseNotes).map(([language, text]) => ({ language, text })),
  };
}
function fromApi(r: ApiRelease): TrackRelease {
  return {
    versionCodes: r.versionCodes,
    status: r.status as TrackRelease['status'],
    ...(r.userFraction !== undefined ? { userFraction: r.userFraction } : {}),
    ...(r.name !== undefined ? { name: r.name } : {}),
    releaseNotes: Object.fromEntries((r.releaseNotes ?? []).map((n) => [n.language, n.text])),
  };
}

export function createFakePlay(initial: FakeInitial, opts: FakePlayOpts = {}): FakePlay {
  let imgSeq = 0;
  const fill = (i: FakeImage): LiveImage => {
    imgSeq += 1;
    const sha = i.sha256 ?? (i.bytes ? sha256(i.bytes) : `sha-${imgSeq}`);
    return { id: i.id ?? `img-${imgSeq}`, sha256: sha, url: i.url ?? `https://fake.play/img/${sha}` };
  };
  const { images: initialImages, ...rest } = initial;
  let committedState: PlayLiveState = clone(rest);
  if (initialImages) {
    committedState.images = Object.fromEntries(Object.entries(initialImages).map(([lang, byType]) => [
      lang, Object.fromEntries(Object.entries(byType).map(([t, list]) => [t, (list ?? []).map(fill)])),
    ]));
  }
  const edits = new Map<string, PlayLiveState>();
  const calls: FakeReq[] = [];
  let opened = 0, committed = 0, deleted = 0, validated = 0;

  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const up = UPLOAD_RE.exec(url.origin + url.pathname);
    const base = up ? null : BASE_RE.exec(url.origin + url.pathname);
    if (!base && !up) return notFound(url.pathname);
    const path = up
      ? decodeURIComponent(up[1]! + up[2]!)
      : decodeURIComponent((url.origin + url.pathname).slice(base![0].length));
    const req: FakeReq = { method, path, callIndex: calls.length, query: Object.fromEntries(url.searchParams),
      headers: Object.fromEntries(new Headers(init?.headers).entries()) };
    calls.push(req);

    const injected = opts.failOn?.(req);
    if (injected) {
      return json(injected.status, injected.body ?? { error: { code: injected.status, message: `injected failure ${injected.status}` } });
    }

    if (up) {
      const edit = edits.get(decodeURIComponent(up[3]!));
      if (!edit) return notFound(`edit ${up[3]}`);
      if (method !== 'POST') return notFound(path);
      const raw = init?.body as Buffer | Uint8Array | undefined;
      const bytes = Buffer.from(raw ?? []);
      const img = fill({ bytes, ...(opts.uploadSha256 ? { sha256: opts.uploadSha256(req, sha256(bytes)) } : {}) });
      const lang = decodeURIComponent(up[4]!), type = decodeURIComponent(up[5]!) as ImageType;
      const byLang = ((edit.images ??= {})[lang] ??= {});
      (byLang[type] ??= []).push(img);
      return json(200, { image: img });
    }

    const body = init?.body ? JSON.parse(String(init.body)) : undefined;

    if (method === 'POST' && path === '/edits') {
      opened += 1;
      const id = `edit-${opened}`;
      edits.set(id, clone(committedState));
      return json(200, { id, expiryTimeSeconds: '9999999999' });
    }

    const m = /^\/edits\/([^/:]+)(?::(validate|commit))?(\/.*)?$/.exec(path);
    if (!m) return notFound(path);
    const [, id, action, rest = ''] = m;
    const edit = edits.get(id!);
    if (!edit) return notFound(`edit ${id}`);

    if (action === 'validate' && method === 'POST') { validated += 1; return json(200, { id }); }
    if (action === 'commit' && method === 'POST') {
      committedState = clone(edit);
      edits.delete(id!);
      committed += 1;
      return json(200, { id });
    }
    if (!action && !rest && method === 'DELETE') { edits.delete(id!); deleted += 1; return new Response(null, { status: 204 }); }

    if (rest === '/details') {
      if (method === 'GET') return json(200, edit.details);
      if (method === 'PATCH') { edit.details = { ...edit.details, ...body }; return json(200, edit.details); }
    }
    if (rest === '/listings' && method === 'GET') {
      return json(200, { listings: Object.entries(edit.listings).map(([language, l]) => ({ language, ...l })) });
    }
    const lm = /^\/listings\/([^/]+)$/.exec(rest);
    if (lm && method === 'PUT') {
      const { title, shortDescription, fullDescription } = body;
      edit.listings[lm[1]!] = { title, shortDescription, fullDescription };
      return json(200, { language: lm[1], title, shortDescription, fullDescription });
    }
    const im = /^\/listings\/([^/]+)\/([^/]+)$/.exec(rest);
    if (im) {
      const [, lang, type] = im as unknown as [string, string, ImageType];
      if (method === 'GET') return json(200, { images: edit.images?.[lang]?.[type] ?? [] });
      if (method === 'DELETE') {
        const byLang = ((edit.images ??= {})[lang] ??= {});
        const removed = byLang[type] ?? [];
        byLang[type] = [];
        return json(200, { deleted: removed });
      }
    }
    const tm = /^\/tracks\/([^/]+)$/.exec(rest);
    if (tm) {
      const track = tm[1]!;
      if (method === 'GET') return json(200, { track, releases: (edit.tracks[track] ?? []).map(toApi) });
      if (method === 'PUT') {
        edit.tracks[track] = ((body.releases ?? []) as ApiRelease[]).map(fromApi);
        return json(200, { track, releases: body.releases ?? [] });
      }
    }
    return notFound(path);
  }) as typeof fetch;

  return {
    fetch: fakeFetch,
    committed: () => clone(committedState),
    get editsOpened() { return opened; },
    get editsCommitted() { return committed; },
    get editsDeleted() { return deleted; },
    get validateCalls() { return validated; },
    calls,
  };
}
