import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CliDeps } from '../../src/cli/deps.js';
import type { RunOptions, RunResult } from '../../src/cli/run.js';
import { readPlayListings } from '../../src/content/listing.js';
import { applyEdits, createEditPr, editHandler, prHandler } from '../../src/ui/edits.js';
import { copyFixture } from '../helpers/cli.js';

interface Call { cmd: string; args: string[]; opts?: RunOptions }
type Stub = (c: Call) => Partial<RunResult> | undefined;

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

const LISTING = 'apps/muazzin/listing/play/en-US/title.txt';
const joined = (c: Call) => `${c.cmd} ${c.args.join(' ')}`;

async function setup(stub: Stub = () => undefined) {
  const hubDir = await copyFixture('hub');
  const calls: Call[] = [];
  const defaults: Stub = (c) => {
    const j = joined(c);
    if (j === 'git rev-parse --abbrev-ref HEAD') return { stdout: 'main\n' };
    if (j === 'git rev-list --count HEAD..origin/main') return { stdout: '0\n' };
    if (j.startsWith('git status')) return { stdout: ` M ${LISTING}\n` };
    if (j.startsWith('gh pr create')) return { stdout: 'https://github.com/bisicos/store-hub/pull/7\n' };
    return undefined;
  };
  const d = {
    hubDir,
    now: () => '2026-12-01T00:00:00Z',
    run: async (cmd: string, args: string[], opts?: RunOptions): Promise<RunResult> => {
      const call: Call = { cmd, args, ...(opts ? { opts } : {}) };
      calls.push(call);
      return { code: 0, stdout: '', stderr: '', ...(stub(call) ?? defaults(call)) };
    },
  } as unknown as CliDeps;
  return { d, hubDir, calls };
}
const now = () => new Date('2026-12-03T04:05:06Z');

describe('applyEdits', () => {
  it('writes only the given fields', async () => {
    const hubDir = await copyFixture('hub');
    const before = (await readPlayListings(join(hubDir, 'apps/muazzin')))['en-US']!;
    const r = await applyEdits(hubDir, 'muazzin', 'en-US', { shortDescription: 'A calmer short line' });
    const after = (await readPlayListings(join(hubDir, 'apps/muazzin')))['en-US']!;
    expect(after.shortDescription).toBe('A calmer short line');
    expect(after.title).toBe(before.title);
    expect(after.fullDescription).toBe(before.fullDescription);
    expect(Array.isArray(r.issues)).toBe(true);
  });

  it('refuses a language the app does not have', async () => {
    const hubDir = await copyFixture('hub');
    await expect(applyEdits(hubDir, 'muazzin', 'fr-FR', { title: 'x' })).rejects.toThrow("fr-FR is not one of muazzin's languages.");
    await expect(readFile(join(hubDir, 'apps/muazzin/listing/play/fr-FR/title.txt'), 'utf8')).rejects.toThrow();
  });
});

describe('createEditPr', () => {
  it('refuses when the hub is not on main', async () => {
    const { d, calls } = await setup((c) => (joined(c) === 'git rev-parse --abbrev-ref HEAD' ? { stdout: 'feature\n' } : undefined));
    await expect(createEditPr(d, 'muazzin', now)).rejects.toThrow('Your hub is not on main.');
    expect(calls.some((c) => c.args[0] === 'checkout')).toBe(false);
  });

  it('refuses when behind origin, with no checkout', async () => {
    const { d, calls } = await setup((c) => (joined(c) === 'git rev-list --count HEAD..origin/main' ? { stdout: '2\n' } : undefined));
    await expect(createEditPr(d, 'muazzin', now)).rejects.toThrow('Your hub is behind origin; pull first.');
    expect(calls.some((c) => c.args[0] === 'checkout')).toBe(false);
  });

  it('adds only allowed paths, querying and filtering both', async () => {
    const { d, calls } = await setup((c) =>
      joined(c).startsWith('git status')
        ? { stdout: ` M apps/muazzin/state/ledger.yml\n M ${LISTING}\n?? "apps/muazzin/graphics/play/en-US/phone shot.png"\nR  apps/muazzin/listing/old.txt -> apps/other/x.txt\n M brand/brand.md\n M apps/muazzinx/listing/a.txt\n` }
        : undefined,
    );
    const r = await createEditPr(d, 'muazzin', now);
    const status = calls.find((c) => c.args[0] === 'status')!;
    expect(status.args.slice(0, 2)).toEqual(['status', '--porcelain']);
    expect(status.args).toContain('apps/muazzin/listing');
    expect(status.args).not.toContain('apps/muazzin/state');
    const add = calls.find((c) => c.args[0] === 'add')!;
    expect(calls.find((c) => c.args[0] === 'commit')!.args.slice(-(add.args.length - 3) - 2)).toEqual(['--only', '--', ...r.files]);
    expect(add.args).toEqual(['add', '-A', '--', LISTING, 'apps/muazzin/graphics/play/en-US/phone shot.png', 'apps/muazzin/listing/old.txt', 'brand/brand.md']);
    expect(r.files).toEqual(add.args.slice(3));
  });

  it('refuses when nothing changed', async () => {
    const { d, calls } = await setup((c) => (joined(c).startsWith('git status') ? { stdout: ' M apps/muazzin/state/ledger.yml\n' } : undefined));
    await expect(createEditPr(d, 'muazzin', now)).rejects.toThrow('No changes to propose.');
    expect(calls.some((c) => c.args[0] === 'checkout')).toBe(false);
  });

  it('refuses when gh is not signed in', async () => {
    const { d, calls } = await setup((c) => (joined(c) === 'gh auth status' ? { code: 1 } : undefined));
    await expect(createEditPr(d, 'muazzin', now)).rejects.toThrow('Sign in with gh auth login first.');
    expect(calls.some((c) => c.args[0] === 'checkout')).toBe(false);
  });

  it('opens the PR and ends on main', async () => {
    const { d, calls, hubDir } = await setup();
    const r = await createEditPr(d, 'muazzin', now);
    expect(r).toEqual({
      url: 'https://github.com/bisicos/store-hub/pull/7',
      branch: 'storehub/edit-muazzin-20261203-040506',
      files: [LISTING],
    });
    const seq = calls.map(joined);
    expect(seq).toEqual([
      'git rev-parse --abbrev-ref HEAD',
      'git fetch origin',
      'git rev-list --count HEAD..origin/main',
      'git diff --cached --name-only',
      expect.stringMatching(/^git status --porcelain /),
      'gh auth status',
      'git checkout -b storehub/edit-muazzin-20261203-040506',
      `git add -A -- ${LISTING}`,
      `git commit -m chore(muazzin): edit store listing --only -- ${LISTING}`,
      'git push -u origin storehub/edit-muazzin-20261203-040506',
      'gh pr create --base main --head storehub/edit-muazzin-20261203-040506 --title Edit Muazzin store listing --body-file -',
      'git checkout main',
    ]);
    expect(calls.every((c) => c.opts?.cwd === hubDir)).toBe(true);
    expect(typeof calls.find((c) => c.cmd === 'gh' && c.args[0] === 'pr')!.opts?.input).toBe('string');
  });

  it.each(['add', 'commit', 'push', 'pr'])('returns to main when %s fails and names the step', async (step) => {
    const { d, calls } = await setup((c) => (c.args[0] === step ? { code: 1, stderr: 'boom' } : undefined));
    await expect(createEditPr(d, 'muazzin', now)).rejects.toThrow(new RegExp(`${step === 'pr' ? 'pr create' : step}.*boom`));
    expect(joined(calls.at(-1)!)).toBe('git checkout main');
  });

  it('reports a failed return to main alongside the original failure', async () => {
    const { d } = await setup((c) => {
      if (c.args[0] === 'push') return { code: 1, stderr: 'rejected' };
      if (joined(c) === 'git checkout main') return { code: 1, stderr: 'dirty' };
      return undefined;
    });
    const err = await createEditPr(d, 'muazzin', now).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/push.*rejected/);
    expect((err as Error).message).toMatch(/checkout main.*dirty/);
  });
});

describe('createEditPr safeguards', () => {
  it('refuses when other paths are already staged, before branching', async () => {
    const { d, calls } = await setup((c) => (joined(c) === 'git diff --cached --name-only' ? { stdout: `${LISTING}\napps/muazzin/state/ledger.yml\n` } : undefined));
    await expect(createEditPr(d, 'muazzin', now)).rejects.toThrow('You have staged changes outside the store listing: apps/muazzin/state/ledger.yml. Unstage them first.');
    expect(calls.some((c) => c.args[0] === 'checkout')).toBe(false);
  });

  it('tells where the edits are when push fails after the commit', async () => {
    const { d } = await setup((c) => (c.args[0] === 'push' ? { code: 1, stderr: 'rejected' } : undefined));
    const err = (await createEditPr(d, 'muazzin', now).catch((e: Error) => e)) as Error;
    expect(err.message).toContain('Your edits are committed on branch storehub/edit-muazzin-20261203-040506');
    expect(err.message).toContain('git push -u origin storehub/edit-muazzin-20261203-040506');
  });

  it('does not stage dotdot or dash paths', async () => {
    const { d, calls } = await setup((c) => (joined(c).startsWith('git status') ? { stdout: ` M apps/muazzin/listing/../state/x\n M -brand\n M ${LISTING}\n` } : undefined));
    await createEditPr(d, 'muazzin', now);
    expect(calls.find((c) => c.args[0] === 'add')!.args).toEqual(['add', '-A', '--', LISTING]);
  });

  it('rejects a non-numeric rev-list', async () => {
    const { d } = await setup((c) => (joined(c) === 'git rev-list --count HEAD..origin/main' ? { stdout: 'fatal\n' } : undefined));
    await expect(createEditPr(d, 'muazzin', now)).rejects.toThrow('Could not compare with origin.');
  });

  it('asks to install gh when it is missing', async () => {
    const { d } = await setup((c) => {
      if (c.cmd === 'gh') throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
      return undefined;
    });
    await expect(createEditPr(d, 'muazzin', now)).rejects.toThrow('Install the GitHub CLI (gh) first.');
  });

  it('pipes the no-cache body, and the rendered diff when a cache exists', async () => {
    const a = await setup();
    await createEditPr(a.d, 'muazzin', now);
    expect(a.calls.find((c) => c.cmd === 'gh' && c.args[0] === 'pr')!.opts!.input).toContain('No cached live state');
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(join(cache, 'live'), { recursive: true });
    await writeFile(join(cache, 'live', 'muazzin.json'), JSON.stringify({
      fetchedAt: '2026-12-01T00:00:00Z',
      state: { details: { defaultLanguage: 'en-US' }, listings: { 'en-US': { title: 'Old', shortDescription: 's', fullDescription: 'f' } }, tracks: {} },
    }));
    const b = await setup();
    await createEditPr(b.d, 'muazzin', now);
    const body = b.calls.find((c) => c.cmd === 'gh' && c.args[0] === 'pr')!.opts!.input!;
    expect(body).toContain('## Play listing changes for muazzin');
    expect(body).toContain(LISTING);
  });
});

describe('handlers', () => {
  it('editHandler applies the edit and reports issues', async () => {
    const { d, hubDir } = await setup();
    const r = await editHandler(d)('muazzin', { lang: 'en-US', fields: { title: 'Muazzin' } });
    expect(r.ok).toBe(true);
    expect((await readPlayListings(join(hubDir, 'apps/muazzin')))['en-US']!.title).toBe('Muazzin');
  });

  it('prHandler returns the URL, and ok:false on a refusal', async () => {
    const ok = await setup();
    expect(await prHandler(ok.d, now)('muazzin')).toEqual({ ok: true, message: 'PR opened', url: 'https://github.com/bisicos/store-hub/pull/7' });
    const bad = await setup((c) => (joined(c) === 'git rev-list --count HEAD..origin/main' ? { stdout: '1\n' } : undefined));
    expect(await prHandler(bad.d, now)('muazzin')).toEqual({ ok: false, message: 'Your hub is behind origin; pull first.' });
  });
});
