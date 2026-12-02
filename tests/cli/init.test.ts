import { access, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { loadHub } from '../../src/config/load.js';
import { readBrand } from '../../src/content/brand.js';
import { cliHarness } from '../helpers/cli.js';

const WORKFLOWS = ['internal-lane', 'release', 'pr-check', 'publish', 'rollout'];
const answers = ['Muazzin', 'Calm and plain. Short sentences.', 'guaranteed, best app ever'];

describe('storehub init', () => {
  it('creates the hub from the template, writes the brand and runs git init without gh or the network', async () => {
    const h = await cliHarness({ answers });
    const dir = join(await mkdtemp(join(tmpdir(), 'storehub-init-')), 'store-hub');
    const r = await h.run('init', dir);
    expect(r.code).toBe(0);
    for (const f of ['storehub.yml', 'README.md', '.gitignore', 'brand/brand.md', ...WORKFLOWS.map((w) => `.github/workflows/${w}.yml`)]) {
      await access(join(dir, f));
    }
    await expect(access(join(dir, 'gitignore'))).rejects.toThrow();
    const brandMd = await readFile(join(dir, 'brand/brand.md'), 'utf8');
    expect(brandMd).toMatch(/^# Brand\n/);
    expect(brandMd).toContain('## Voice\n\nCalm and plain. Short sentences.');
    expect((await readBrand(dir)).neverSay).toEqual(['guaranteed', 'best app ever']);
    expect((await loadHub(dir)).config.hubRepo).toMatch(/\//);
    expect(h.runs.map((c) => c.cmd)).toEqual(['git']);
    expect(h.runs[0]).toMatchObject({ args: ['init', '-b', 'main'], cwd: dir });
    expect(h.fake.calls).toHaveLength(0);
    expect(h.github.calls).toHaveLength(0);
  });

  it('with --repo sets hubRepo and creates the private repo with gh', async () => {
    const h = await cliHarness({ answers });
    const dir = join(await mkdtemp(join(tmpdir(), 'storehub-init-')), 'hub');
    expect((await h.run('init', dir, '--repo', 'bisicos/store-hub')).code).toBe(0);
    expect((await loadHub(dir)).config.hubRepo).toBe('bisicos/store-hub');
    const gh = h.runs.find((c) => c.cmd === 'gh')!;
    expect(gh.args.slice(0, 4)).toEqual(['repo', 'create', 'bisicos/store-hub', '--private']);
    expect(gh.args).not.toContain('--push');
    expect(gh.args).not.toContain('--public');
  });

  it('every workflow parses and pins storehub-cli', async () => {
    const h = await cliHarness({ answers });
    const dir = join(await mkdtemp(join(tmpdir(), 'storehub-init-')), 'hub');
    await h.run('init', dir);
    for (const w of WORKFLOWS) {
      const text = await readFile(join(dir, '.github/workflows', `${w}.yml`), 'utf8');
      const doc = parse(text) as { jobs: Record<string, { 'runs-on': string }> };
      expect(Object.values(doc.jobs).every((j) => j['runs-on'] === 'ubuntu-latest')).toBe(true);
      expect(text).toContain('npx storehub-cli@0.1.0');
      // Workflows that commit state check out main itself, not the triggering ref.
      if (/contents: write/.test(text)) expect(text).toContain('ref: main');
    }
    expect(await readFile(join(dir, '.gitignore'), 'utf8')).toMatch(/^\*\.json$/m);
    const rollout = parse(await readFile(join(dir, '.github/workflows/rollout.yml'), 'utf8')) as {
      on: { workflow_dispatch: { inputs: { action: { options: string[] } } } }; concurrency: { group: string };
    };
    expect(rollout.on.workflow_dispatch.inputs.action.options).toEqual(['next', 'halt', 'resume']);
    expect(rollout.concurrency.group).toBe('storehub-state');
    const concurrency = async (w: string) =>
      (parse(await readFile(join(dir, '.github/workflows', `${w}.yml`), 'utf8')) as { concurrency: { group: string; 'cancel-in-progress': boolean } }).concurrency;
    // The merged PR comes from the commit that triggered the run, not whatever HEAD is.
    expect(await readFile(join(dir, '.github/workflows/publish.yml'), 'utf8')).toContain('git log -1 --pretty=%B "$GITHUB_SHA"');
    expect(await concurrency('publish')).toEqual({ group: 'storehub-state', 'cancel-in-progress': false });
    // The internal lane has its own group, so a build event never waits behind (or cancels) a publish.
    expect(await concurrency('internal-lane')).toEqual({ group: 'storehub-internal', 'cancel-in-progress': false });
  });

  it('refuses a directory that already has a hub', async () => {
    const h = await cliHarness({ answers });
    const dir = await mkdtemp(join(tmpdir(), 'storehub-init-'));
    await writeFile(join(dir, 'storehub.yml'), 'hubRepo: a/b\n');
    const r = await h.run('init', dir);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('already');
    expect(h.runs).toHaveLength(0);
  });
});
