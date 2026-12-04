import { chmod, cp, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLedger, readRelease, writeLedger, writeRelease } from '../../src/config/load.js';
import type { HubConfig, Ledger, ReleaseFile } from '../../src/config/schema.js';
import { readPlayListings } from '../../src/content/listing.js';
import { writeNotes } from '../../src/content/notes.js';
import type { LaneDeps } from '../../src/lanes/deps.js';
import { publishApp, PublishError } from '../../src/lanes/publish.js';
import { createPlayClient } from '../../src/play/client.js';
import type { PlayListings, ReleaseNotes, TrackRelease } from '../../src/types.js';
import { createFakeGitHubClient } from '../helpers/fake-github.js';
import { FakeModel } from '../helpers/fake-model.js';
import { createFakePlay, type FakePlayOpts } from '../helpers/fake-play.js';
import { liveImages, validImages, writeImages, type ImageSet } from '../helpers/images.js';

const hub: HubConfig = { hubRepo: 'bisicos/store-hub', ai: { provider: 'anthropic', models: { draft: 'd', classify: 'c' } } };
const NOW = '2026-12-01T00:00:00Z';
const APP_JSON = '{\n  "expo": {\n    "name": "Muazzin",\n    "version": "1.0.0",\n    "android": {\n      "package": "com.muazzin.app"\n    }\n  }\n}\n';
const commits = [
  { sha: 'c0', message: 'chore: init' },
  { sha: 'c1', message: 'fix: crash on launch' },
  { sha: 'c2', message: 'feat: new widget' },
];

const build = (n: string, version: string, sha: string, tracks: string[]) => ({
  app: 'muazzin', platform: 'android' as const, version, buildNumber: n, commitSha: sha,
  tracks: tracks.map((track) => ({ track, at: '2026-11-20T00:00:00Z' })), receivedAt: '2026-11-20T00:00:00Z',
});
const release = (version: string, buildNumber: string, commitSha: string, status: 'pending' | 'published', steps = [10, 50, 100]): ReleaseFile => ({
  version, buildNumber, commitSha, status, rollout: { steps, currentIndex: 0 }, createdAt: '2026-11-25T00:00:00Z',
  ...(status === 'published' ? { publishedAt: '2026-11-21T00:00:00Z' } : {}),
});

const LEDGER: Ledger = { builds: [build('1', '0.9.0', 'c0', ['internal', 'production']), build('2', '1.0.0', 'c2', ['internal'])] };
const LIVE_PROD: TrackRelease[] = [{ versionCodes: ['1'], status: 'completed', releaseNotes: { 'en-US': 'First release.' } }];

interface SetupOpts {
  ledger?: Ledger;
  releases?: ReleaseFile[];
  notes?: Record<string, ReleaseNotes>;
  production?: TrackRelease[] | null;
  liveListings?: (repo: PlayListings) => PlayListings;
  appJson?: string | null;
  appYml?: (s: string) => string;
  /** The repo's en-US images; defaults to a valid set. `null`: no graphics folder at all. */
  images?: ImageSet | null;
  /** Live en-US images; defaults to the repo's. */
  liveImgs?: ImageSet;
  playOpts?: FakePlayOpts;
}

async function setup(o: SetupOpts = {}) {
  const hubDir = await mkdtemp(join(tmpdir(), 'storehub-'));
  await cp(join(import.meta.dirname, '../fixtures/hub'), hubDir, { recursive: true });
  const appDir = join(hubDir, 'apps', 'muazzin');
  if (o.appYml) await writeFile(join(appDir, 'app.yml'), o.appYml(await readFile(join(appDir, 'app.yml'), 'utf8')));
  await writeLedger(hubDir, 'muazzin', o.ledger ?? LEDGER);
  for (const r of o.releases ?? []) await writeRelease(hubDir, 'muazzin', r);
  for (const [v, n] of Object.entries(o.notes ?? {})) await writeNotes(appDir, v, n);
  const repoListings = await readPlayListings(appDir);
  const images = o.images === null ? {} : (o.images ?? (await validImages()));
  if (o.images !== null) await writeImages(appDir, 'en-US', images);
  const production = o.production === undefined ? LIVE_PROD : o.production;
  const fake = createFakePlay({
    details: { defaultLanguage: 'en-US' },
    listings: o.liveListings ? o.liveListings(repoListings) : repoListings,
    tracks: production === null ? {} : { production },
    images: { 'en-US': liveImages(o.liveImgs ?? images) },
  }, o.playOpts);
  const appJson = o.appJson === undefined ? APP_JSON : o.appJson;
  const github = createFakeGitHubClient({
    commits: { 'bisicos/muazzin': commits },
    files: appJson === null ? {} : { 'bisicos/muazzin:app.json': appJson },
  });
  const play = createPlayClient({ serviceAccountJson: '{}', packageName: 'com.muazzin.app', fetch: fake.fetch, getAccessToken: async () => 't' });
  const deps: LaneDeps = { hubDir, hub, github, model: new FakeModel([]), play, now: () => NOW };
  return { deps, github, fake, hubDir, appDir };
}

const ghCalls = (g: { calls: { method: string; args: unknown[] }[] }, m: string) => g.calls.filter((c) => c.method === m);
const trackPuts = (f: { calls: { method: string; path: string }[] }) => f.calls.filter((c) => c.method === 'PUT' && c.path.includes('/tracks/'));
const snapshot = async (hubDir: string) => ({
  ledger: await readFile(join(hubDir, 'apps/muazzin/state/ledger.yml'), 'utf8'),
  release: await readFile(join(hubDir, 'apps/muazzin/releases/1.0.0.yml'), 'utf8').catch(() => null),
});

const PENDING = { releases: [release('1.0.0', '2', 'c2', 'pending')], notes: { '1.0.0': { 'en-US': 'A new widget and a crash fix.' } } };

describe('publishApp', () => {
  it('promotes a pending release, records it and opens the version bump PR', async () => {
    const s = await setup(PENDING);
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });

    expect(r.committed).toBe(true);
    expect(s.fake.editsCommitted).toBe(1);
    // The staged rollout keeps the current completed release, unchanged, for everyone else.
    expect(s.fake.committed().tracks.production).toEqual([
      LIVE_PROD[0],
      { versionCodes: ['2'], status: 'inProgress', userFraction: 0.1, releaseNotes: { 'en-US': 'A new widget and a crash fix.' } },
    ]);

    const rel = await readRelease(s.hubDir, 'muazzin', '1.0.0');
    expect(rel?.status).toBe('published');
    expect(rel?.publishedAt).toBe(NOW);
    const b2 = (await readLedger(s.hubDir, 'muazzin')).builds.find((b) => b.buildNumber === '2')!;
    expect(b2.tracks.map((t) => t.track)).toEqual(['internal', 'production']);

    expect(ghCalls(s.github, 'compareCommits')[0]!.args).toEqual(['bisicos/muazzin', 'c0', 'c2']);
    const branch = ghCalls(s.github, 'createBranchWithFiles');
    expect(branch).toHaveLength(1);
    const bo = branch[0]!.args[0] as { repo: string; base: string; branch: string; files: Record<string, string> };
    expect(bo.repo).toBe('bisicos/muazzin');
    expect(bo.base).toBe('main');
    expect(bo.branch).toBe('storehub/bump-1.1.0');
    expect(bo.files).toEqual({ 'app.json': APP_JSON.replace('"version": "1.0.0"', '"version": "1.1.0"') });
    const prs = ghCalls(s.github, 'openPullRequest');
    expect(prs).toHaveLength(1);
    expect(prs[0]!.args[0]).toEqual({
      repo: 'bisicos/muazzin',
      base: 'main',
      head: 'storehub/bump-1.1.0',
      title: 'chore: bump version to 1.1.0',
      body: 'Next builds will carry 1.1.0. Opened by storehub after publishing 1.0.0 (2).',
    });
    expect(r.bumpPrUrl).toBe('https://github.com/bisicos/muazzin/pull/1');

    const editId = s.fake.calls.find((c) => c.path.endsWith(':commit'))!.path.split('/')[2]!.split(':')[0];
    expect(r.summary.split('\n')[0]).toBe(`Published muazzin: committed edit ${editId}`);
    expect(r.summary).toContain('Promoted build 2 (1.0.0) to production at 10%');
  });

  it('releases to everyone with status completed when the first step is 100', async () => {
    const s = await setup({ ...PENDING, releases: [release('1.0.0', '2', 'c2', 'pending', [100])] });
    await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(s.fake.committed().tracks.production).toEqual([
      { versionCodes: ['2'], status: 'completed', releaseNotes: { 'en-US': 'A new widget and a crash fix.' } },
    ]);
  });

  it('keeps only the newest completed release byte-for-byte in a staged promotion', async () => {
    const newest: TrackRelease = { versionCodes: ['1'], status: 'completed', releaseNotes: { 'en-US': 'First release.', 'fr-FR': 'Première.' }, name: '0.9.0' };
    const s = await setup({ ...PENDING, production: [{ versionCodes: ['0'], status: 'completed', releaseNotes: {} }, newest] });
    await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    const prod = s.fake.committed().tracks.production!;
    expect(prod).toHaveLength(2);
    expect(prod[0]).toEqual(newest);
    expect(prod[1]!.versionCodes).toEqual(['2']);
  });

  it('refuses to promote while a rollout is in progress, before any write edit', async () => {
    const s = await setup({
      ...PENDING,
      production: [...LIVE_PROD, { versionCodes: ['9'], status: 'halted', userFraction: 0.5, releaseNotes: {} }],
    });
    await expect(publishApp(s.deps, { appId: 'muazzin', dryRun: false })).rejects.toThrow(
      'A rollout is already in progress on production for muazzin (build 9). Finish or halt it with storehub rollout before releasing.',
    );
    expect(s.fake.editsOpened).toBe(1); // the read-only live-state edit
    expect(s.fake.editsCommitted).toBe(0);
    expect(trackPuts(s.fake)).toEqual([]);
    expect((await readRelease(s.hubDir, 'muazzin', '1.0.0'))?.status).toBe('pending');
  });

  it('does not let old published notes that match live block a listing-only publish', async () => {
    const s = await setup({
      releases: [release('0.9.0', '1', 'c0', 'published')],
      notes: { '0.9.0': { 'en-US': 'Results guaranteed.' } },
      production: [{ versionCodes: ['1'], status: 'completed', releaseNotes: { 'en-US': 'Results guaranteed.' } }],
      liveListings: (repo) => ({ 'en-US': { ...repo['en-US']!, title: 'Old title' } }),
    });
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r.committed).toBe(true);
    expect(trackPuts(s.fake)).toEqual([]);
  });

  it('refuses to sync published notes that fail checks, before any write edit', async () => {
    const s = await setup({
      releases: [release('0.9.0', '1', 'c0', 'published')],
      notes: { '0.9.0': { 'en-US': 'Results guaranteed.' } },
    });
    await expect(publishApp(s.deps, { appId: 'muazzin', dryRun: false })).rejects.toThrow('Checks failed for muazzin');
    expect(s.fake.editsOpened).toBe(1);
    expect(s.fake.editsCommitted).toBe(0);
  });

  it('notes sync keeps languages that are only live', async () => {
    const s = await setup({
      ledger: { builds: [build('1', '0.9.0', 'c0', ['internal', 'production'])] },
      releases: [release('0.9.0', '1', 'c0', 'published')],
      notes: { '0.9.0': { 'en-US': 'Repo notes.' } },
      production: [{ versionCodes: ['1'], status: 'completed', releaseNotes: { 'en-US': 'Edited on Play.', 'fr-FR': 'Notes en français.' } }],
    });
    await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(s.fake.committed().tracks.production).toEqual([
      { versionCodes: ['1'], status: 'completed', releaseNotes: { 'en-US': 'Repo notes.', 'fr-FR': 'Notes en français.' } },
    ]);
  });

  it('commits listing-only changes with no track updates', async () => {
    const s = await setup({
      liveListings: (repo) => ({ 'en-US': { ...repo['en-US']!, shortDescription: 'Old short description.' } }),
    });
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r.committed).toBe(true);
    expect(s.fake.editsCommitted).toBe(1);
    expect(trackPuts(s.fake)).toEqual([]);
    expect(s.fake.committed().listings['en-US']!.shortDescription).toBe('Prayer times and athan reminders, with casting to your speaker.');
    expect(r.summary).toContain('Listing updated: en-US');
    expect(ghCalls(s.github, 'openPullRequest')).toEqual([]);
  });

  it('opens no edit when checks fail', async () => {
    const s = await setup({ ...PENDING });
    await writeFile(join(s.appDir, 'listing/play/en-US/title.txt'), 'x'.repeat(31));
    await expect(publishApp(s.deps, { appId: 'muazzin', dryRun: false })).rejects.toThrow('Checks failed for muazzin');
    expect(s.fake.editsOpened).toBe(0);
    expect(ghCalls(s.github, 'openPullRequest')).toEqual([]);
  });

  it('opens no edit when the pending release notes fail checks', async () => {
    const s = await setup({ ...PENDING, notes: { '1.0.0': { 'en-US': 'x'.repeat(501) } } });
    await expect(publishApp(s.deps, { appId: 'muazzin', dryRun: false })).rejects.toThrow('Checks failed for muazzin');
    expect(s.fake.editsOpened).toBe(0);
  });

  it('dry run commits nothing and changes no files', async () => {
    const s = await setup(PENDING);
    const before = await snapshot(s.hubDir);
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: true });
    expect(r.committed).toBe(false);
    expect(s.fake.editsCommitted).toBe(0);
    expect(s.fake.validateCalls).toBe(1);
    expect(s.fake.committed().tracks.production).toEqual(LIVE_PROD);
    expect(await snapshot(s.hubDir)).toEqual(before);
    expect(r.summary.split('\n')[0]).toBe('Dry run for muazzin: validated edit, nothing committed.');
    expect(ghCalls(s.github, 'createBranchWithFiles')).toEqual([]);
    expect(ghCalls(s.github, 'openPullRequest')).toEqual([]);
  });

  it('syncs reverted notes for the latest published release and nothing else', async () => {
    const other: TrackRelease = { versionCodes: ['0'], status: 'completed', releaseNotes: { 'en-US': 'Older.' }, name: 'old' };
    const s = await setup({
      ledger: { builds: [build('1', '0.9.0', 'c0', ['internal', 'production'])] },
      releases: [release('0.9.0', '1', 'c0', 'published')],
      notes: { '0.9.0': { 'en-US': 'Repo notes.' } },
      production: [{ versionCodes: ['1'], status: 'inProgress', userFraction: 0.5, releaseNotes: { 'en-US': 'Edited on Play.' } }, other],
    });
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r.committed).toBe(true);
    expect(trackPuts(s.fake)).toHaveLength(1);
    expect(s.fake.committed().tracks.production).toEqual([
      { versionCodes: ['1'], status: 'inProgress', userFraction: 0.5, releaseNotes: { 'en-US': 'Repo notes.' } },
      other,
    ]);
    expect(r.summary).toContain('Release notes for 0.9.0 (build 1) synced from the repo');
    expect(ghCalls(s.github, 'openPullRequest')).toEqual([]);
  });

  it('throws on two pending releases before opening an edit', async () => {
    const s = await setup({ ...PENDING, releases: [release('1.0.0', '2', 'c2', 'pending'), release('1.0.1', '2', 'c2', 'pending')] });
    await expect(publishApp(s.deps, { appId: 'muazzin', dryRun: false })).rejects.toThrow(
      'muazzin has more than one pending release (1.0.0, 1.0.1)',
    );
    expect(s.fake.editsOpened).toBe(0);
  });

  it('refuses a pending build that never reached internal', async () => {
    const s = await setup({ ...PENDING, ledger: { builds: [build('1', '0.9.0', 'c0', ['internal', 'production']), build('2', '1.0.0', 'c2', [])] } });
    await expect(publishApp(s.deps, { appId: 'muazzin', dryRun: false })).rejects.toThrow(
      'Build 2 never reached the internal track; production only takes tested builds.',
    );
    expect(s.fake.editsOpened).toBe(0);
  });

  it('returns No changes with nothing to do and opens no edit to change anything', async () => {
    const s = await setup({ releases: [release('0.9.0', '1', 'c0', 'published')], notes: { '0.9.0': { 'en-US': 'First release.' } } });
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r).toEqual({ committed: false, summary: 'No changes for muazzin.' });
    expect(s.fake.editsCommitted).toBe(0);
    // Only the read-only edit for the live state, which is deleted.
    expect(s.fake.editsOpened).toBe(1);
    expect(s.fake.editsDeleted).toBe(1);
  });

  it('comments No changes on the hub PR too', async () => {
    const s = await setup({ releases: [release('0.9.0', '1', 'c0', 'published')], notes: { '0.9.0': { 'en-US': 'First release.' } } });
    await publishApp(s.deps, { appId: 'muazzin', dryRun: false, prNumber: 3 });
    expect(ghCalls(s.github, 'commentOnPullRequest').map((c) => c.args)).toEqual([['bisicos/store-hub', 3, 'No changes for muazzin.']]);
  });

  it('handles a missing production track', async () => {
    const s = await setup({ production: null });
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r.summary).toBe('No changes for muazzin.');
  });

  it('throws on an unsupported promotion path before any edit is opened', async () => {
    const s = await setup({
      ...PENDING,
      appYml: (y) => `${y}    promotionPath:\n      - internal\n      - beta\n      - production\n`,
    });
    await expect(publishApp(s.deps, { appId: 'muazzin', dryRun: false })).rejects.toThrow(
      'Promotion path internal -> beta -> production is not supported yet',
    );
    expect(s.fake.editsOpened).toBe(0);
  });

  it('is idempotent: a re-run after a successful publish changes nothing', async () => {
    const s = await setup(PENDING);
    await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    const committedBefore = s.fake.editsCommitted;
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r).toEqual({ committed: false, summary: 'No changes for muazzin.' });
    expect(s.fake.editsCommitted).toBe(committedBefore);
    expect(trackPuts(s.fake)).toHaveLength(1);
    expect(ghCalls(s.github, 'openPullRequest')).toHaveLength(1);
  });

  it('keeps the publish when the bump PR fails', async () => {
    const s = await setup({ ...PENDING, appJson: null });
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r.committed).toBe(true);
    expect(r.bumpPrUrl).toBeUndefined();
    expect(r.summary).toContain('Version bump PR failed: not found: bisicos/muazzin:app.json');
    expect((await readRelease(s.hubDir, 'muazzin', '1.0.0'))?.status).toBe('published');
    expect((await readLedger(s.hubDir, 'muazzin')).builds[1]!.tracks.map((t) => t.track)).toContain('production');
  });

  it('records a pending build that is already on production without promoting it again', async () => {
    const s = await setup({
      ...PENDING,
      production: [{ versionCodes: ['2'], status: 'inProgress', userFraction: 0.1, releaseNotes: { 'en-US': 'A new widget and a crash fix.' } }],
    });
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r.committed).toBe(false);
    expect(s.fake.editsCommitted).toBe(0);
    expect(trackPuts(s.fake)).toEqual([]);
    expect(r.summary.split('\n')[0]).toBe('Recorded muazzin: no store changes needed.');
    expect(r.summary).toContain('Build 2 was already on production; recorded as published.');
    expect((await readRelease(s.hubDir, 'muazzin', '1.0.0'))?.status).toBe('published');
    expect((await readLedger(s.hubDir, 'muazzin')).builds[1]!.tracks.map((t) => t.track)).toContain('production');
    expect(ghCalls(s.github, 'openPullRequest')).toHaveLength(1);
    expect(r.bumpPrUrl).toBe('https://github.com/bisicos/muazzin/pull/1');
  });

  it.each(['1.0.0', '9 (1.0.0)', '1.0.0 (9)'])('refuses a version already live under another build (name %j), before any write edit', async (name) => {
    const s = await setup({
      ...PENDING,
      production: [...LIVE_PROD, { versionCodes: ['9'], status: 'completed', name, releaseNotes: {} }],
    });
    const e = await publishApp(s.deps, { appId: 'muazzin', dryRun: false }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PublishError);
    expect((e as Error).message).toBe(
      'Version 1.0.0 is already live on production for muazzin. Merge the version-bump PR on bisicos/muazzin and ship a new build first.',
    );
    expect(s.fake.editsOpened).toBe(1); // the read-only live-state edit
    expect(s.fake.editsCommitted).toBe(0);
    expect((await readRelease(s.hubDir, 'muazzin', '1.0.0'))?.status).toBe('pending');
  });

  it('still records the pending build when it is the live release carrying the version name', async () => {
    const s = await setup({
      ...PENDING,
      production: [{ versionCodes: ['2'], status: 'inProgress', userFraction: 0.1, name: '2 (1.0.0)', releaseNotes: { 'en-US': 'A new widget and a crash fix.' } }],
    });
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r.summary.split('\n')[0]).toBe('Recorded muazzin: no store changes needed.');
    expect((await readRelease(s.hubDir, 'muazzin', '1.0.0'))?.status).toBe('published');
  });

  it('reports committed with a recording line when the ledger write fails after the commit', async () => {
    const s = await setup(PENDING);
    await chmod(join(s.hubDir, 'apps/muazzin/state/ledger.yml'), 0o400);
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r.committed).toBe(true);
    expect(s.fake.editsCommitted).toBe(1);
    expect(r.error).toMatch(/^Recording failed after publish: /);
    expect(r.summary).toMatch(/\n- Recording failed after publish: .+\. Re-run storehub publish to record it\.$/m);
    expect(r.bumpPrUrl).toBeUndefined();
    expect(ghCalls(s.github, 'openPullRequest')).toEqual([]);
    expect((await readRelease(s.hubDir, 'muazzin', '1.0.0'))?.status).toBe('pending');
  });

  it('records an already-live build in a dry run without opening an edit', async () => {
    const s = await setup({
      ...PENDING,
      production: [{ versionCodes: ['2'], status: 'inProgress', userFraction: 0.1, releaseNotes: { 'en-US': 'A new widget and a crash fix.' } }],
    });
    const before = await snapshot(s.hubDir);
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: true });
    expect(r.committed).toBe(false);
    expect(r.summary.split('\n')[0]).toBe('Dry run for muazzin: no store changes needed.');
    expect(s.fake.editsOpened).toBe(1); // the read-only live-state edit only
    expect(s.fake.validateCalls).toBe(0);
    expect(await snapshot(s.hubDir)).toEqual(before);
    expect(ghCalls(s.github, 'openPullRequest')).toEqual([]);
  });

  it('says a notes change for the previous release was not pushed by a promotion', async () => {
    const s = await setup({
      ...PENDING,
      releases: [release('0.9.0', '1', 'c0', 'published'), ...PENDING.releases],
      notes: { ...PENDING.notes, '0.9.0': { 'en-US': 'Repo notes.' } },
    });
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
    expect(r.summary).toContain(
      "- Notes change for 0.9.0 was not pushed: this publish promotes 1.0.0, and only the latest release's notes are synced.",
    );
    expect(s.fake.committed().tracks.production![0]).toEqual(LIVE_PROD[0]);
  });

  it('comments the summary on the hub PR when given a PR number', async () => {
    const s = await setup(PENDING);
    const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false, prNumber: 7 });
    expect(ghCalls(s.github, 'commentOnPullRequest').map((c) => c.args)).toEqual([['bisicos/store-hub', 7, r.summary]]);
  });

  it('deletes the edit and writes nothing when the commit fails', async () => {
    const s = await setup(PENDING);
    const fail = createFakePlay(s.fake.committed(), { failOn: (q) => (q.path.endsWith(':commit') ? { status: 500 } : undefined) });
    s.deps.play = createPlayClient({ serviceAccountJson: '{}', packageName: 'com.muazzin.app', fetch: fail.fetch, getAccessToken: async () => 't' });
    const before = await snapshot(s.hubDir);
    await expect(publishApp(s.deps, { appId: 'muazzin', dryRun: false })).rejects.toThrow();
    expect(fail.editsCommitted).toBe(0);
    expect(await snapshot(s.hubDir)).toEqual(before);
    expect(ghCalls(s.github, 'openPullRequest')).toEqual([]);
  });

  describe('images', () => {
    const uploads = (f: { calls: { method: string; path: string }[] }) => f.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/upload/'));

    it('refuses before any edit when the default language misses an enabled type', async () => {
      const set = await validImages();
      const s = await setup({ ...PENDING, images: { phoneScreenshots: set.phoneScreenshots, icon: set.icon }, liveImgs: set });
      const e = await publishApp(s.deps, { appId: 'muazzin', dryRun: false }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(PublishError);
      expect((e as Error).message).toContain('image-missing');
      expect((e as Error).message).toContain('featureGraphic');
      expect(s.fake.editsOpened).toBe(0);
    });

    it('refuses before any edit when an image breaks a Play rule', async () => {
      const set = await validImages();
      const s = await setup({ ...PENDING, images: { ...set, icon: [set.featureGraphic[0]!] }, liveImgs: set });
      await expect(publishApp(s.deps, { appId: 'muazzin', dryRun: false })).rejects.toThrow('image-size');
      expect(s.fake.editsOpened).toBe(0);
    });

    it('publishes changed screenshots in the same edit as the promotion and leaves unchanged types alone', async () => {
      const set = await validImages(3);
      const old = await validImages(2);
      const s = await setup({ ...PENDING, images: set, liveImgs: { ...set, phoneScreenshots: old.phoneScreenshots } });
      const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
      expect(r.committed).toBe(true);
      expect(s.fake.editsCommitted).toBe(1);
      expect(uploads(s.fake).map((c) => c.path.split('/').at(-1))).toEqual(['phoneScreenshots', 'phoneScreenshots', 'phoneScreenshots']);
      expect(s.fake.calls.filter((c) => c.method === 'DELETE' && /\/(icon|featureGraphic)$/.test(c.path))).toEqual([]);
      const committed = s.fake.committed();
      expect(committed.images?.['en-US']?.phoneScreenshots).toHaveLength(3);
      expect(committed.tracks.production).toHaveLength(2);
      expect(r.summary).toContain('- Images: en-US phoneScreenshots (3)');
    });

    it('dry run with image changes validates and commits nothing', async () => {
      const set = await validImages(3);
      const s = await setup({ images: set, liveImgs: { ...set, phoneScreenshots: [] } });
      const before = s.fake.committed();
      const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: true });
      expect(r.committed).toBe(false);
      expect(s.fake.validateCalls).toBe(1);
      expect(s.fake.editsCommitted).toBe(0);
      expect(uploads(s.fake)).toHaveLength(3);
      expect(s.fake.committed()).toEqual(before);
      expect(r.summary.split('\n')[0]).toBe('Dry run for muazzin: validated edit, nothing committed.');
    });

    it('adds a bullet per upload Play stored with a different hash, in a dry run too', async () => {
      const set = await validImages(3);
      for (const dryRun of [true, false]) {
        let n = 0;
        const s = await setup({ images: set, liveImgs: { ...set, phoneScreenshots: [] }, playOpts: { uploadSha256: (_q, h) => (++n === 3 ? 'reencoded' : h) } });
        const r = await publishApp(s.deps, { appId: 'muazzin', dryRun });
        const lines = r.summary.split('\n').filter((l) => l.includes('Play stored a different hash'));
        expect(lines).toEqual(['- Play stored a different hash for en-US phoneScreenshots #3; it will be re-uploaded on every publish until this is resolved.']);
      }
    });

    it('never touches a live type that has no local folder, nor a disabled type', async () => {
      const set = await validImages();
      const s = await setup({
        images: { phoneScreenshots: set.phoneScreenshots, icon: set.icon },
        liveImgs: { ...set, featureGraphic: [await validImages().then((v) => v.icon[0]!)] },
        appYml: (y) => `${y}visuals:\n  play:\n    featureGraphic:\n      enabled: false\n`,
      });
      const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
      expect(r).toEqual({ committed: false, summary: 'No changes for muazzin.' });
      expect(s.fake.calls.filter((c) => c.path.endsWith('/featureGraphic'))).toEqual([]);
    });

    it('adds the Images section with thumbnails to the PR comment', async () => {
      const set = await validImages(3);
      const s = await setup({ images: set, liveImgs: { ...set, phoneScreenshots: set.phoneScreenshots.slice(0, 2) } });
      const r = await publishApp(s.deps, {
        appId: 'muazzin', dryRun: true, prNumber: 5, imageBaseUrl: 'https://github.com/bisicos/store-hub/blob/feat',
      });
      const body = ghCalls(s.github, 'commentOnPullRequest')[0]!.args[2] as string;
      expect(body.startsWith(r.summary)).toBe(true);
      expect(body).toContain('en-US phoneScreenshots: 2 → 3 (1 changed)');
      expect(body).toContain('https://github.com/bisicos/store-hub/blob/feat/apps/muazzin/graphics/play/en-US/phoneScreenshots/03.png?raw=true');
    });

    it('publishes a text-only hub as before: no image checks, no image calls, one warning', async () => {
      const set = await validImages();
      const s = await setup({
        images: null,
        liveImgs: set,
        liveListings: (l) => ({ 'en-US': { ...l['en-US']!, title: 'Old title' } }),
      });
      const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
      expect(r.committed).toBe(true);
      expect(r.summary).toContain('Listing updated: en-US');
      expect(r.summary).toContain('- No store images in the hub yet; images are left as they are on Play. (images-not-set-up)');
      expect(s.fake.calls.filter((c) => /\/(phoneScreenshots|featureGraphic|icon)$/.test(c.path))).toEqual([]);
      expect(s.fake.committed().images?.['en-US']?.icon).toHaveLength(1);
    });

    it('refuses a hub whose default language has only screenshots', async () => {
      const set = await validImages();
      const s = await setup({ ...PENDING, images: { phoneScreenshots: set.phoneScreenshots }, liveImgs: set });
      const e = await publishApp(s.deps, { appId: 'muazzin', dryRun: false }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(PublishError);
      expect((e as Error).message).toContain('images.featureGraphic');
      expect((e as Error).message).toContain('images.icon');
      expect(s.fake.editsOpened).toBe(0);
    });

    it('notes ignored images for a language the app does not have', async () => {
      const set = await validImages();
      const s = await setup({ images: set });
      await writeImages(s.appDir, 'ar', set);
      const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
      expect(r.committed).toBe(false);
      expect(r.summary).toContain('graphics/play/ar is ignored: ar is not one of the app languages (images-ignored)');
      expect(s.fake.calls.filter((c) => c.path.includes('/listings/ar'))).toEqual([]);
    });

    it('writes nothing about images to hub files after a commit', async () => {
      const set = await validImages(3);
      const s = await setup({ images: set, liveImgs: { ...set, phoneScreenshots: [] } });
      const tree = async () => {
        const files = (await readdir(s.hubDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
        return Promise.all(files.map(async (e) => [join(e.parentPath, e.name), await readFile(join(e.parentPath, e.name), 'utf8')]));
      };
      const before = await tree();
      const r = await publishApp(s.deps, { appId: 'muazzin', dryRun: false });
      expect(r.committed).toBe(true);
      expect(await tree()).toEqual(before);
    });
  });
});
