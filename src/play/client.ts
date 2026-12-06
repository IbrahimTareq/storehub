import { JWT } from 'google-auth-library';
import type {
  ImageType, Lang, LiveImage, PlayDetails, PlayListing, PlayListings, TrackName, TrackRelease,
} from '../types.js';

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const UPLOAD_API = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

export class PlayApiError extends Error {
  constructor(public status: number, public endpoint: string, message: string) {
    super(message);
    this.name = 'PlayApiError';
  }
}

export interface PlayClient {
  openEdit(): Promise<string>;
  deleteEdit(id: string): Promise<void>;
  validateEdit(id: string): Promise<void>;
  commitEdit(id: string, o: { changesNotSentForReview: boolean }): Promise<void>;
  getDetails(id: string): Promise<PlayDetails>;
  patchDetails(id: string, d: Partial<PlayDetails>): Promise<void>;
  listListings(id: string): Promise<PlayListings>;
  putListing(id: string, lang: Lang, l: PlayListing): Promise<void>;
  getTrack(id: string, track: TrackName): Promise<TrackRelease[]>;
  putTrack(id: string, track: TrackName, releases: TrackRelease[]): Promise<void>;
  listImages(id: string, lang: Lang, type: ImageType): Promise<LiveImage[]>;
  uploadImage(id: string, lang: Lang, type: ImageType, bytes: Buffer, contentType: 'image/png' | 'image/jpeg'): Promise<LiveImage>;
  deleteAllImages(id: string, lang: Lang, type: ImageType): Promise<void>;
  /**
   * The bytes of a live image URL from `listImages`. The images are public, so no credentials are sent; only
   * Play image hosts are fetched, redirects are refused, and bodies over MAX_IMAGE_BYTES are aborted.
   */
  fetchImageBytes(url: string): Promise<{ bytes: Buffer; contentType: string }>;
}

/** Live image bytes over this size are refused. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Whether `url` is an https URL on a Play image host (`play-lh.googleusercontent.com` or
 * `lh<digits>.googleusercontent.com`, no userinfo or port): the only place live image bytes are fetched from.
 */
export function isGoogleImageUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
    (u.hostname === 'play-lh.googleusercontent.com' || /^lh\d+\.googleusercontent\.com$/.test(u.hostname));
}

interface ApiImage { id?: string; sha256?: string; url?: string }
const imageFromApi = (i: ApiImage): LiveImage => ({ id: i.id ?? '', sha256: i.sha256 ?? '', url: i.url ?? '' });

interface ApiRelease {
  versionCodes?: string[]; status: string; userFraction?: number; name?: string;
  releaseNotes?: { language: string; text: string }[];
}

function releaseFromApi(r: ApiRelease): TrackRelease {
  return {
    versionCodes: r.versionCodes ?? [],
    status: r.status as TrackRelease['status'],
    ...(r.userFraction !== undefined ? { userFraction: r.userFraction } : {}),
    ...(r.name !== undefined ? { name: r.name } : {}),
    releaseNotes: Object.fromEntries((r.releaseNotes ?? []).map((n) => [n.language, n.text])),
  };
}

function releaseToApi(r: TrackRelease): ApiRelease {
  const notes = Object.entries(r.releaseNotes).map(([language, text]) => ({ language, text }));
  return {
    versionCodes: r.versionCodes,
    status: r.status,
    ...(r.userFraction !== undefined ? { userFraction: r.userFraction } : {}),
    ...(r.name !== undefined ? { name: r.name } : {}),
    ...(notes.length > 0 ? { releaseNotes: notes } : {}),
  };
}

export function createPlayClient(o: {
  serviceAccountJson: string;
  packageName: string;
  fetch?: typeof fetch;
  getAccessToken?: () => Promise<string>;
}): PlayClient {
  const doFetch = o.fetch ?? fetch;
  const base = `${API}/${encodeURIComponent(o.packageName)}`;
  const uploadBase = `${UPLOAD_API}/${encodeURIComponent(o.packageName)}`;
  let jwt: JWT | undefined;

  async function token(): Promise<string> {
    if (o.getAccessToken) return o.getAccessToken();
    if (!jwt) {
      let key: { client_email?: unknown; private_key?: unknown };
      try {
        key = JSON.parse(o.serviceAccountJson) as typeof key;
      } catch {
        throw new Error('Invalid service account JSON');
      }
      if (
        !key || typeof key.client_email !== 'string' || !key.client_email ||
        typeof key.private_key !== 'string' || !key.private_key
      ) {
        throw new Error('Invalid service account JSON');
      }
      jwt = new JWT({ email: key.client_email, key: key.private_key, scopes: [SCOPE] });
    }
    let t: string | null | undefined;
    try {
      t = (await jwt.getAccessToken()).token;
    } catch {
      throw new Error('Play API authentication failed');
    }
    if (!t) throw new Error('Play API authentication failed');
    return t;
  }

  async function send(method: string, url: string, headers: Record<string, string>, body?: string | Buffer): Promise<{ text: string; status: number }> {
    const endpoint = new URL(url).pathname;
    const res = await doFetch(url, {
      method,
      headers: { authorization: `Bearer ${await token()}`, ...headers },
      ...(body !== undefined ? { body: body as BodyInit } : {}),
    });
    const text = await res.text();
    if (!res.ok) {
      let detail = '';
      try {
        const m = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message;
        if (typeof m === 'string') detail = ` ${m}`;
      } catch { /* non-JSON error body */ }
      throw new PlayApiError(res.status, endpoint, `Play API ${method} ${endpoint} failed: ${res.status}${detail}`);
    }
    return { text, status: res.status };
  }

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const { text } = await send(
      method, `${base}${path}`,
      body !== undefined ? { 'content-type': 'application/json' } : {},
      body !== undefined ? JSON.stringify(body) : undefined,
    );
    return (text ? JSON.parse(text) : undefined) as T;
  }

  const e = (id: string) => `/edits/${encodeURIComponent(id)}`;
  const imgPath = (id: string, lang: string, type: string) =>
    `${e(id)}/listings/${encodeURIComponent(lang)}/${encodeURIComponent(type)}`;

  return {
    async openEdit() {
      return (await call<{ id: string }>('POST', '/edits', {})).id;
    },
    async deleteEdit(id) { await call('DELETE', e(id)); },
    async validateEdit(id) { await call('POST', `${e(id)}:validate`); },
    async commitEdit(id, { changesNotSentForReview }) {
      await call('POST', `${e(id)}:commit?changesNotSentForReview=${changesNotSentForReview}`);
    },
    async getDetails(id) {
      const d = await call<PlayDetails>('GET', `${e(id)}/details`);
      return {
        defaultLanguage: d.defaultLanguage,
        ...(d.contactEmail !== undefined ? { contactEmail: d.contactEmail } : {}),
        ...(d.contactWebsite !== undefined ? { contactWebsite: d.contactWebsite } : {}),
        ...(d.contactPhone !== undefined ? { contactPhone: d.contactPhone } : {}),
      };
    },
    async patchDetails(id, d) { await call('PATCH', `${e(id)}/details`, d); },
    async listListings(id) {
      // Play leaves out fields an unfinished listing hasn't filled in; they are empty, not missing.
      const r = await call<{ listings?: (Partial<PlayListing> & { language: string })[] }>('GET', `${e(id)}/listings`);
      return Object.fromEntries((r.listings ?? []).map((l) => [l.language, {
        title: l.title ?? '', shortDescription: l.shortDescription ?? '', fullDescription: l.fullDescription ?? '',
      }]));
    },
    async putListing(id, lang, l) {
      await call('PUT', `${e(id)}/listings/${encodeURIComponent(lang)}`, {
        language: lang, title: l.title, shortDescription: l.shortDescription, fullDescription: l.fullDescription,
      });
    },
    async getTrack(id, track) {
      try {
        const r = await call<{ releases?: ApiRelease[] }>('GET', `${e(id)}/tracks/${encodeURIComponent(track)}`);
        return (r.releases ?? []).map(releaseFromApi);
      } catch (err) {
        if (err instanceof PlayApiError && err.status === 404) return [];
        throw err;
      }
    },
    async putTrack(id, track, releases) {
      await call('PUT', `${e(id)}/tracks/${encodeURIComponent(track)}`, { track, releases: releases.map(releaseToApi) });
    },
    async listImages(id, lang, type) {
      const r = await call<{ images?: ApiImage[] }>('GET', imgPath(id, lang, type));
      return (r.images ?? []).map(imageFromApi);
    },
    async uploadImage(id, lang, type, bytes, contentType) {
      const url = `${uploadBase}${imgPath(id, lang, type)}?uploadType=media`;
      const { text, status } = await send('POST', url, { 'content-type': contentType }, bytes);
      let image: ApiImage | undefined;
      try { image = (JSON.parse(text) as { image?: ApiImage }).image; } catch { /* handled below */ }
      if (!image || typeof image.id !== 'string' || !image.id || typeof image.sha256 !== 'string' || !image.sha256) {
        const endpoint = new URL(url).pathname;
        throw new PlayApiError(status, endpoint, `Play API POST ${endpoint} returned no image`);
      }
      return imageFromApi(image);
    },
    async deleteAllImages(id, lang, type) { await call('DELETE', imgPath(id, lang, type)); },
    async fetchImageBytes(url) {
      if (!isGoogleImageUrl(url)) throw new Error('Refusing to fetch an image from a non-Google host');
      const endpoint = new URL(url).pathname;
      const tooLarge = () => new PlayApiError(413, endpoint, `Play image GET ${endpoint} is over ${MAX_IMAGE_BYTES} bytes`);
      const res = await doFetch(url, { method: 'GET', redirect: 'error' });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new PlayApiError(res.status, endpoint, `Play image GET ${endpoint} failed: ${res.status}`);
      }
      if (Number(res.headers.get('content-length')) > MAX_IMAGE_BYTES) {
        await res.body?.cancel().catch(() => {});
        throw tooLarge();
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = res.body?.getReader();
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_IMAGE_BYTES) {
            await reader.cancel().catch(() => {});
            throw tooLarge();
          }
          chunks.push(value);
        }
      }
      return {
        bytes: Buffer.concat(chunks),
        contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      };
    },
  };
}
