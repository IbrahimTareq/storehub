import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { loadApp } from '../../src/config/load.js';
import { createPlayClient } from '../../src/play/client.js';
import { readPlayListings } from '../../src/content/listing.js';
import type { PlayLiveState } from '../../src/types.js';
import { cliHarness, copyFixture, type RunCall } from '../helpers/cli.js';
import { createFakePlay } from '../helpers/fake-play.js';
import type { RunResult } from '../../src/cli/run.js';

const LIVE: PlayLiveState = {
  details: { defaultLanguage: 'en-US' },
  listings: {
    'en-US': { title: 'Muazzin', shortDescription: 'Prayer times and athan.', fullDescription: 'Live full description.' },
    ar: { title: 'مؤذن', shortDescription: 'مواقيت الصلاة', fullDescription: 'وصف كامل' },
  },
  tracks: {},
};
const WF = '.eas/workflows/deploy-production.yml';

async function setup(runner?: (c: RunCall) => Partial<RunResult> | undefined) {
  const hubDir = await copyFixture('hub');
  await rm(join(hubDir, 'apps', 'muazzin'), { recursive: true });
  const appDir = await copyFixture('app');
  const h = await cliHarness({ hubDir, live: LIVE, runner });
  return { h, hubDir, appDir };
}

type Jobs = Record<string, Record<string, unknown>>;

let cfgDir: string;
const savedCfg = process.env.STOREHUB_CONFIG_DIR;
beforeEach(async () => {
  cfgDir = await mkdtemp(join(tmpdir(), 'storehub-cfg-'));
  process.env.STOREHUB_CONFIG_DIR = cfgDir;
});
afterEach(() => {
  if (savedCfg === undefined) delete process.env.STOREHUB_CONFIG_DIR;
  else process.env.STOREHUB_CONFIG_DIR = savedCfg;
});

describe('storehub add: visuals', () => {
  it('writes visuals defaults, the three stub files and records the app repo path', async () => {
    const { h, hubDir, appDir } = await setup();
    expect((await h.run('add', appDir, '--repo', 'bisicos/muazzin')).code).toBe(0);
    const appYml = parse(await readFile(join(hubDir, 'apps/muazzin/app.yml'), 'utf8')) as { visuals: unknown };
    expect(appYml.visuals).toEqual({
      play: { screenshots: { device: 'pixel-10-pro', previewVideo: false }, featureGraphic: { enabled: true }, icon: { source: 'app' } },
    });
    const dir = join(hubDir, 'apps/muazzin');
    expect(parse(await readFile(join(dir, 'screenshots/scenes.yml'), 'utf8'))).toEqual({ scenes: [] });
    expect(parse(await readFile(join(dir, 'screenshots/captions/en-US.yml'), 'utf8'))).toEqual({ captions: [] });
    expect(parse(await readFile(join(dir, 'graphics/feature-graphic.yml'), 'utf8'))).toEqual({ headline: { 'en-US': 'Muazzin' } });
    expect(parse(await readFile(join(cfgDir, 'paths.yml'), 'utf8'))).toEqual({ apps: { muazzin: appDir } });
  });

  it('on resume keeps edited visuals files and fills in missing ones', async () => {
    const { h, hubDir, appDir } = await setup();
    expect((await h.run('add', appDir, '--repo', 'bisicos/muazzin')).code).toBe(0);
    const dir = join(hubDir, 'apps/muazzin');
    await writeFile(join(dir, 'screenshots/scenes.yml'), 'scenes:\n  - { id: home, flow: home.yml, note: Home }\n');
    await writeFile(join(dir, 'graphics/feature-graphic.yml'), 'headline:\n  en-US: Edited\n');
    await rm(join(dir, 'screenshots/captions'), { recursive: true });
    expect((await h.run('add', appDir, '--repo', 'bisicos/muazzin')).code).toBe(0);
    expect(await readFile(join(dir, 'screenshots/scenes.yml'), 'utf8')).toContain('id: home');
    expect(await readFile(join(dir, 'graphics/feature-graphic.yml'), 'utf8')).toContain('Edited');
    expect(parse(await readFile(join(dir, 'screenshots/captions/en-US.yml'), 'utf8'))).toEqual({ captions: [] });
  });

  it('keeps other apps in paths.yml', async () => {
    await mkdir(cfgDir, { recursive: true });
    await writeFile(join(cfgDir, 'paths.yml'), 'apps:\n  other: /x\n');
    const { h, appDir } = await setup();
    expect((await h.run('add', appDir, '--repo', 'bisicos/muazzin')).code).toBe(0);
    expect(parse(await readFile(join(cfgDir, 'paths.yml'), 'utf8'))).toEqual({ apps: { other: '/x', muazzin: appDir } });
  });
});

describe('storehub add', () => {
  it('writes app.yml and the live listings, inserts the notify job and opens a PR on a branch', async () => {
    const { h, hubDir, appDir } = await setup();
    const before = await readFile(join(appDir, WF), 'utf8');
    const r = await h.run('add', appDir, '--repo', 'bisicos/muazzin');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);

    const app = await loadApp(hubDir, 'muazzin');
    expect(app).toMatchObject({ id: 'muazzin', name: 'Muazzin', repo: 'bisicos/muazzin', easOwner: 'bisicos' });
    expect(app.stores.play).toMatchObject({ packageName: 'com.muazzin.app', defaultLanguage: 'en-US', languages: ['ar', 'en-US'] });
    expect(h.packages).toEqual(['com.muazzin.app']);
    expect(await readPlayListings(join(hubDir, 'apps', 'muazzin'))).toEqual(LIVE.listings);
    expect(h.fake.editsCommitted).toBe(0);

    const after = await readFile(join(appDir, WF), 'utf8');
    const oldJobs = (parse(before) as { jobs: Jobs }).jobs;
    const newJobs = (parse(after) as { jobs: Jobs }).jobs;
    const keys = Object.keys(newJobs);
    expect(keys.indexOf('storehub_notify')).toBe(keys.indexOf('android_submit') + 1);
    for (const k of Object.keys(oldJobs)) expect(newJobs[k]).toEqual(oldJobs[k]);
    expect(keys).toHaveLength(Object.keys(oldJobs).length + 1);
    const notify = newJobs.storehub_notify!;
    expect(notify.needs).toEqual(['android_build', 'android_submit']);
    const steps = notify.steps as { uses?: string; run?: string }[];
    expect(steps[0]).toEqual({ uses: 'eas/checkout' });
    const script = steps.map((s) => s.run ?? '').join('\n');
    expect(script).not.toContain('build:view');
    expect(script).not.toContain('${{');
    // The build job's documented outputs, through the job's env, never inside the script.
    expect(notify.env).toEqual({
      APP_VERSION: '${{ needs.android_build.outputs.app_version }}',
      APP_BUILD_VERSION: '${{ needs.android_build.outputs.app_build_version }}',
      GIT_COMMIT_HASH: '${{ needs.android_build.outputs.git_commit_hash }}',
    });
    expect(script).toContain('process.env');
    expect(script).toContain('https://api.github.com/repos/bisicos/store-hub/dispatches');
    expect(script).toContain('storehub-build');
    expect(script).toContain('STOREHUB_DISPATCH_TOKEN');
    expect(after).not.toMatch(/\{\{ ?(HUB_REPO|APP_ID) ?\}\}/);
    // Everything outside the inserted block is byte-for-byte unchanged.
    expect(after.replace(/\n\n  # Added by storehub[\s\S]*?(?=\n\n  android_update:)/, '')).toBe(before);

    expect(r.stdout).toContain('+  storehub_notify:');
    const git = h.runs.filter((c) => c.cmd === 'git').map((c) => c.args.join(' '));
    expect(git).toContain('checkout -b storehub/notify-job origin/main');
    expect(git).toContain('push -u origin storehub/notify-job');
    expect(git.filter((a) => a.startsWith('push')).every((a) => !/\bmain\b/.test(a))).toBe(true);
    const pr = h.runs.find((c) => c.cmd === 'gh')!;
    expect(pr.args.slice(0, 2)).toEqual(['pr', 'create']);
    expect(pr.args).toContain('bisicos/muazzin');
    expect(h.runs.every((c) => c.cwd === appDir)).toBe(true);
  });

  it("branches from the app repo's default remote branch, not the current checkout", async () => {
    const { h, appDir } = await setup((c) =>
      c.args[0] === 'symbolic-ref' ? { stdout: 'origin/trunk\n' } : c.args[0] === 'rev-parse' ? { stdout: 'feature/x\n' } : undefined);
    const r = await h.run('add', appDir, '--repo', 'bisicos/muazzin');
    expect(r.code).toBe(0);
    const git = h.runs.filter((c) => c.cmd === 'git').map((c) => c.args.join(' '));
    const fetch = git.indexOf('fetch origin');
    expect(fetch).toBeGreaterThan(-1);
    expect(git.indexOf('symbolic-ref --short refs/remotes/origin/HEAD')).toBeGreaterThan(fetch);
    expect(git.indexOf('checkout -b storehub/notify-job origin/trunk')).toBeGreaterThan(fetch);
    expect(git.at(-1)).toBe('checkout feature/x');
  });

  it('falls back to origin/main when origin/HEAD is not set', async () => {
    const { h, appDir } = await setup((c) => (c.args[0] === 'symbolic-ref' ? { code: 128, stderr: 'not a symbolic ref' } : undefined));
    expect((await h.run('add', appDir, '--repo', 'bisicos/muazzin')).code).toBe(0);
    const git = h.runs.filter((c) => c.cmd === 'git').map((c) => c.args.join(' '));
    expect(git).toContain('checkout -b storehub/notify-job origin/main');
  });

  it('uses an explicit --key over a stored key', async () => {
    const keyPath = join(await mkdtemp(join(tmpdir(), 'storehub-key-')), 'key.json');
    await writeFile(keyPath, '{"from":"file"}');
    const hubDir = await copyFixture('hub');
    await rm(join(hubDir, 'apps', 'muazzin'), { recursive: true });
    const appDir = await copyFixture('app');
    const keys: (string | undefined)[] = [];
    const fake = createFakePlay(LIVE);
    const h = await cliHarness({
      hubDir,
      deps: {
        secret: async () => '{"from":"keychain"}',
        playClient: async (packageName, keyJson) => {
          keys.push(keyJson);
          return createPlayClient({ serviceAccountJson: keyJson ?? '', packageName, fetch: fake.fetch, getAccessToken: async () => 't' });
        },
      },
    });
    expect((await h.run('add', appDir, '--repo', 'bisicos/muazzin', '--key', keyPath)).code).toBe(0);
    expect(keys).toEqual(['{"from":"file"}']);
  });

  it('prints the diff before the PR line', async () => {
    const { h, appDir } = await setup((c) => (c.cmd === 'gh' ? { stdout: 'https://github.com/bisicos/muazzin/pull/7\n' } : undefined));
    const r = await h.run('add', appDir, '--repo', 'bisicos/muazzin');
    expect(r.stdout.indexOf('+  storehub_notify:')).toBeGreaterThan(-1);
    expect(r.stdout.indexOf('+  storehub_notify:')).toBeLessThan(r.stdout.indexOf('https://github.com/bisicos/muazzin/pull/7'));
  });

  it('switches the app repo back to the branch it was on, even when the push fails', async () => {
    const { h, appDir } = await setup((c) =>
      c.args[0] === 'rev-parse' ? { stdout: 'main\n' } : c.args[0] === 'push' ? { code: 1, stderr: 'denied' } : undefined);
    const r = await h.run('add', appDir, '--repo', 'bisicos/muazzin');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('git push -u failed');
    const git = h.runs.filter((c) => c.cmd === 'git').map((c) => c.args.join(' '));
    expect(git.at(-1)).toBe('checkout main');
    expect(h.runs.some((c) => c.cmd === 'gh')).toBe(false);
  });

  it('skips the PR when the workflow already notifies storehub', async () => {
    const { h, appDir } = await setup();
    await h.run('add', appDir, '--repo', 'bisicos/muazzin');
    const second = await setup();
    // Re-run against the already-modified workflow in a fresh hub.
    await cp(join(appDir, WF), join(second.appDir, WF));
    const r = await second.h.run('add', second.appDir, '--repo', 'bisicos/muazzin');
    expect(r.code).toBe(0);
    expect(second.h.runs.filter((c) => c.cmd === 'gh')).toHaveLength(0);
    expect(r.stdout).toContain('already');
  });

  it('resumes when the app is already in the hub for the same package: no Play read, straight to the notify PR', async () => {
    const appDir = await copyFixture('app');
    const h = await cliHarness({ live: LIVE });
    const appYml = await readFile(join(h.hubDir, 'apps/muazzin/app.yml'), 'utf8');
    const r = await h.run('add', appDir, '--repo', 'bisicos/muazzin');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('already in the hub');
    expect(h.fake.calls).toHaveLength(0);
    expect(await readFile(join(h.hubDir, 'apps/muazzin/app.yml'), 'utf8')).toBe(appYml);
    expect(h.runs.some((c) => c.cmd === 'gh' && c.args[1] === 'create')).toBe(true);
  });

  it('refuses when the hub has the app id for another package', async () => {
    const appDir = await copyFixture('app');
    const h = await cliHarness({ live: LIVE });
    const path = join(h.hubDir, 'apps/muazzin/app.yml');
    await writeFile(path, (await readFile(path, 'utf8')).replace('com.muazzin.app', 'com.other.app'));
    const r = await h.run('add', appDir, '--repo', 'bisicos/muazzin');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('already in the hub for com.other.app');
    expect(h.runs).toHaveLength(0);
  });

  it('reuses an existing storehub/notify-job branch and its open PR', async () => {
    const { h, appDir } = await setup((c) =>
      c.args[0] === 'branch' ? { stdout: '  storehub/notify-job\n' }
        : c.cmd === 'gh' && c.args[1] === 'list' ? { stdout: 'https://github.com/bisicos/muazzin/pull/3\n' } : undefined);
    const r = await h.run('add', appDir, '--repo', 'bisicos/muazzin');
    expect(r.code).toBe(0);
    const git = h.runs.filter((c) => c.cmd === 'git').map((c) => c.args.join(' '));
    expect(git).toContain('checkout storehub/notify-job');
    expect(git).not.toContain('checkout -b storehub/notify-job');
    expect(h.runs.some((c) => c.cmd === 'gh' && c.args[1] === 'create')).toBe(false);
    expect(r.stdout).toContain('https://github.com/bisicos/muazzin/pull/3');
  });

  it('refuses when the workflow file has uncommitted changes', async () => {
    const { h, appDir } = await setup((c) => (c.args[0] === 'status' ? { stdout: ` M ${WF}\n` } : undefined));
    const r = await h.run('add', appDir, '--repo', 'bisicos/muazzin');
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe(`Commit or stash your changes to ${WF} first.`);
    expect(h.runs.some((c) => c.args[0] === 'checkout')).toBe(false);
  });

  it('--json prints one JSON document', async () => {
    const { h, appDir } = await setup();
    const r = await h.run('--json', 'add', appDir, '--repo', 'bisicos/muazzin');
    expect(r.code).toBe(0);
    const j = JSON.parse(r.stdout) as { app: string; packageName: string; notify: { workflow: string } };
    expect(j).toMatchObject({ app: 'muazzin', packageName: 'com.muazzin.app', notify: { workflow: WF } });
  });
});
