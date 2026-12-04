import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RepoImages } from '../../src/content/images.js';
import { diffPlay } from '../../src/diff/diff.js';
import { createPlayClient } from '../../src/play/client.js';
import { applyPlan, planFromDiff, planImages, type PublishPlan } from '../../src/play/publish.js';
import type { PlayListing, PlayLiveState, TrackRelease } from '../../src/types.js';
import { createFakePlay, type FakeInitial, type FakePlayOpts } from '../helpers/fake-play.js';
import { makePng } from '../helpers/png.js';

const L = (t: string): PlayListing => ({ title: t, shortDescription: `${t}-s`, fullDescription: `${t}-f` });
const initial: PlayLiveState = {
  details: { defaultLanguage: 'en-US', contactEmail: 'a@b.c' },
  listings: { 'en-US': L('Old'), 'fr-FR': L('Fr') },
  tracks: { production: [{ versionCodes: ['7'], status: 'completed', releaseNotes: { 'en-US': 'hi' } }] },
};
const rel: TrackRelease = { versionCodes: ['8'], status: 'draft', releaseNotes: { 'en-US': 'new' } };

function setup(opts?: FakePlayOpts) {
  const fake = createFakePlay(initial, opts);
  const play = createPlayClient({
    serviceAccountJson: '{}', packageName: 'com.x', fetch: fake.fetch, getAccessToken: async () => 't',
  });
  return { fake, play };
}
const plan: PublishPlan = {
  listings: [{ lang: 'en-US', listing: L('New') }, { lang: 'de-DE', listing: L('De') }],
  trackUpdates: [{ track: 'production', releases: [rel] }],
  images: [],
  changesNotSentForReview: false,
};

describe('applyPlan', () => {
  it('commits listings and tracks in one edit', async () => {
    const { fake, play } = setup();
    const r = await applyPlan(play, plan, { dryRun: false });
    expect(r.committed).toBe(true);
    expect(r.editId).not.toBe('');
    expect(fake.editsOpened).toBe(1);
    expect(fake.editsCommitted).toBe(1);
    const c = fake.committed();
    expect(c.listings['en-US']?.title).toBe('New');
    expect(c.listings['de-DE']?.title).toBe('De');
    expect(c.tracks.production?.[0]?.versionCodes).toEqual(['8']);
  });

  it('deletes the edit and commits nothing when the second putListing fails', async () => {
    let puts = 0;
    const { fake, play } = setup({
      failOn: (r) => (r.method === 'PUT' && r.path.includes('/listings/') && ++puts === 2 ? { status: 500 } : undefined),
    });
    await expect(applyPlan(play, plan, { dryRun: false })).rejects.toMatchObject({ status: 500 });
    expect(fake.editsCommitted).toBe(0);
    expect(fake.editsDeleted).toBe(1);
    expect(fake.committed()).toEqual(initial);
  });

  it('keeps the original error when deleteEdit also fails', async () => {
    const { play } = setup({
      failOn: (r) => {
        if (r.method === 'PUT' && r.path.includes('/listings/')) return { status: 500 };
        if (r.method === 'DELETE') return { status: 503 };
        return undefined;
      },
    });
    await expect(applyPlan(play, plan, { dryRun: false })).rejects.toMatchObject({ status: 500 });
  });

  it('dry run validates, deletes the edit and does not commit', async () => {
    const { fake, play } = setup();
    const r = await applyPlan(play, plan, { dryRun: true });
    expect(r.committed).toBe(false);
    expect(fake.validateCalls).toBe(1);
    expect(fake.editsCommitted).toBe(0);
    expect(fake.editsDeleted).toBe(1);
    expect(fake.committed()).toEqual(initial);
  });

  it.each([
    ['validate', (r: { method: string; path: string }) => r.path.endsWith(':validate')],
    ['commit', (r: { method: string; path: string }) => r.path.endsWith(':commit')],
    ['putTrack', (r: { method: string; path: string }) => r.method === 'PUT' && r.path.includes('/tracks/')],
  ])('deletes the edit and rethrows the original error when %s fails', async (_n, match) => {
    const { fake, play } = setup({ failOn: (r) => (match(r) ? { status: 500 } : undefined) });
    await expect(applyPlan(play, plan, { dryRun: false })).rejects.toMatchObject({ status: 500 });
    expect(fake.editsCommitted).toBe(0);
    expect(fake.editsDeleted).toBe(1);
    expect(fake.committed()).toEqual(initial);
  });

  it('commits a track-only plan', async () => {
    const { fake, play } = setup();
    const r = await applyPlan(play, { listings: [], trackUpdates: plan.trackUpdates, images: [], changesNotSentForReview: false }, { dryRun: false });
    expect(r.committed).toBe(true);
    expect(fake.committed().tracks.production?.[0]?.versionCodes).toEqual(['8']);
  });

  it('calls deleteEdit once and surfaces the error when the dry-run delete fails', async () => {
    const { fake, play } = setup({ failOn: (r) => (r.method === 'DELETE' ? { status: 503 } : undefined) });
    await expect(applyPlan(play, plan, { dryRun: true })).rejects.toMatchObject({ status: 503 });
    expect(fake.calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    expect(fake.editsCommitted).toBe(0);
  });

  it('does not open an edit for an empty plan', async () => {
    const { fake, play } = setup();
    const r = await applyPlan(play, { listings: [], trackUpdates: [], images: [], changesNotSentForReview: false }, { dryRun: false });
    expect(r).toEqual({ committed: false, editId: '', hashMismatches: [] });
    expect(fake.editsOpened).toBe(0);
  });
});

describe('planFromDiff', () => {
  it('throws when the diff names a language the repo lacks', () => {
    const diff = { listingChanges: [], newLanguages: ['de-DE'], liveOnlyLanguages: [], imageChanges: [] };
    expect(() => planFromDiff(diff, {})).toThrow('Diff lists language de-DE but the repo has no listing for it');
  });

  it('groups by language with the full repo listing and skips live-only languages', async () => {
    const repo = { 'en-US': { ...L('Old'), title: 'Changed' }, 'de-DE': L('De') };
    const diff = diffPlay(initial, { listings: repo });
    expect(diff.liveOnlyLanguages).toEqual(['fr-FR']);
    const listings = planFromDiff(diff, repo);
    expect(listings).toEqual([
      { lang: 'en-US', listing: repo['en-US'] },
      { lang: 'de-DE', listing: repo['de-DE'] },
    ]);

    const { fake, play } = setup();
    await applyPlan(play, { listings, trackUpdates: [], images: [], changesNotSentForReview: false }, { dryRun: false });
    const c = fake.committed();
    expect(c.listings['fr-FR']).toEqual(L('Fr'));
    expect(c.listings['en-US']).toEqual(repo['en-US']);
  });
});

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('applyPlan with images', () => {
  async function imageSetup(opts?: FakePlayOpts) {
    const dir = await mkdtemp(join(tmpdir(), 'storehub-img-'));
    const old = [await makePng(320, 640), await makePng(330, 660)];
    const icon = await makePng(512, 512);
    const init: FakeInitial = {
      ...initial,
      images: { 'en-US': { phoneScreenshots: old.map((bytes) => ({ bytes })), icon: [{ bytes: icon }] } },
    };
    const fake = createFakePlay(init, opts);
    const play = createPlayClient({ serviceAccountJson: '{}', packageName: 'com.x', fetch: fake.fetch, getAccessToken: async () => 't' });
    const shots = [await makePng(340, 680), await makePng(350, 700), await makePng(360, 720, { format: 'jpeg' })];
    const files = [join(dir, '01.png'), join(dir, '02.png'), join(dir, '03.jpg')];
    for (const [i, f] of files.entries()) await writeFile(f, shots[i]!);
    const imgPlan: PublishPlan = {
      listings: [{ lang: 'en-US', listing: L('New') }],
      trackUpdates: [],
      images: [{ lang: 'en-US', type: 'phoneScreenshots', files }],
      changesNotSentForReview: false,
    };
    return { fake, play, shots, icon, imgPlan, before: fake.committed() };
  }

  it('replaces the planned type inside the one edit and leaves other live types alone', async () => {
    const { fake, play, shots, icon, imgPlan } = await imageSetup();
    const r = await applyPlan(play, imgPlan, { dryRun: false });
    expect(r.committed).toBe(true);
    expect(fake.editsOpened).toBe(1);
    expect(fake.editsCommitted).toBe(1);
    const c = fake.committed();
    expect(c.listings['en-US']?.title).toBe('New');
    expect(c.images?.['en-US']?.phoneScreenshots?.map((i) => i.sha256)).toEqual(shots.map(sha));
    expect(c.images?.['en-US']?.icon?.map((i) => i.sha256)).toEqual([sha(icon)]);

    const img = fake.calls.filter((q) => q.path.includes('/phoneScreenshots'));
    expect(img.map((q) => q.method)).toEqual(['DELETE', 'POST', 'POST', 'POST']);
    expect(img.slice(1).map((q) => q.headers['content-type'])).toEqual(['image/png', 'image/png', 'image/jpeg']);
    const at = (pred: (q: { method: string; path: string }) => boolean) => fake.calls.findIndex(pred);
    expect(at((q) => q.method === 'PUT' && q.path.includes('/listings/'))).toBeLessThan(img[0]!.callIndex);
    expect(img.at(-1)!.callIndex).toBeLessThan(at((q) => q.path.endsWith(':validate')));
    expect(fake.calls.some((q) => q.method === 'DELETE' && q.path.endsWith('/icon'))).toBe(false);
  });

  it('commits nothing when the second upload fails', async () => {
    let ups = 0;
    const { fake, play, imgPlan, before } = await imageSetup({
      failOn: (q) => (q.method === 'POST' && q.path.startsWith('/upload/') && ++ups === 2 ? { status: 500 } : undefined),
    });
    await expect(applyPlan(play, imgPlan, { dryRun: false })).rejects.toMatchObject({ status: 500 });
    expect(fake.editsCommitted).toBe(0);
    expect(fake.editsDeleted).toBe(1);
    expect(fake.committed()).toEqual(before);
  });

  it('opens an edit for an images-only plan', async () => {
    const { fake, play, shots, imgPlan } = await imageSetup();
    const r = await applyPlan(play, { ...imgPlan, listings: [] }, { dryRun: false });
    expect(r.committed).toBe(true);
    expect(fake.committed().images?.['en-US']?.phoneScreenshots?.map((i) => i.sha256)).toEqual(shots.map(sha));
  });

  it('dry run uploads into the edit, validates and deletes it', async () => {
    const { fake, play, imgPlan, before } = await imageSetup();
    const r = await applyPlan(play, imgPlan, { dryRun: true });
    expect(r.committed).toBe(false);
    expect(fake.validateCalls).toBe(1);
    expect(fake.editsCommitted).toBe(0);
    expect(fake.committed()).toEqual(before);
  });

  it('reports no hash mismatches when Play stores the uploaded bytes as sent', async () => {
    const { play, imgPlan } = await imageSetup();
    expect((await applyPlan(play, imgPlan, { dryRun: false })).hashMismatches).toEqual([]);
    expect((await applyPlan(play, { listings: [], trackUpdates: [], images: [], changesNotSentForReview: false }, { dryRun: false })).hashMismatches).toEqual([]);
  });

  it('reports each upload whose Play sha256 differs from the local file, dry run included', async () => {
    let n = 0;
    const { play, imgPlan, shots } = await imageSetup({ uploadSha256: (_q, h) => (++n === 2 ? 'reencoded' : h) });
    const r = await applyPlan(play, imgPlan, { dryRun: true });
    expect(r.hashMismatches).toEqual([{ lang: 'en-US', type: 'phoneScreenshots', index: 1, local: sha(shots[1]!), play: 'reencoded' }]);
  });

  it('treats an empty Play sha256 as a mismatch', async () => {
    const { play, imgPlan, shots } = await imageSetup();
    const blank = { ...play, uploadImage: async (...a: Parameters<typeof play.uploadImage>) => ({ ...(await play.uploadImage(...a)), sha256: '' }) };
    const r = await applyPlan(blank, imgPlan, { dryRun: false });
    expect(r.hashMismatches.map((m) => [m.index, m.local, m.play])).toEqual(shots.map((b, i) => [i, sha(b), '']));
  });

  it('refuses a file type it cannot name, and deletes the edit', async () => {
    const { fake, play, imgPlan } = await imageSetup();
    const bad = { ...imgPlan, images: [{ lang: 'en-US', type: 'icon' as const, files: ['/x/icon.webp'] }] };
    await expect(applyPlan(play, bad, { dryRun: false })).rejects.toThrow('icon.webp');
    expect(fake.editsCommitted).toBe(0);
    expect(fake.editsDeleted).toBe(1);
  });
});

describe('planImages', () => {
  it('maps each change to the repo files in order', () => {
    const repo: RepoImages = { 'en-US': { phoneScreenshots: [{ path: '/a/02.png', sha256: 'b' }, { path: '/a/01.png', sha256: 'a' }] } };
    const live: PlayLiveState = { ...initial, images: { 'en-US': { phoneScreenshots: [] } } };
    expect(planImages(diffPlay(live, { listings: initial.listings, images: repo }), repo)).toEqual([
      { lang: 'en-US', type: 'phoneScreenshots', files: ['/a/02.png', '/a/01.png'] },
    ]);
  });

  it('throws when the diff names images the repo lacks', () => {
    const diff = { listingChanges: [], newLanguages: [], liveOnlyLanguages: [], imageChanges: [{ lang: 'de-DE', type: 'icon' as const, live: [], repo: ['x'] }] };
    expect(() => planImages(diff, {})).toThrow('Diff lists de-DE icon but the repo has no icon images for it');
  });
});
