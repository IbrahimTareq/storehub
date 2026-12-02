import { cp, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readRelease, writeLedger, writeRelease } from '../../src/config/load.js';
import type { HubConfig, ReleaseFile } from '../../src/config/schema.js';
import type { LaneDeps } from '../../src/lanes/deps.js';
import { rolloutHalt, rolloutNext, rolloutResume } from '../../src/lanes/rollout.js';
import { createPlayClient } from '../../src/play/client.js';
import type { TrackRelease } from '../../src/types.js';
import { createFakeGitHubClient } from '../helpers/fake-github.js';
import { FakeModel } from '../helpers/fake-model.js';
import { createFakePlay } from '../helpers/fake-play.js';

const hub: HubConfig = { hubRepo: 'bisicos/store-hub', ai: { provider: 'anthropic', models: { draft: 'd', classify: 'c' } } };
const PREV: TrackRelease = { versionCodes: ['1'], status: 'completed', releaseNotes: { 'en-US': 'First release.' } };
const STAGED: TrackRelease = { versionCodes: ['2'], status: 'inProgress', userFraction: 0.1, releaseNotes: { 'en-US': 'New widget.' } };

const published = (currentIndex = 0, steps = [10, 50, 100]): ReleaseFile => ({
  version: '1.0.0', buildNumber: '2', commitSha: 'c2', status: 'published', rollout: { steps, currentIndex },
  createdAt: '2026-11-25T00:00:00Z', publishedAt: '2026-11-26T00:00:00Z',
});

async function setup(o: { releases?: ReleaseFile[]; production?: TrackRelease[] } = {}) {
  const hubDir = await mkdtemp(join(tmpdir(), 'storehub-'));
  await cp(join(import.meta.dirname, '../fixtures/hub'), hubDir, { recursive: true });
  await writeLedger(hubDir, 'muazzin', { builds: [] });
  for (const r of o.releases ?? [published()]) await writeRelease(hubDir, 'muazzin', r);
  const fake = createFakePlay({ details: { defaultLanguage: 'en-US' }, listings: {}, tracks: { production: o.production ?? [PREV, STAGED] } });
  const play = createPlayClient({ serviceAccountJson: '{}', packageName: 'com.muazzin.app', fetch: fake.fetch, getAccessToken: async () => 't' });
  const deps: LaneDeps = { hubDir, hub, github: createFakeGitHubClient({}), model: new FakeModel([]), play, now: () => 'now' };
  return { deps, fake, hubDir };
}
const index = async (hubDir: string) => (await readRelease(hubDir, 'muazzin', '1.0.0'))?.rollout.currentIndex;
const puts = (f: { calls: { method: string; path: string }[] }) => f.calls.filter((c) => c.method === 'PUT' && c.path.includes('/tracks/'));

describe('rollout', () => {
  it('next steps 10 -> 50 -> 100, completing and dropping the previous release', async () => {
    const s = await setup();
    expect(await rolloutNext(s.deps, 'muazzin')).toEqual({ fraction: 0.5, status: 'inProgress' });
    expect(s.fake.committed().tracks.production).toEqual([PREV, { ...STAGED, userFraction: 0.5 }]);
    expect(await index(s.hubDir)).toBe(1);
    expect(puts(s.fake)).toHaveLength(1);

    expect(await rolloutNext(s.deps, 'muazzin')).toEqual({ fraction: 1, status: 'completed' });
    const { userFraction: _u, ...rest } = STAGED;
    expect(s.fake.committed().tracks.production).toEqual([{ ...rest, status: 'completed' }]);
    expect(await index(s.hubDir)).toBe(2);

    await expect(rolloutNext(s.deps, 'muazzin')).rejects.toThrow('Rollout for muazzin 1.0.0 is already at 100%.');
    expect(await index(s.hubDir)).toBe(2);
  });

  it('halt keeps the fraction and leaves other releases untouched; next refuses while halted', async () => {
    const s = await setup();
    expect(await rolloutHalt(s.deps, 'muazzin')).toEqual({ fraction: 0.1, status: 'halted' });
    expect(s.fake.committed().tracks.production).toEqual([PREV, { ...STAGED, status: 'halted' }]);
    expect(await index(s.hubDir)).toBe(0);
    await expect(rolloutNext(s.deps, 'muazzin')).rejects.toThrow('Rollout is halted; run storehub rollout muazzin resume first.');
  });

  it('resume sets inProgress at the current step', async () => {
    const s = await setup({
      releases: [published(1)],
      production: [PREV, { ...STAGED, status: 'halted', userFraction: 0.5 }],
    });
    expect(await rolloutResume(s.deps, 'muazzin')).toEqual({ fraction: 0.5, status: 'inProgress' });
    expect(s.fake.committed().tracks.production).toEqual([PREV, { ...STAGED, userFraction: 0.5 }]);
  });

  it('refuses invalid transitions and missing state', async () => {
    const s = await setup();
    await expect(rolloutResume(s.deps, 'muazzin')).rejects.toThrow('Rollout for muazzin 1.0.0 is not halted.');
    const done = await setup({ releases: [published(2)], production: [{ ...STAGED, status: 'completed' }] });
    await expect(rolloutHalt(done.deps, 'muazzin')).rejects.toThrow('Rollout for muazzin 1.0.0 is already complete and cannot be halted.');
    const none = await setup({ releases: [{ ...published(), status: 'pending' }] });
    await expect(rolloutNext(none.deps, 'muazzin')).rejects.toThrow('No published release to roll out for muazzin.');
    const off = await setup({ production: [PREV] });
    await expect(rolloutNext(off.deps, 'muazzin')).rejects.toThrow('Build 2 is not on production for muazzin.');
    expect(puts(s.fake)).toHaveLength(0);
    expect(puts(off.fake)).toHaveLength(0);
  });

  it('does not write the release file when the Play commit fails', async () => {
    const s = await setup();
    s.deps.play.commitEdit = async () => { throw new Error('boom'); };
    await expect(rolloutNext(s.deps, 'muazzin')).rejects.toThrow('boom');
    expect(await index(s.hubDir)).toBe(0);
    expect(await readFile(join(s.hubDir, 'apps/muazzin/releases/1.0.0.yml'), 'utf8')).toContain('currentIndex: 0');
  });
});
