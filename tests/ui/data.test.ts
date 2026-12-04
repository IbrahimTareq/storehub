import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliDeps } from '../../src/cli/deps.js';
import { writeRelease } from '../../src/config/load.js';
import type { ReleaseFile } from '../../src/config/schema.js';
import { readPlayListings } from '../../src/content/listing.js';
import { createPlayClient } from '../../src/play/client.js';
import type { TrackRelease } from '../../src/types.js';
import { getDashboardData, NotFoundError, readLiveCached } from '../../src/ui/data.js';
import { createFakePlay, type FakePlay } from '../helpers/fake-play.js';
import { liveImages, validImages, writeImages } from '../helpers/images.js';
import { makePng } from '../helpers/png.js';

const NOW = '2026-12-01T00:00:00Z';
let cache: string;
const saved = process.env.STOREHUB_CACHE_DIR;
beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), 'storehub-cache-'));
  process.env.STOREHUB_CACHE_DIR = cache;
});
afterEach(() => {
  if (saved === undefined) delete process.env.STOREHUB_CACHE_DIR;
  else process.env.STOREHUB_CACHE_DIR = saved;
});

const published = (steps = [10, 50, 100], currentIndex = 1): ReleaseFile => ({
  version: '1.0.0', buildNumber: '2', commitSha: 'c2', status: 'published', rollout: { steps, currentIndex },
  createdAt: '2026-11-25T00:00:00Z', publishedAt: '2026-11-26T00:00:00Z',
});

async function setup(o: { production?: TrackRelease[]; featureGraphic?: Buffer; release?: ReleaseFile; failPlay?: Error } = {}) {
  const hubDir = await mkdtemp(join(tmpdir(), 'storehub-'));
  await cp(join(import.meta.dirname, '../fixtures/hub'), hubDir, { recursive: true });
  const appDir = join(hubDir, 'apps', 'muazzin');
  const images = await validImages();
  if (o.featureGraphic) images.featureGraphic = [o.featureGraphic];
  await writeImages(appDir, 'en-US', images);
  if (o.release) await writeRelease(hubDir, 'muazzin', o.release);
  const fake: FakePlay = createFakePlay({
    details: { defaultLanguage: 'en-US' },
    listings: await readPlayListings(appDir),
    tracks: { production: o.production ?? [], internal: [] },
    images: { 'en-US': liveImages(images) },
  });
  const deps = {
    hubDir,
    now: () => NOW,
    playClient: async (packageName: string) => {
      if (o.failPlay) throw o.failPlay;
      return createPlayClient({ serviceAccountJson: '{}', packageName, fetch: fake.fetch, getAccessToken: async () => 't' });
    },
  } as unknown as CliDeps;
  return { deps, fake, hubDir };
}

describe('readLiveCached', () => {
  const state = { details: { defaultLanguage: 'en-US' }, listings: {}, tracks: {} };
  it('fetches once, then serves from the cache; refresh fetches again', async () => {
    let n = 0;
    const load = async () => (n++, state);
    const a = await readLiveCached('x', load, { refresh: false, now: () => NOW });
    expect(a).toEqual({ state, fetchedAt: NOW });
    await readLiveCached('x', load, { refresh: false, now: () => NOW });
    expect(n).toBe(1);
    await readLiveCached('x', load, { refresh: true, now: () => NOW });
    expect(n).toBe(2);
  });
  it('keeps the old cache when a refresh fails, and reports the message only', async () => {
    await readLiveCached('x', async () => state, { refresh: false, now: () => NOW });
    const r = await readLiveCached('x', async () => { throw new Error('boom'); }, { refresh: true, now: () => 'later' });
    expect(r).toEqual({ state, fetchedAt: NOW, error: 'boom' });
    const none = await readLiveCached('y', async () => { throw new Error('boom'); }, { refresh: false, now: () => NOW });
    expect(none).toEqual({ state: null, fetchedAt: null, error: 'boom' });
  });
});

describe('getDashboardData', () => {
  it('caches the live read: a second call makes no Play calls, refresh fetches again', async () => {
    const s = await setup();
    const first = await getDashboardData(s.deps, {});
    expect(first.generatedAt).toBe(NOW);
    expect(first.apps[0]!.live.fetchedAt).toBe(NOW);
    expect(first.apps[0]!.live.state?.images?.['en-US']?.icon).toHaveLength(1);
    const files = JSON.parse(await readFile(join(cache, 'live', 'muazzin.json'), 'utf8'));
    expect(files.fetchedAt).toBe(NOW);
    const before = s.fake.calls.length;
    expect(before).toBeGreaterThan(0);
    await getDashboardData(s.deps, {});
    expect(s.fake.calls.length).toBe(before);
    await getDashboardData(s.deps, { refresh: true });
    expect(s.fake.calls.length).toBeGreaterThan(before);
  });

  it('reports a missing key as live.error, with the repo side still present', async () => {
    const s = await setup({ failPlay: new Error('Missing play-key secret') });
    const app = (await getDashboardData(s.deps, { appId: 'muazzin' })).apps[0]!;
    expect(app.live.error).toContain('Missing play-key');
    expect(app.live.state).toBeNull();
    expect(app.diff).toBeNull();
    expect(app.repo.listings['en-US']).toBeDefined();
    expect(app.imagesSetUp).toBe(true);
    expect(app.repo.images['en-US']?.icon?.[0]?.file).toBe('apps/muazzin/graphics/play/en-US/icon.png');
  });

  it('derives rollout from the published release and the live fraction', async () => {
    const s = await setup({
      release: published(),
      production: [{ versionCodes: ['2'], status: 'inProgress', userFraction: 0.5, releaseNotes: {} }],
    });
    const app = (await getDashboardData(s.deps, {})).apps[0]!;
    expect(app.latestPublished).toEqual({ version: '1.0.0', rolloutStep: 1, rolloutPct: 50, status: 'inProgress' });
    expect(app.tracks.production).toEqual({ versionCodes: ['2'], status: 'inProgress', userFraction: 0.5 });
    expect(app.diff?.listingChanges).toEqual([]);
  });

  it('includes image issues from the checks', async () => {
    const s = await setup({ featureGraphic: await makePng(1024, 500, { alpha: true }) });
    const app = (await getDashboardData(s.deps, {})).apps[0]!;
    expect(app.issues.some((i) => i.code === 'image-alpha' && i.level === 'error')).toBe(true);
  });

  it('skips images on Play and warns when the app has no graphics folder', async () => {
    const s = await setup();
    const { rm } = await import('node:fs/promises');
    await rm(join(s.hubDir, 'apps/muazzin/graphics'), { recursive: true });
    const app = (await getDashboardData(s.deps, {})).apps[0]!;
    expect(app.imagesSetUp).toBe(false);
    expect(app.repo.images).toEqual({});
    expect(app.issues.some((i) => i.code === 'images-not-set-up')).toBe(true);
    expect(app.live.state?.images).toBeUndefined();
  });

  it('agrees with storehub check on scenes.yml: the add stub is not adopted, an invalid list is scenes-invalid', async () => {
    const s = await setup();
    const dir = join(s.hubDir, 'apps/muazzin/screenshots');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'scenes.yml'), 'scenes: []\n');
    const stub = (await getDashboardData(s.deps, {})).apps[0]!;
    expect(stub.issues.filter((i) => i.code.startsWith('scene') || i.code.startsWith('caption'))).toEqual([]);
    await writeFile(join(dir, 'scenes.yml'), 'scenes:\n  - { id: Bad Id, flow: x, note: y }\n');
    const bad = (await getDashboardData(s.deps, {})).apps[0]!;
    expect(bad.issues.filter((i) => i.code === 'scenes-invalid')).toHaveLength(1);
    await writeFile(join(dir, 'scenes.yml'), 'scenes:\n  - { id: home, flow: home.yml, note: Home }\n');
    const missing = (await getDashboardData(s.deps, {})).apps[0]!;
    expect(missing.issues.some((i) => i.code === 'caption-missing')).toBe(true);
  });

  it('refetches a cache read before images were set up once the app has graphics/play', async () => {
    const s = await setup();
    const { rm } = await import('node:fs/promises');
    const graphics = join(s.hubDir, 'apps/muazzin/graphics');
    await cp(graphics, `${graphics}.bak`, { recursive: true });
    await rm(graphics, { recursive: true });
    const before = (await getDashboardData(s.deps, {})).apps[0]!;
    expect(before.live.state?.images).toBeUndefined();
    const calls = s.fake.calls.length;
    await cp(`${graphics}.bak`, graphics, { recursive: true });
    const after = (await getDashboardData(s.deps, {})).apps[0]!;
    expect(s.fake.calls.length).toBeGreaterThan(calls);
    expect(after.live.state?.images?.['en-US']?.icon).toHaveLength(1);
    const again = s.fake.calls.length;
    await getDashboardData(s.deps, {});
    expect(s.fake.calls.length).toBe(again);
  });

  it('isolates a broken app and 404s an unknown one', async () => {
    const s = await setup();
    await mkdir(join(s.hubDir, 'apps/broken'), { recursive: true });
    await writeFile(join(s.hubDir, 'apps/broken/app.yml'), 'id: [unclosed');
    const data = await getDashboardData(s.deps, {});
    expect(data.apps.map((a) => a.id)).toEqual(['broken', 'muazzin']);
    expect(data.apps[0]!.issues[0]).toMatchObject({ level: 'error', code: 'app-unreadable' });
    expect(data.apps[0]!.diff).toBeNull();
    expect(data.apps[1]!.name).toBe('Muazzin');
    expect(data.apps[1]!.issues.some((i) => i.code === 'app-unreadable')).toBe(false);
    await expect(getDashboardData(s.deps, { appId: 'nope' })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('treats a malformed cache as a miss and survives an unwritable cache', async () => {
    const r1 = await readLiveCached('z', async () => ({ details: { defaultLanguage: 'en-US' }, listings: {}, tracks: {} }), { refresh: false, now: () => NOW });
    expect(r1.fetchedAt).toBe(NOW);
    await writeFile(join(cache, 'live', 'z.json'), '{"fetchedAt":"x","state":{}}');
    let n = 0;
    await readLiveCached('z', async () => (n++, { details: { defaultLanguage: 'en-US' }, listings: {}, tracks: {} }), { refresh: false, now: () => NOW });
    expect(n).toBe(1);
    const blocked = join(cache, 'blocked');
    await writeFile(blocked, '');
    process.env.STOREHUB_CACHE_DIR = blocked;
    const r2 = await readLiveCached('w', async () => ({ details: { defaultLanguage: 'en-US' }, listings: {}, tracks: {} }), { refresh: true, now: () => NOW });
    expect(r2.error).toBeUndefined();
    expect(r2.state).not.toBeNull();
  });
});
