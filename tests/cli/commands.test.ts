import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLedger, readRelease, writeLedger, writeRelease } from '../../src/config/load.js';
import type { Ledger, ReleaseFile } from '../../src/config/schema.js';
import { readPlayListings } from '../../src/content/listing.js';
import { writeNotes } from '../../src/content/notes.js';
import type { PlayLiveState, TrackRelease } from '../../src/types.js';
import { imageBaseUrl } from '../../src/cli/commands/publish.js';
import { cliHarness, type RunCall } from '../helpers/cli.js';
import { liveImages, validImages, writeImages } from '../helpers/images.js';

const TITLE = 'apps/muazzin/listing/play/en-US/title.txt';
const changed = (c: RunCall) => (c.cmd === 'git' && c.args[0] === 'diff' ? { code: 1 } : undefined);
const gitArgs = (runs: RunCall[]) => runs.filter((c) => c.cmd === 'git').map((c) => c.args.join(' '));

async function liveFromFixture(hubDir: string, tracks: PlayLiveState['tracks'] = {}): Promise<PlayLiveState> {
  return { details: { defaultLanguage: 'en-US' }, listings: await readPlayListings(join(hubDir, 'apps', 'muazzin')), tracks };
}

describe('storehub check', () => {
  it('exits 0 on the fixture and 1 with a 31-character title', async () => {
    const h = await cliHarness();
    expect((await h.run('check')).code).toBe(0);
    await writeFile(join(h.hubDir, TITLE), 'A'.repeat(31));
    const r = await h.run('check', 'muazzin');
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('too-long');
    expect(h.fake.calls).toHaveLength(0);
  });

  it('--json prints parseable JSON with the issues', async () => {
    const h = await cliHarness();
    await writeFile(join(h.hubDir, TITLE), 'A'.repeat(31));
    const r = await h.run('check', '--json');
    expect(r.code).toBe(1);
    const j = JSON.parse(r.stdout) as { ok: boolean; apps: { app: string; issues: { code: string }[] }[] };
    expect(j.ok).toBe(false);
    expect(j.apps[0]!.issues.map((i) => i.code)).toContain('too-long');
  });

  it('exits 1 and names image-alpha when the feature graphic has an alpha channel', async () => {
    const h = await cliHarness();
    const set = await validImages();
    set.featureGraphic = [await sharp(set.featureGraphic[0]!).ensureAlpha().png().toBuffer()];
    await writeImages(join(h.hubDir, 'apps', 'muazzin'), 'en-US', set);
    const r = await h.run('check');
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('image-alpha');
  });

  it('exits 0 with only the images-not-set-up warning on a text-only hub, and errors on a captionless scene', async () => {
    const h = await cliHarness();
    const dir = join(h.hubDir, 'apps', 'muazzin', 'screenshots');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'scenes.yml'), 'scenes: []\n');
    const ok = await h.run('check');
    expect(ok.code).toBe(0);
    expect(ok.stdout).toContain('images-not-set-up');
    await writeFile(join(dir, 'scenes.yml'), 'scenes:\n  - { id: home, flow: home.yml, note: Home }\n');
    const bad = await h.run('check');
    expect(bad.code).toBe(1);
    expect(bad.stdout).toContain('caption-missing');
  });

  it('reports scenes-invalid for an invalid scenes.yml, the same issue the dashboard shows', async () => {
    const h = await cliHarness();
    const dir = join(h.hubDir, 'apps', 'muazzin', 'screenshots');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'scenes.yml'), 'scenes:\n  - { id: Bad Id, flow: x, note: y }\n');
    const r = await h.run('check', '--json');
    expect(r.code).toBe(1);
    const j = JSON.parse(r.stdout) as { apps: { issues: { code: string; field: string }[] }[] };
    expect(j.apps[0]!.issues.filter((i) => i.code === 'scenes-invalid')).toEqual([expect.objectContaining({ field: 'scenes' })]);
  });

  it("checks the pending release's notes", async () => {
    const h = await cliHarness();
    await writeRelease(h.hubDir, 'muazzin', {
      version: '1.1.0', buildNumber: '5', commitSha: 'c', status: 'pending', rollout: { steps: [10, 100], currentIndex: 0 }, createdAt: 'x',
    });
    await writeNotes(join(h.hubDir, 'apps', 'muazzin'), '1.1.0', { 'en-US': 'TODO' });
    const r = await h.run('check');
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('placeholder');
  });
});

describe('storehub pull and diff', () => {
  it('pull writes the live listings and commits nothing', async () => {
    const h = await cliHarness({ live: { details: { defaultLanguage: 'en-US' }, listings: { 'en-US': { title: 'Live', shortDescription: 's', fullDescription: 'f' } }, tracks: {} } });
    expect((await h.run('pull', 'muazzin')).code).toBe(0);
    expect(await readFile(join(h.hubDir, TITLE), 'utf8')).toContain('Live');
    expect(h.fake.editsCommitted).toBe(0);
    expect(h.packages).toEqual(['com.muazzin.app']);
  });

  it('diff prints markdown with --markdown and JSON with --json', async () => {
    const h = await cliHarness({ live: { details: { defaultLanguage: 'en-US' }, listings: { 'en-US': { title: 'Old', shortDescription: 's', fullDescription: 'f' } }, tracks: {} } });
    const md = await h.run('diff', 'muazzin', '--markdown');
    expect(md.code).toBe(0);
    expect(md.stdout).toContain('## Play listing changes for muazzin');
    const j = JSON.parse((await h.run('--json', 'diff', 'muazzin')).stdout) as { listingChanges: unknown[] };
    expect(j.listingChanges.length).toBeGreaterThan(0);
  });
});

const payload = { app: 'muazzin', platform: 'android', version: '1.0.0', buildNumber: '2', commitSha: 'c2' };

describe('storehub internal', () => {
  it('records the build and commits the state with [skip ci], then pushes', async () => {
    const internal: TrackRelease[] = [{ versionCodes: ['2'], status: 'completed', releaseNotes: {} }];
    const h = await cliHarness({ runner: changed, live: { details: { defaultLanguage: 'en-US' }, listings: {}, tracks: { internal } } });
    const r = await h.run('internal', '--payload', JSON.stringify(payload));
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect((await readLedger(h.hubDir, 'muazzin')).builds[0]!.tracks[0]!.track).toBe('internal');
    const git = gitArgs(h.runs);
    expect(git).toEqual(['add -- apps/muazzin/state', 'diff --cached --quiet', 'commit -m chore(muazzin): record build 2 [skip ci]', 'pull --rebase', 'push']);
    expect(h.runs.every((c) => c.cwd === h.hubDir)).toBe(true);
  });

  it('does not commit when nothing changed', async () => {
    const internal: TrackRelease[] = [{ versionCodes: ['2'], status: 'completed', releaseNotes: {} }];
    const h = await cliHarness({ live: { details: { defaultLanguage: 'en-US' }, listings: {}, tracks: { internal } } });
    expect((await h.run('internal', '--payload', JSON.stringify(payload))).code).toBe(0);
    expect(gitArgs(h.runs).some((a) => a.startsWith('commit') || a.startsWith('push'))).toBe(false);
  });

  it('exits 1 when the build never shows up on internal, after committing the ledger', async () => {
    const h = await cliHarness({ runner: changed, deps: { sleep: async () => {} } });
    const r = await h.run('internal', '--payload', JSON.stringify(payload));
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('was not found on the internal track');
    expect(r.stdout).toContain('Opened https://github.com/bisicos/store-hub/issues/1');
    expect((await readLedger(h.hubDir, 'muazzin')).builds[0]!.buildNumber).toBe('2');
    expect(gitArgs(h.runs)).toEqual(['add -- apps/muazzin/state', 'diff --cached --quiet', 'commit -m chore(muazzin): record build 2 [skip ci]', 'pull --rebase', 'push']);
  });

  it('exits 2 on an invalid payload without printing a stack', async () => {
    const h = await cliHarness();
    const r = await h.run('internal', '--payload', '{"app":"muazzin"}');
    expect(r.code).toBe(2);
    expect(r.stderr).not.toMatch(/\n\s+at /);
    expect(h.runs).toHaveLength(0);
  });
});

const LEDGER: Ledger = {
  builds: [
    { app: 'muazzin', platform: 'android', version: '0.9.0', buildNumber: '1', commitSha: 'c0', tracks: [{ track: 'internal', at: 'x' }, { track: 'production', at: 'x' }], receivedAt: 'x' },
    { app: 'muazzin', platform: 'android', version: '1.0.0', buildNumber: '2', commitSha: 'c2', tracks: [{ track: 'internal', at: 'x' }], receivedAt: 'x' },
  ],
};

describe('storehub release', () => {
  it('dry-run prints the PR body and opens nothing', async () => {
    const h = await cliHarness();
    await writeLedger(h.hubDir, 'muazzin', LEDGER);
    const r = await h.run('release', 'muazzin', '--dry-run');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('## Play listing changes for muazzin');
    expect(h.github.calls.some((c) => c.method === 'openPullRequest')).toBe(false);
  });

  it('exits 1 on a refusal with the message only', async () => {
    const h = await cliHarness();
    const r = await h.run('release', 'muazzin', '--build', '99');
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe('Build 99 is not in the ledger.');
  });

  it('opens the release PR', async () => {
    const h = await cliHarness();
    await writeLedger(h.hubDir, 'muazzin', LEDGER);
    const r = await h.run('--json', 'release', 'muazzin', '--build', '2');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ version: '1.0.0', buildNumber: '2', prUrl: 'https://github.com/bisicos/store-hub/pull/1' });
  });
});

const pending: ReleaseFile = { version: '1.0.0', buildNumber: '2', commitSha: 'c2', status: 'pending', rollout: { steps: [10, 50, 100], currentIndex: 0 }, createdAt: 'x' };

async function publishSetup() {
  const base = await cliHarness();
  await writeLedger(base.hubDir, 'muazzin', LEDGER);
  await writeRelease(base.hubDir, 'muazzin', pending);
  await writeNotes(join(base.hubDir, 'apps', 'muazzin'), '1.0.0', { 'en-US': 'New widget.' });
  const images = await validImages();
  await writeImages(join(base.hubDir, 'apps', 'muazzin'), 'en-US', images);
  const live = {
    ...(await liveFromFixture(base.hubDir, { production: [{ versionCodes: ['1'], status: 'completed', releaseNotes: { 'en-US': 'First.' } }] })),
    images: { 'en-US': liveImages(images) },
  };
  const h = await cliHarness({ hubDir: base.hubDir, live, runner: changed });
  return { h };
}

describe('storehub publish', () => {
  it('points image thumbnails at the PR branch, else the commit, else main', () => {
    expect(imageBaseUrl('o/hub', { GITHUB_HEAD_REF: 'feat/x', GITHUB_SHA: 'abc' })).toBe('https://github.com/o/hub/blob/feat/x');
    expect(imageBaseUrl('o/hub', { GITHUB_HEAD_REF: '', GITHUB_SHA: 'abc' })).toBe('https://github.com/o/hub/blob/abc');
    expect(imageBaseUrl('o/hub', {})).toBe('https://github.com/o/hub/blob/main');
  });

  it('publishes, records and commits state and releases with [skip ci]', async () => {
    const { h } = await publishSetup();
    const r = await h.run('publish', '--pr', '4');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect((await readRelease(h.hubDir, 'muazzin', '1.0.0'))!.status).toBe('published');
    expect(h.fake.editsCommitted).toBe(1);
    const git = gitArgs(h.runs);
    expect(git[0]).toBe('add -- apps/muazzin/state apps/muazzin/releases');
    expect(git.find((a) => a.startsWith('commit'))).toMatch(/\[skip ci\]$/);
    expect(git.at(-1)).toBe('push');
    expect(h.github.calls.some((c) => c.method === 'commentOnPullRequest' && c.args[1] === 4)).toBe(true);
  });

  it('--dry-run commits nothing anywhere', async () => {
    const { h } = await publishSetup();
    const r = await h.run('publish', '--app', 'muazzin', '--dry-run');
    expect(r.code).toBe(0);
    expect(h.fake.editsCommitted).toBe(0);
    expect(h.runs).toHaveLength(0);
  });

  it('exits 1 when a check fails, with --json results', async () => {
    const { h } = await publishSetup();
    await writeFile(join(h.hubDir, TITLE), 'A'.repeat(31));
    const r = await h.run('--json', 'publish');
    expect(r.code).toBe(1);
    const j = JSON.parse(r.stdout) as { results: { appId: string; ok: boolean }[] };
    expect(j.results).toEqual([expect.objectContaining({ appId: 'muazzin', ok: false })]);
    expect(h.fake.editsCommitted).toBe(0);
  });

  it('reports per app and continues past a failure', async () => {
    const { h } = await publishSetup();
    await cp(join(h.hubDir, 'apps/muazzin'), join(h.hubDir, 'apps/broken'), { recursive: true });
    await writeFile(join(h.hubDir, 'apps/broken/app.yml'), 'id: broken\n');
    const r = await h.run('--json', 'publish');
    expect(r.code).toBe(1);
    const j = JSON.parse(r.stdout) as { results: { appId: string; ok: boolean; committed: boolean }[] };
    expect(j.results.map((x) => [x.appId, x.ok, x.committed])).toEqual([
      ['broken', false, false],
      ['muazzin', true, true],
    ]);
    expect((await readRelease(h.hubDir, 'muazzin', '1.0.0'))!.status).toBe('published');
  });

  it('--app exits 1 on a PublishError', async () => {
    const { h } = await publishSetup();
    await writeFile(join(h.hubDir, TITLE), 'A'.repeat(31));
    const r = await h.run('publish', '--app', 'muazzin');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Checks failed for muazzin');
  });
});

describe('storehub rollout', () => {
  it('steps the rollout, records it in the release file and commits it', async () => {
    const base = await cliHarness();
    await writeRelease(base.hubDir, 'muazzin', { ...pending, status: 'published', publishedAt: 'x' });
    const live: PlayLiveState = { details: { defaultLanguage: 'en-US' }, listings: {}, tracks: { production: [{ versionCodes: ['2'], status: 'inProgress', userFraction: 0.1, releaseNotes: {} }] } };
    const h = await cliHarness({ hubDir: base.hubDir, live, runner: changed });
    const r = await h.run('--json', 'rollout', 'muazzin', 'next');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ app: 'muazzin', fraction: 0.5, status: 'inProgress' });
    expect((await readRelease(h.hubDir, 'muazzin', '1.0.0'))!.rollout.currentIndex).toBe(1);
    expect(gitArgs(h.runs)).toEqual([
      'add -- apps/muazzin/releases', 'diff --cached --quiet', 'commit -m chore(muazzin): rollout next [skip ci]', 'pull --rebase', 'push',
    ]);
  });

  it('exits 1 on a RolloutError', async () => {
    const h = await cliHarness();
    const r = await h.run('rollout', 'muazzin', 'halt');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('No published release');
  });

  it('rejects an unknown action', async () => {
    const h = await cliHarness();
    expect((await h.run('rollout', 'muazzin', 'sideways')).code).toBe(1);
  });
});

describe('pushing state from a stale checkout', () => {
  const internal: TrackRelease[] = [{ versionCodes: ['2'], status: 'completed', releaseNotes: {} }];
  const live: PlayLiveState = { details: { defaultLanguage: 'en-US' }, listings: {}, tracks: { internal } };

  it('rebases and retries once when the first push is rejected', async () => {
    let pushes = 0;
    const h = await cliHarness({ live, runner: (c) => changed(c) ?? (c.args[0] === 'push' && ++pushes === 1 ? { code: 1, stderr: 'rejected' } : undefined) });
    const r = await h.run('internal', '--payload', JSON.stringify(payload));
    expect(r.code).toBe(0);
    expect(gitArgs(h.runs).slice(2)).toEqual(['commit -m chore(muazzin): record build 2 [skip ci]', 'pull --rebase', 'push', 'pull --rebase', 'push']);
  });

  it('exits 1 saying the store change was applied when both pushes fail', async () => {
    const h = await cliHarness({ live, runner: (c) => changed(c) ?? (c.args[0] === 'push' ? { code: 1, stderr: 'rejected' } : undefined) });
    const r = await h.run('internal', '--payload', JSON.stringify(payload));
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe('State changes for muazzin could not be pushed; the store change WAS applied. Run storehub publish again to record it.');
    expect(gitArgs(h.runs).filter((a) => a === 'push')).toHaveLength(2);
  });

  it('aborts a failed rebase before retrying', async () => {
    let pulls = 0;
    const h = await cliHarness({ live, runner: (c) => changed(c) ?? (c.args[0] === 'pull' && ++pulls === 1 ? { code: 1 } : undefined) });
    expect((await h.run('internal', '--payload', JSON.stringify(payload))).code).toBe(0);
    expect(gitArgs(h.runs).slice(3)).toEqual(['pull --rebase', 'rebase --abort', 'pull --rebase', 'push']);
  });
});

describe('storehub --help', () => {
  it('lists every command', async () => {
    const h = await cliHarness();
    const r = await h.run('--help');
    expect(r.code).toBe(0);
    for (const c of ['init', 'connect', 'add', 'pull', 'check', 'diff', 'internal', 'release', 'publish', 'rollout']) {
      expect(r.stdout).toMatch(new RegExp(`\\n\\s+${c}\\b`));
    }
  });
});
