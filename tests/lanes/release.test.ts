import { cp, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { serializeRelease, writeLedger, writeRelease } from '../../src/config/load.js';
import type { HubConfig, Ledger, ReleaseFile } from '../../src/config/schema.js';
import type { LaneDeps } from '../../src/lanes/deps.js';
import { prepareRelease, ReleaseError } from '../../src/lanes/release.js';
import { createPlayClient } from '../../src/play/client.js';
import type { PlayLiveState, TrackRelease } from '../../src/types.js';
import { createFakeGitHubClient } from '../helpers/fake-github.js';
import { FakeModel } from '../helpers/fake-model.js';
import { createFakePlay } from '../helpers/fake-play.js';
import { validImages, writeImages } from '../helpers/images.js';

const hub: HubConfig = { hubRepo: 'bisicos/store-hub', ai: { provider: 'anthropic', models: { draft: 'd', classify: 'c' } } };
const NOW = '2026-11-24T00:00:00Z';
const live: PlayLiveState = { details: { defaultLanguage: 'en-US' }, listings: {}, tracks: { production: [] } };
const build = (n: string, version: string, sha: string, tracks: string[]) => ({
  app: 'muazzin', platform: 'android' as const, version, buildNumber: n, commitSha: sha,
  tracks: tracks.map((track) => ({ track, at: `2026-11-2${n.length}T00:00:00Z` })), receivedAt: NOW,
});
const commits = [{ sha: 'c1', message: 'fix: crash on launch' }, { sha: 'c2', message: 'feat: new widget' }];
const release = (version: string, status: 'pending' | 'published'): ReleaseFile => ({
  version, buildNumber: '1', commitSha: 'c1', status, rollout: { steps: [10, 50, 100], currentIndex: 0 }, createdAt: NOW,
});

async function setup(
  ledger: Ledger,
  releases: ReleaseFile[] = [],
  responses: unknown[] = [{ notes: { 'en-US': 'A new widget and a crash fix.' } }],
  production: TrackRelease[] = [],
) {
  const hubDir = await mkdtemp(join(tmpdir(), 'storehub-'));
  await cp(join(import.meta.dirname, '../fixtures/hub'), hubDir, { recursive: true });
  await writeLedger(hubDir, 'muazzin', ledger);
  for (const r of releases) await writeRelease(hubDir, 'muazzin', r);
  const github = createFakeGitHubClient({ commits: { 'bisicos/muazzin': commits } });
  const model = new FakeModel(responses);
  const fake = createFakePlay({ ...live, tracks: { production } });
  const play = createPlayClient({ serviceAccountJson: '{}', packageName: 'com.muazzin.app', fetch: fake.fetch, getAccessToken: async () => 't' });
  const deps: LaneDeps = { hubDir, hub, github, model, play, now: () => NOW };
  return { deps, github, model, fake };
}
const ghCalls = (g: { calls: { method: string; args: unknown[] }[] }, m: string) => g.calls.filter((c) => c.method === m);

describe('prepareRelease', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    s = await setup({ builds: [build('1', '1.0.0', 'c0', ['internal', 'production']), build('2', '1.1.0', 'c2', ['internal'])] });
  });

  it('opens a PR with the notes and release file', async () => {
    const r = await prepareRelease(s.deps, { appId: 'muazzin' });
    expect(r.version).toBe('1.1.0');
    expect(r.buildNumber).toBe('2');
    expect(r.prUrl).toBe('https://github.com/bisicos/store-hub/pull/1');
    const branch = ghCalls(s.github, 'createBranchWithFiles')[0]!.args[0] as { repo: string; branch: string; files: Record<string, string> };
    expect(branch.repo).toBe('bisicos/store-hub');
    expect(branch.branch).toBe('release/muazzin-1.1.0');
    expect(Object.keys(branch.files).sort()).toEqual(['apps/muazzin/notes/1.1.0/en-US.txt', 'apps/muazzin/releases/1.1.0.yml']);
    expect(branch.files['apps/muazzin/notes/1.1.0/en-US.txt']).toBe('A new widget and a crash fix.\n');
    expect(branch.files['apps/muazzin/releases/1.1.0.yml']).toBe(
      serializeRelease({ ...release('1.1.0', 'pending'), buildNumber: '2', commitSha: 'c2' }),
    );
    const pr = ghCalls(s.github, 'openPullRequest')[0]!.args[0] as { title: string; repo: string };
    expect(pr.title).toBe('Release Muazzin 1.1.0');
    expect(pr.repo).toBe('bisicos/store-hub');
    expect(ghCalls(s.github, 'compareCommits')[0]!.args).toEqual(['bisicos/muazzin', 'c0', 'c2']);
  });

  it('puts the Images section with thumbnails in the body', async () => {
    await writeImages(join(s.deps.hubDir, 'apps', 'muazzin'), 'en-US', await validImages());
    const r = await prepareRelease(s.deps, { appId: 'muazzin', dryRun: true, imageBaseUrl: 'https://github.com/bisicos/store-hub/blob/main' });
    expect(r.body).toContain('en-US phoneScreenshots: 0 → 2 (2 changed)');
    expect(r.body).toContain('en-US icon: 0 → 1 (1 changed)');
    expect(r.body).toContain('https://github.com/bisicos/store-hub/blob/main/apps/muazzin/graphics/play/en-US/icon.png?raw=true');
  });

  it('warns once and reads no live images for a hub without graphics', async () => {
    const r = await prepareRelease(s.deps, { appId: 'muazzin', dryRun: true });
    expect(r.issues).toContainEqual(expect.objectContaining({ level: 'warning', code: 'images-not-set-up' }));
    expect(r.body).not.toContain('### Images');
    expect(s.fake.calls.filter((c) => /\/(phoneScreenshots|featureGraphic|icon)$/.test(c.path))).toEqual([]);
  });

  it('reports image errors in the body once graphics exist', async () => {
    const set = await validImages();
    await writeImages(join(s.deps.hubDir, 'apps', 'muazzin'), 'en-US', { phoneScreenshots: set.phoneScreenshots });
    const r = await prepareRelease(s.deps, { appId: 'muazzin', dryRun: true });
    expect(r.issues.filter((i) => i.code === 'image-missing').map((i) => i.field)).toEqual(['images.featureGraphic', 'images.icon']);
    expect(r.body).toContain('Checks failed');
  });

  it('puts the rollout line and checklist in the body', async () => {
    const r = await prepareRelease(s.deps, { appId: 'muazzin' });
    expect(r.body).toContain('Promotes build 2 (1.1.0) along internal -> production, first rollout step 10%.');
    expect(r.body).toContain('- [ ] Notes reviewed in every language');
  });

  it('dry run makes no GitHub write calls but returns the body', async () => {
    const r = await prepareRelease(s.deps, { appId: 'muazzin', dryRun: true });
    expect(r.prUrl).toBeUndefined();
    expect(r.body).toContain('first rollout step 10%');
    expect(ghCalls(s.github, 'createBranchWithFiles')).toEqual([]);
    expect(ghCalls(s.github, 'openPullRequest')).toEqual([]);
  });

  it('refuses an already published version', async () => {
    const t = await setup({ builds: [build('2', '1.1.0', 'c2', ['internal'])] }, [release('1.1.0', 'published')]);
    await expect(prepareRelease(t.deps, { appId: 'muazzin' })).rejects.toThrow(ReleaseError);
    await expect(prepareRelease(t.deps, { appId: 'muazzin' })).rejects.toThrow(
      'Version 1.1.0 is already published. Merge the version-bump PR on bisicos/muazzin and ship a new build first.',
    );
  });

  it('refuses a build that never reached internal', async () => {
    const t = await setup({ builds: [build('3', '1.2.0', 'c2', [])] });
    await expect(prepareRelease(t.deps, { appId: 'muazzin', buildNumber: '3' })).rejects.toThrow(
      'Build 3 never reached the internal track; production only takes tested builds.',
    );
  });

  it('refuses when there is no build', async () => {
    const t = await setup({ builds: [] });
    await expect(prepareRelease(t.deps, { appId: 'muazzin' })).rejects.toThrow('No build is waiting to be released for muazzin.');
  });

  it('refuses an explicit build that is not in the ledger', async () => {
    const e = await prepareRelease(s.deps, { appId: 'muazzin', buildNumber: '99' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ReleaseError);
    expect((e as Error).message).toBe('Build 99 is not in the ledger.');
  });

  it('still opens the PR when checks fail, with a banner on top', async () => {
    const long = { notes: { 'en-US': 'x'.repeat(501) } };
    const t = await setup({ builds: [build('2', '1.1.0', 'c2', ['internal'])] }, [], [long, long]);
    const r = await prepareRelease(t.deps, { appId: 'muazzin' });
    expect(r.issues.some((i) => i.level === 'error')).toBe(true);
    expect(r.body.startsWith('**Checks failed — this PR cannot be merged until the errors below are fixed.**')).toBe(true);
    expect(ghCalls(t.github, 'openPullRequest')).toHaveLength(1);
  });

  it('refuses when another release is pending', async () => {
    const t = await setup({ builds: [build('2', '1.1.0', 'c2', ['internal'])] }, [release('1.0.5', 'pending')]);
    await expect(prepareRelease(t.deps, { appId: 'muazzin' })).rejects.toThrow(
      'A release for muazzin is already pending (1.0.5). Merge or close its PR first.',
    );
  });

  it.each(['1.1.0', '7 (1.1.0)', '1.1.0 (7)'])('refuses a version already live on production under the name %j', async (name) => {
    const t = await setup(
      { builds: [build('2', '1.1.0', 'c2', ['internal'])] },
      [],
      undefined,
      [{ versionCodes: ['7'], status: 'completed', name, releaseNotes: {} }],
    );
    const e = await prepareRelease(t.deps, { appId: 'muazzin' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ReleaseError);
    expect((e as Error).message).toBe(
      'Version 1.1.0 is already live on production for muazzin. Merge the version-bump PR on bisicos/muazzin and ship a new build first.',
    );
    expect(ghCalls(t.github, 'openPullRequest')).toEqual([]);
  });

  it('does not mistake a similar version name for the same version', async () => {
    const t = await setup(
      { builds: [build('2', '1.1.0', 'c2', ['internal'])] },
      [],
      undefined,
      [{ versionCodes: ['7'], status: 'completed', name: '11.1.0', releaseNotes: {} }, { versionCodes: ['8'], status: 'completed', name: '1.1.01', releaseNotes: {} }],
    );
    await expect(prepareRelease(t.deps, { appId: 'muazzin', dryRun: true })).resolves.toMatchObject({ version: '1.1.0' });
  });

  it('warns in the body on the first release that notes came from the last 50 commits', async () => {
    const t = await setup({ builds: [build('2', '1.1.0', 'c2', ['internal'])] });
    const r = await prepareRelease(t.deps, { appId: 'muazzin', dryRun: true });
    expect(r.body).toContain('> First storehub release: notes were drafted from the last 50 commits — review them carefully.');
    const later = await prepareRelease(s.deps, { appId: 'muazzin', dryRun: true });
    expect(later.body).not.toContain('First storehub release');
  });
});
