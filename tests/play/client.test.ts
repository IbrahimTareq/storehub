import { describe, expect, it } from 'vitest';
import { createPlayClient, PlayApiError } from '../../src/play/client.js';
import { createHash } from 'node:crypto';
import { createFakePlay } from '../helpers/fake-play.js';
import type { PlayLiveState } from '../../src/types.js';

const initial = (): PlayLiveState => ({
  details: { defaultLanguage: 'en-US', contactEmail: 'a@b.c' },
  listings: { 'en-US': { title: 'T', shortDescription: 'S', fullDescription: 'F' } },
  tracks: {
    internal: [{ versionCodes: ['7'], status: 'completed', releaseNotes: { 'en-US': 'Hi', 'ar': 'مرحبا' }, name: '1.0.0' }],
    alpha: [], beta: [], production: [],
  },
});
const ar = { title: 'ت', shortDescription: 'ق', fullDescription: 'ك' };

function setup(opts?: Parameters<typeof createFakePlay>[1]) {
  const fake = createFakePlay(initial(), opts);
  const client = createPlayClient({
    serviceAccountJson: '{}', packageName: 'com.x.app', fetch: fake.fetch,
    getAccessToken: async () => 'SECRET-TOKEN-123',
  });
  return { fake, client };
}

describe('play client', () => {
  it('maps listing fields Play leaves out (an unfinished listing) to empty strings', async () => {
    const fetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/edits')) return new Response(JSON.stringify({ id: 'e1' }), { status: 200 });
      return new Response(JSON.stringify({ listings: [{ language: 'en-GB', title: 'Muazzin' }] }), { status: 200 });
    };
    const client = createPlayClient({ serviceAccountJson: '{}', packageName: 'p', fetch, getAccessToken: async () => 't' });
    const id = await client.openEdit();
    expect((await client.listListings(id))['en-GB']).toEqual({ title: 'Muazzin', shortDescription: '', fullDescription: '' });
  });
  it('delete leaves committed state untouched', async () => {
    const { fake, client } = setup();
    const id = await client.openEdit();
    await client.putListing(id, 'ar', ar);
    expect((await client.listListings(id)).ar).toEqual(ar);
    await client.deleteEdit(id);
    expect(fake.committed().listings.ar).toBeUndefined();
    expect(fake.editsOpened).toBe(1);
    expect(fake.editsDeleted).toBe(1);
  });

  it('commit makes changes visible, validate counted', async () => {
    const { fake, client } = setup();
    const id = await client.openEdit();
    await client.putListing(id, 'ar', ar);
    expect(fake.committed().listings.ar).toBeUndefined();
    await client.validateEdit(id);
    await client.commitEdit(id, { changesNotSentForReview: true });
    expect(fake.committed().listings.ar).toEqual(ar);
    expect(fake.validateCalls).toBe(1);
    expect(fake.editsCommitted).toBe(1);
    expect(fake.calls.at(-1)?.path).toBe('/edits/edit-1:commit');
    expect(fake.calls.at(-1)?.query).toEqual({ changesNotSentForReview: 'true' });
    const id2 = await client.openEdit();
    await client.commitEdit(id2, { changesNotSentForReview: false });
    expect(fake.calls.at(-1)?.query).toEqual({ changesNotSentForReview: 'false' });
  });

  it('maps release notes to and from { lang: text }', async () => {
    const { fake, client } = setup();
    const id = await client.openEdit();
    expect(await client.getTrack(id, 'internal')).toEqual(initial().tracks.internal);
    expect(await client.getTrack(id, 'beta')).toEqual([]);
    await client.putTrack(id, 'production', [
      { versionCodes: ['8'], status: 'inProgress', userFraction: 0.1, releaseNotes: {} },
    ]);
    expect(await client.getTrack(id, 'production')).toEqual([
      { versionCodes: ['8'], status: 'inProgress', userFraction: 0.1, releaseNotes: {} },
    ]);
    await client.commitEdit(id, { changesNotSentForReview: false });
    expect(fake.committed().tracks.production?.[0]?.userFraction).toBe(0.1);
  });

  it('gets and patches details', async () => {
    const { fake, client } = setup();
    const id = await client.openEdit();
    await client.patchDetails(id, { contactEmail: 'z@z.z' });
    expect(await client.getDetails(id)).toEqual({ defaultLanguage: 'en-US', contactEmail: 'z@z.z' });
    await client.commitEdit(id, { changesNotSentForReview: false });
    expect(fake.committed().details.contactEmail).toBe('z@z.z');
  });

  it('unknown edit is a 404 PlayApiError', async () => {
    const { client } = setup();
    await expect(client.validateEdit('nope')).rejects.toMatchObject({ status: 404 });
  });

  it('403 throws PlayApiError without key material', async () => {
    const { client } = setup({ failOn: (r) => (r.method === 'POST' && r.path === '/edits' ? { status: 403, body: { error: { message: 'The caller does not have permission' } } } : undefined) });
    const err = await client.openEdit().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlayApiError);
    const e = err as PlayApiError;
    expect(e.status).toBe(403);
    expect(e.message).toContain('Play API POST');
    expect(e.message).toContain('403');
    expect(e.message).toContain('The caller does not have permission');
    expect(e.message).not.toContain('private_key');
    expect(e.message).not.toContain('SECRET-TOKEN-123');
    expect(e.message).not.toContain('Bearer');
  });

  it('failOn can fail the Nth call', async () => {
    const { client } = setup({ failOn: (r) => (r.method === 'PUT' && r.callIndex === 2 ? { status: 500 } : undefined) });
    const id = await client.openEdit(); // call 0
    await client.putListing(id, 'ar', ar); // call 1 passes
    await expect(client.putListing(id, 'fr', ar)).rejects.toMatchObject({ status: 500 }); // call 2
  });

  it('getTrack returns [] when the track GET is a 404', async () => {
    const { client } = setup({ failOn: (r) => (r.method === 'GET' && r.path.includes('/tracks/') ? { status: 404 } : undefined) });
    const id = await client.openEdit();
    expect(await client.getTrack(id, 'alpha')).toEqual([]);
  });

  it('malformed service account JSON never leaks its content', async () => {
    const client = createPlayClient({ serviceAccountJson: '{"private_key":"SECRET', packageName: 'p' });
    const err = (await client.openEdit().catch((e: unknown) => e)) as Error;
    expect(err.message).toBe('Invalid service account JSON');
    expect(err.message).not.toContain('SECRET');
  });

  it('service account JSON without client_email is rejected', async () => {
    const client = createPlayClient({ serviceAccountJson: '{"private_key":"SECRET"}', packageName: 'p' });
    await expect(client.openEdit()).rejects.toThrow('Invalid service account JSON');
  });

  describe('images', () => {
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    const withImages = () => {
      const i = initial();
      i.images = { 'en-US': { icon: [{ id: 'i1', sha256: 'aa', url: 'https://x/i1' }] } };
      return i;
    };
    function imgSetup(opts?: Parameters<typeof createFakePlay>[1]) {
      const fake = createFakePlay(withImages(), opts);
      const client = createPlayClient({
        serviceAccountJson: '{}', packageName: 'com.x.app', fetch: fake.fetch, getAccessToken: async () => 't',
      });
      return { fake, client };
    }

    it('listImages maps id, sha256 and url; empty types give []', async () => {
      const { client } = imgSetup();
      const id = await client.openEdit();
      expect(await client.listImages(id, 'en-US', 'icon')).toEqual([{ id: 'i1', sha256: 'aa', url: 'https://x/i1' }]);
      expect(await client.listImages(id, 'en-US', 'featureGraphic')).toEqual([]);
      expect(await client.listImages(id, 'ar', 'icon')).toEqual([]);
    });

    it('uploadImage posts raw bytes to the upload base and shows in committed() only after commit', async () => {
      const { fake, client } = imgSetup();
      const bytes = Buffer.from('png-bytes');
      const id = await client.openEdit();
      const img = await client.uploadImage(id, 'en-US', 'phoneScreenshots', bytes, 'image/png');
      expect(img.sha256).toBe(sha(bytes));
      const up = fake.calls.find((c) => c.method === 'POST' && c.path.includes('/phoneScreenshots'))!;
      expect(up.path).toBe(`/upload/androidpublisher/v3/applications/com.x.app/edits/${id}/listings/en-US/phoneScreenshots`);
      expect(up.query.uploadType).toBe('media');
      expect(up.headers['content-type']).toBe('image/png');
      expect(fake.committed().images?.['en-US']?.phoneScreenshots ?? []).toEqual([]);
      await client.commitEdit(id, { changesNotSentForReview: false });
      expect(fake.committed().images?.['en-US']?.phoneScreenshots?.map((x) => x.sha256)).toEqual([sha(bytes)]);
    });

    it('uploads JPEGs with the jpeg content type', async () => {
      const { fake, client } = imgSetup();
      const id = await client.openEdit();
      await client.uploadImage(id, 'en-US', 'featureGraphic', Buffer.from('jpg'), 'image/jpeg');
      expect(fake.calls.at(-1)!.headers['content-type']).toBe('image/jpeg');
    });

    it('a 2xx upload response without an image throws PlayApiError', async () => {
      const { client } = imgSetup({ failOn: (r) => (r.path.startsWith('/upload/') ? { status: 200, body: {} } : undefined) });
      const id = await client.openEdit();
      const err = await client.uploadImage(id, 'en-US', 'icon', Buffer.from('x'), 'image/png').catch((e) => e);
      expect(err).toBeInstanceOf(PlayApiError);
      expect((err as PlayApiError).status).toBe(200);
      expect((err as Error).message).toMatch(/^Play API POST \/upload\/.* returned no image$/);
    });

    it('deleteAllImages then commit leaves an empty type', async () => {
      const { fake, client } = imgSetup();
      const id = await client.openEdit();
      await client.deleteAllImages(id, 'en-US', 'icon');
      await client.commitEdit(id, { changesNotSentForReview: false });
      expect(fake.committed().images?.['en-US']?.icon).toEqual([]);
    });

    it('a 403 on upload throws PlayApiError and never leaks the bytes', async () => {
      const { client } = imgSetup({ failOn: (r) => (r.path.startsWith('/upload/') ? { status: 403 } : undefined) });
      const id = await client.openEdit();
      const err = await client.uploadImage(id, 'en-US', 'icon', Buffer.from('SECRET-BYTES'), 'image/png').catch((e) => e);
      expect(err).toBeInstanceOf(PlayApiError);
      expect((err as PlayApiError).status).toBe(403);
      expect((err as Error).message).toContain('403');
      expect((err as Error).message).not.toContain('SECRET-BYTES');
      expect((err as Error).message).not.toContain(Buffer.from('SECRET-BYTES').toString('base64'));
    });
  });
  describe('fetchImageBytes', () => {
    const imageClient = (handler: (url: string, init?: RequestInit) => Response) => {
      const seen: { url: string; auth: string | null; redirect?: RequestRedirect }[] = [];
      const client = createPlayClient({
        serviceAccountJson: '{}', packageName: 'com.x.app', getAccessToken: async () => 'SECRET-TOKEN-123',
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          seen.push({ url, auth: new Headers(init?.headers).get('authorization'), ...(init?.redirect ? { redirect: init.redirect } : {}) });
          return handler(url, init);
        }) as typeof fetch,
      });
      return { client, seen };
    };

    it('fetches a Play image without credentials and without following redirects', async () => {
      const { client, seen } = imageClient(() => new Response(Buffer.from('PNGBYTES'), { headers: { 'content-type': 'image/png' } }));
      const r = await client.fetchImageBytes('https://play-lh.googleusercontent.com/abc');
      expect(r.bytes.toString()).toBe('PNGBYTES');
      expect(r.contentType).toBe('image/png');
      expect(seen).toEqual([{ url: 'https://play-lh.googleusercontent.com/abc', auth: null, redirect: 'error' }]);
    });

    it('refuses non-https and non-Google hosts without sending the token', async () => {
      const { client, seen } = imageClient(() => new Response('x'));
      for (const url of [
        'http://play-lh.googleusercontent.com/abc',
        'https://evil.test/abc',
        'https://googleusercontent.com.evil.test/abc',
        'https://evilgoogleusercontent.com/abc',
        'https://evil.googleusercontent.com/abc',
        'https://lh3x.googleusercontent.com/abc',
        'https://lh3.googleusercontent.com.evil.test/abc',
        'https://user@play-lh.googleusercontent.com/abc',
        'https://play-lh.googleusercontent.com:8443/abc',
        'not a url',
      ]) {
        await expect(client.fetchImageBytes(url)).rejects.toThrow('Refusing to fetch an image from a non-Google host');
      }
      expect(seen).toEqual([]);
    });

    it('accepts lh<digits>.googleusercontent.com hosts', async () => {
      const { client } = imageClient(() => new Response(Buffer.from('J'), { headers: { 'content-type': 'image/jpeg' } }));
      expect((await client.fetchImageBytes('https://lh3.googleusercontent.com/x')).contentType).toBe('image/jpeg');
    });

    it('aborts bodies over 10 MB, streamed or declared', async () => {
      let cancelled = false;
      const big = new ReadableStream<Uint8Array>({
        pull(c) { c.enqueue(new Uint8Array(1024 * 1024)); },
        cancel() { cancelled = true; },
      });
      const streamed = imageClient(() => new Response(big, { headers: { 'content-type': 'image/png' } }));
      await expect(streamed.client.fetchImageBytes('https://play-lh.googleusercontent.com/big')).rejects.toThrow(/over 10485760 bytes/);
      expect(cancelled).toBe(true);
      const declared = imageClient(() => new Response('x', { headers: { 'content-length': String(11 * 1024 * 1024) } }));
      await expect(declared.client.fetchImageBytes('https://play-lh.googleusercontent.com/big')).rejects.toThrow(PlayApiError);
    });

    it('a failed fetch throws PlayApiError naming the status, never the token or query', async () => {
      const { client } = imageClient(() => new Response('denied SECRET-TOKEN-123', { status: 403 }));
      const err = await client.fetchImageBytes('https://play-lh.googleusercontent.com/abc?sig=QSECRET').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlayApiError);
      expect((err as PlayApiError).status).toBe(403);
      expect((err as Error).message).toBe('Play image GET /abc failed: 403');
    });
  });
});
