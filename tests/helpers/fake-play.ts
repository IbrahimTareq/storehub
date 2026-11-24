import type { PlayLiveState, TrackRelease } from '../../src/types.js';

export interface FakeReq { method: string; path: string; callIndex: number; query: Record<string, string> }
export interface FakePlayOpts {
  failOn?: (req: FakeReq) => { status: number; body?: unknown } | undefined;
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

export function createFakePlay(initial: PlayLiveState, opts: FakePlayOpts = {}): FakePlay {
  let committedState = clone(initial);
  const edits = new Map<string, PlayLiveState>();
  const calls: FakeReq[] = [];
  let opened = 0, committed = 0, deleted = 0, validated = 0;

  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const base = BASE_RE.exec(url.origin + url.pathname);
    if (!base) return notFound(url.pathname);
    const path = decodeURIComponent((url.origin + url.pathname).slice(base[0].length));
    const req: FakeReq = { method, path, callIndex: calls.length, query: Object.fromEntries(url.searchParams) };
    calls.push(req);

    const injected = opts.failOn?.(req);
    if (injected) {
      return json(injected.status, injected.body ?? { error: { code: injected.status, message: `injected failure ${injected.status}` } });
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
