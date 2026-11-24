import { describe, expect, it } from 'vitest';
import { createPlayClient, PlayApiError } from '../../src/play/client.js';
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
});
