import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { RunResult } from '../../src/cli/run.js';
import { cliHarness, type RunCall } from '../helpers/cli.js';
import { makePng } from '../helpers/png.js';

const TEMPLATES = join(import.meta.dirname, '../../templates/hub/brand');
const SCENES = 'scenes:\n  - { id: home, flow: open-home, note: Home }\n  - { id: qibla, flow: open-qibla, note: Qibla }\n  - { id: times, flow: open-times, note: Times }\n';
const CAPTIONS = 'captions:\n  - { id: home, headline: Never miss a prayer }\n  - { id: qibla, headline: Find the qibla }\n  - { id: times, headline: Accurate times }\n';

interface Call extends RunCall { env?: Record<string, string>; inherit?: boolean }
type Handler = (c: Call, cache: string) => Promise<Partial<RunResult> | undefined>;

const savedCache = process.env.STOREHUB_CACHE_DIR;
afterEach(() => {
  if (savedCache === undefined) delete process.env.STOREHUB_CACHE_DIR;
  else process.env.STOREHUB_CACHE_DIR = savedCache;
});

async function setup(o: { captions?: string | null; handler?: Handler } = {}) {
  const cache = await mkdtemp(join(tmpdir(), 'cache-'));
  process.env.STOREHUB_CACHE_DIR = cache;
  const calls: Call[] = [];
  const h = await cliHarness({
    deps: {
      run: async (cmd, args, opts) => {
        const call: Call = { cmd, args, ...(opts?.cwd ? { cwd: opts.cwd } : {}), ...(opts?.env ? { env: opts.env } : {}), ...(opts?.inherit ? { inherit: true } : {}) };
        calls.push(call);
        return { code: 0, stdout: '', stderr: '', ...(await o.handler?.(call, cache)) };
      },
    },
    responses: [{ captions: [
      { id: 'home', headline: 'Never miss a prayer' },
      { id: 'qibla', headline: 'Find the qibla' },
      { id: 'times', headline: 'Accurate times' },
    ] }],
  });
  await cp(join(TEMPLATES, 'tokens.yml'), join(h.hubDir, 'brand/tokens.yml'));
  await cp(join(TEMPLATES, 'templates'), join(h.hubDir, 'brand/templates'), { recursive: true });
  await mkdir(join(h.hubDir, 'brand/fonts'), { recursive: true });
  for (const f of ['Inter-Bold.ttf', 'Inter-Regular.ttf']) await writeFile(join(h.hubDir, 'brand/fonts', f), 'font');
  const appDir = join(h.hubDir, 'apps/muazzin');
  await mkdir(join(appDir, 'screenshots/captions'), { recursive: true });
  await writeFile(join(appDir, 'screenshots/scenes.yml'), SCENES);
  if (o.captions !== null) await writeFile(join(appDir, 'screenshots/captions/en-US.yml'), o.captions ?? CAPTIONS);
  const repo = await mkdtemp(join(tmpdir(), 'apprepo-'));
  const apk = join(repo, 'app-release.apk');
  await writeFile(apk, 'apk');
  return { h, appDir, repo, apk, cache, calls, workDir: join(cache, 'muazzin', 'goldie') };
}

/** A Goldie that renders three tiles for en-US when asked for `all`. */
const fakeGoldie: Handler = async (c) => {
  if (c.args.includes('all')) {
    const dir = join(c.cwd!, 'out/screenshots/pixel-10-pro/en-US');
    await mkdir(dir, { recursive: true });
    for (const [i, id] of ['home', 'qibla', 'times'].entries()) {
      await writeFile(join(dir, `0${i + 1}-${id}.png`), await makePng(1080 + i, 1920));
    }
  }
  return undefined;
};

describe('storehub screenshots', () => {
  it('refuses a capture without --apk', async () => {
    const { h, repo } = await setup();
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('--apk is required: build a release APK (see the hub README).');
  });

  it('refuses an --apk that does not exist', async () => {
    const { h, repo } = await setup();
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', '/nope/app.apk');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('/nope/app.apk does not exist.');
  });

  it('refuses a debug APK', async () => {
    const { h, repo, apk, calls } = await setup({
      handler: async (c) => (c.cmd === 'aapt' ? { stdout: "package: name='x'\napplication-debuggable\n" } : undefined),
    });
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('This APK is a debug build; Goldie needs a release build.');
    expect(calls.some((c) => c.cmd === 'npx')).toBe(false);
  });

  it('warns and goes on when aapt is missing', async () => {
    const { h, repo, apk } = await setup({
      handler: async (c, cache) => {
        if (c.cmd === 'aapt') throw Object.assign(new Error('spawn aapt ENOENT'), { code: 'ENOENT' });
        return fakeGoldie(c, cache);
      },
    });
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('aapt');
  });

  it('refuses (exit 1) before running Goldie when a font file named in tokens.yml is missing', async () => {
    const { h, repo, apk, calls } = await setup({ handler: fakeGoldie });
    await rm(join(h.hubDir, 'brand/fonts/Inter-Bold.ttf'));
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Font file not found: fonts/Inter-Bold.ttf. Add it to brand/fonts/.');
    expect(calls.some((c) => c.cmd === 'npx')).toBe(false);
  });

  it('refuses on caption errors before running Goldie, listing every issue', async () => {
    const { h, repo, apk, calls } = await setup({ captions: 'captions:\n  - { id: home, headline: Hi }\n' });
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk);
    expect(r.code).toBe(1);
    expect(r.stdout + r.stderr).toContain('qibla');
    expect(r.stdout + r.stderr).toContain('times');
    expect(calls.some((c) => c.cmd === 'npx')).toBe(false);
  });

  it('runs Goldie and writes phoneScreenshots/01..03.png, touching no git', async () => {
    const stale = async (workDir: string) => {
      await mkdir(workDir, { recursive: true });
      await writeFile(join(workDir, 'goldie.design.json'), '{"stale":true}');
    };
    const { h, appDir, repo, apk, calls, workDir } = await setup({ handler: fakeGoldie });
    await stale(workDir);
    await writeFile(join(appDir, 'goldie.design.json'), JSON.stringify({ frame: '17-pro-silver' }));
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    const dir = join(appDir, 'graphics/play/en-US/phoneScreenshots');
    expect(await readdir(dir)).toEqual(['01.png', '02.png', '03.png']);
    expect(calls.filter((c) => c.cmd === 'git')).toEqual([]);

    const goldie = calls.filter((c) => c.cmd === 'npx');
    expect(goldie.map((c) => c.args)).toEqual([
      ['--yes', 'goldie@0.5', 'doctor'],
      ['--yes', 'goldie@0.5', 'all'],
    ]);
    for (const c of goldie) {
      expect(c.cwd).toBe(workDir);
      expect(c.env?.GOLDIE_CONFIG).toBe(join(workDir, 'goldie.config.ts'));
    }
    const config = await readFile(join(workDir, 'goldie.config.ts'), 'utf8');
    expect(config).toContain('Never miss a prayer');
    expect(config).toContain(repo);
    // The repo design is passed to the config, never copied; a stale work-dir copy is removed.
    await expect(stat(join(workDir, 'goldie.design.json'))).rejects.toThrow();
    expect(r.stdout).toContain('Review the images, then commit them or use the dashboard\'s Create PR.');
  });

  it('reports a missing feature graphic and icon as warnings that point at storehub graphics', async () => {
    const { h, repo, apk } = await setup({ handler: fakeGoldie });
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('storehub graphics');
  });

  it('exits 1 with the last 20 stderr lines when Goldie fails', async () => {
    const stderr = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const { h, repo, apk } = await setup({
      handler: async (c) => (c.args.includes('all') ? { code: 3, stderr } : undefined),
    });
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('line 30');
    expect(r.stderr).toContain('line 11');
    expect(r.stderr).not.toContain('line 10\n');
  });

  it('refuses when Goldie produced no screenshots', async () => {
    const { h, repo, apk } = await setup();
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Goldie produced no screenshots for en-US.');
  });

  it('--draft-captions writes the caption files and never runs Goldie', async () => {
    const { h, appDir, calls } = await setup({ captions: null });
    const r = await h.run('screenshots', 'muazzin', '--draft-captions');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    const file = parse(await readFile(join(appDir, 'screenshots/captions/en-US.yml'), 'utf8')) as { captions: { id: string }[] };
    expect(file.captions.map((c) => c.id)).toEqual(['home', 'qibla', 'times']);
    expect(h.model.calls).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it('--studio runs the studio inheriting stdio, then applies the saved design and reports locked captions', async () => {
    const locked = 'captions:\n  - { id: home, headline: Never miss a prayer, locked: true }\n  - { id: qibla, headline: Find the qibla }\n  - { id: times, headline: Accurate times }\n';
    const { h, appDir, repo, apk, calls, workDir } = await setup({
      captions: locked,
      handler: async (c) => {
        if (c.args.includes('studio')) {
          await writeFile(join(c.cwd!, 'goldie.design.json'), JSON.stringify({
            copy: { home: { headline: { 'en-US': 'Changed' } }, qibla: { headline: { 'en-US': 'Face Mecca' } } },
            order: ['times', 'home', 'qibla'],
          }));
        }
        return undefined;
      },
    });
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk, '--studio');
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    const studio = calls.filter((c) => c.args.includes('studio'));
    expect(studio).toHaveLength(1);
    expect(studio[0]).toMatchObject({ cwd: workDir, inherit: true });
    expect(calls.filter((c) => c.args.includes('all'))).toHaveLength(0);

    const caps = await readFile(join(appDir, 'screenshots/captions/en-US.yml'), 'utf8');
    expect(caps).toContain('Face Mecca');
    expect(caps).toContain('Never miss a prayer');
    expect(caps).not.toContain('Changed');
    expect(r.stdout).toContain('home');
    expect(r.stdout.toLowerCase()).toContain('locked');
    const scenes = parse(await readFile(join(appDir, 'screenshots/scenes.yml'), 'utf8')) as { scenes: { id: string }[] };
    expect(scenes.scenes.map((s) => s.id)).toEqual(['times', 'home', 'qibla']);
    expect(calls.filter((c) => c.cmd === 'git')).toEqual([]);
  });

  it('--studio deletes a stale design file first and applies nothing when none is saved', async () => {
    const { h, repo, apk, workDir } = await setup();
    await mkdir(workDir, { recursive: true });
    await writeFile(join(workDir, 'goldie.design.json'), JSON.stringify({ copy: { home: { headline: { 'en-US': 'Stale' } } } }));
    const r = await h.run('screenshots', 'muazzin', '--app-repo', repo, '--apk', apk, '--studio');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('No design');
  });
});
