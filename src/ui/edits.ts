import { join } from 'node:path';
import { enabledImageTypes } from '../brand/kit.js';
import type { CliDeps } from '../cli/deps.js';
import type { RunResult } from '../cli/run.js';
import { CliRefusal } from '../cli/output.js';
import { checkPlayContent } from '../check/check.js';
import { loadApp, loadHub } from '../config/load.js';
import { readBrand } from '../content/brand.js';
import { hasPlayGraphics, readRepoImages, selectImages } from '../content/images.js';
import { readPlayListings, writePlayListings } from '../content/listing.js';
import { diffPlay, renderDiffMarkdown } from '../diff/diff.js';
import type { Issue, Lang, PlayListing } from '../types.js';
import { readCache } from './data.js';
import type { EditHandler, PrHandler } from './server.js';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Writes only the given text fields of one language. The language must be one of the app's Play languages. */
export async function applyEdits(hubDir: string, appId: string, lang: Lang, fields: Partial<PlayListing>): Promise<{ issues: Issue[] }> {
  const app = await loadApp(hubDir, appId);
  const play = app.stores.play;
  if (!play.languages.includes(lang)) throw new Error(`${lang} is not one of ${app.id}'s languages.`);
  const appDir = join(hubDir, 'apps', app.id);
  const listings = await readPlayListings(appDir);
  const current = listings[lang] ?? { title: '', shortDescription: '', fullDescription: '' };
  const next: PlayListing = { ...current };
  for (const k of ['title', 'shortDescription', 'fullDescription'] as const) {
    const v = fields[k];
    if (typeof v === 'string') next[k] = v;
  }
  await writePlayListings(appDir, { [lang]: next });
  const after = await readPlayListings(appDir);
  return { issues: checkPlayContent({ listings: after, requiredLanguages: play.languages, brand: await readBrand(hubDir, appDir) }) };
}

/** What a Create PR may ever stage, relative to the hub root. Never state/ or releases/. */
function allowedPaths(appId: string): string[] {
  const a = `apps/${appId}`;
  return [
    `${a}/listing`, `${a}/graphics`, `${a}/screenshots`,
    `${a}/brand.override.md`, `${a}/tokens.override.yml`, `${a}/goldie.override.yml`, `${a}/goldie.design.json`,
    'brand',
  ];
}

const isAllowed = (path: string, allowed: string[]) =>
  !path.startsWith('-') && !path.split('/').includes('..') && allowed.some((a) => path === a || path.startsWith(`${a}/`));

/** Undoes git's C-style quoting of a porcelain path (quotes, escapes, octal bytes). */
function unquote(s: string): string {
  if (!(s.length >= 2 && s.startsWith('"') && s.endsWith('"'))) return s;
  const bytes: number[] = [];
  const body = s.slice(1, -1);
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = body[++i]!;
    const oct = /^[0-7]{3}/.exec(body.slice(i, i + 3));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 2;
    } else bytes.push(simple[next] ?? next.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Paths named by `git status --porcelain` lines (both sides of a rename), only those inside the allowed set. */
function porcelainPaths(out: string, allowed: string[]): string[] {
  const found: string[] = [];
  for (const line of out.split('\n')) {
    if (line.length < 4) continue;
    const rest = line.slice(3);
    const arrow = /^(".*"|.*?) -> (".*"|.*)$/.exec(rest);
    const parts = arrow && /^[RC]/.test(line.slice(0, 2).trim()) ? [arrow[1]!, arrow[2]!] : [rest];
    for (const p of parts.map(unquote)) if (isAllowed(p, allowed) && !found.includes(p)) found.push(p);
  }
  return found;
}

const stamp = (t: Date) => t.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

async function prBody(d: CliDeps, appId: string, branch: string, files: string[]): Promise<string> {
  const app = await loadApp(d.hubDir, appId);
  const play = app.stores.play;
  const appDir = join(d.hubDir, 'apps', app.id);
  const { config } = await loadHub(d.hubDir);
  const listings = await readPlayListings(appDir);
  const issues = checkPlayContent({ listings, requiredLanguages: play.languages, brand: await readBrand(d.hubDir, appDir) });
  const cached = await readCache(app.id);
  const fileList = ['', 'Files:', ...files.map((f) => `- \`${f}\``), ''].join('\n');
  if (!cached) {
    return `## Edit ${app.name} store listing\n\nNo cached live state, so no before/after is shown. Run the dashboard's refresh to compare.\n${fileList}`;
  }
  const images = (await hasPlayGraphics(appDir)) ? selectImages(await readRepoImages(appDir), play.languages, enabledImageTypes(app)) : {};
  const diff = diffPlay(cached.state, { listings, images });
  const md = renderDiffMarkdown(app.id, diff, { issues, imageBaseUrl: `https://github.com/${config.hubRepo}/blob/${branch}` });
  return `${md}${fileList}\nLive state as of ${cached.fetchedAt}.\n`;
}

/**
 * Commits the allowed edited files of one app on a new branch, pushes it, opens a PR and returns to main.
 * Refuses (CliRefusal) before touching anything when the hub is off main, behind, unchanged or gh is signed out.
 */
export async function createEditPr(d: CliDeps, appId: string, now: () => Date): Promise<{ url: string; branch: string; files: string[] }> {
  const cwd = d.hubDir;
  const app = await loadApp(d.hubDir, appId);
  const git = (args: string[]) => d.run('git', args, { cwd });

  const head = await git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (head.code !== 0 || head.stdout.trim() !== 'main') throw new CliRefusal('Your hub is not on main.');
  const fetched = await git(['fetch', 'origin']);
  if (fetched.code !== 0) throw new Error(`git fetch failed: ${fetched.stderr.trim().split('\n').at(-1) ?? ''}`);
  const behind = await git(['rev-list', '--count', 'HEAD..origin/main']);
  if (behind.code !== 0) throw new Error(`git rev-list failed: ${behind.stderr.trim().split('\n').at(-1) ?? ''}`);
  if (!/^\d+$/.test(behind.stdout.trim())) throw new Error('Could not compare with origin.');
  if (Number(behind.stdout.trim()) > 0) throw new CliRefusal('Your hub is behind origin; pull first.');

  const allowed = allowedPaths(app.id);
  const staged = await git(['diff', '--cached', '--name-only']);
  if (staged.code !== 0) throw new Error(`git diff failed: ${staged.stderr.trim().split('\n').at(-1) ?? ''}`);
  const outside = staged.stdout.split('\n').filter(Boolean).map(unquote).filter((p) => !isAllowed(p, allowed));
  if (outside.length > 0) throw new CliRefusal(`You have staged changes outside the store listing: ${outside.join(', ')}. Unstage them first.`);

  const status = await git(['status', '--porcelain', '--untracked-files=all', '--', ...allowed]);
  if (status.code !== 0) throw new Error(`git status failed: ${status.stderr.trim().split('\n').at(-1) ?? ''}`);
  const files = porcelainPaths(status.stdout, allowed);
  if (files.length === 0) throw new CliRefusal('No changes to propose.');

  let auth: RunResult;
  try {
    auth = await d.run('gh', ['auth', 'status'], { cwd });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new CliRefusal('Install the GitHub CLI (gh) first.');
    throw e;
  }
  if (auth.code !== 0) throw new CliRefusal('Sign in with gh auth login first.');

  const branch = `storehub/edit-${app.id}-${stamp(now())}`;
  const body = await prBody(d, app.id, branch, files);

  const checkout = await git(['checkout', '-b', branch]);
  if (checkout.code !== 0) throw new Error(`git checkout -b failed: ${checkout.stderr.trim().split('\n').at(-1) ?? ''}`);

  const step = async (name: string, cmd: string, args: string[], input?: string, committed = false) => {
    const r = await d.run(cmd, args, { cwd, ...(input !== undefined ? { input } : {}) });
    if (r.code !== 0) {
      let message = `Create PR failed at ${name}: ${r.stderr.trim().split('\n').at(-1) ?? ''}`.trimEnd();
      if (committed) {
        message += `. Your edits are committed on branch ${branch}; run "git push -u origin ${branch}" then open a PR, or "git checkout ${branch}" to keep editing.`;
      }
      const back = await git(['checkout', 'main']);
      if (back.code !== 0) message += `. Also, git checkout main failed: ${back.stderr.trim().split('\n').at(-1) ?? ''}`;
      throw new Error(message);
    }
    return r;
  };

  await step('git add', 'git', ['add', '-A', '--', ...files]);
  await step('git commit', 'git', ['commit', '-m', `chore(${app.id}): edit store listing`, '--only', '--', ...files]);
  await step('git push', 'git', ['push', '-u', 'origin', branch], undefined, true);
  const pr = await step('gh pr create', 'gh', ['pr', 'create', '--base', 'main', '--head', branch, '--title', `Edit ${app.name} store listing`, '--body-file', '-'], body, true);
  const url = pr.stdout.trim().split('\n').filter(Boolean).at(-1) ?? '';
  const back = await git(['checkout', 'main']);
  if (back.code !== 0) {
    throw new Error(`PR opened (${url}) but git checkout main failed: ${back.stderr.trim().split('\n').at(-1) ?? ''}`);
  }
  return { url, branch, files };
}

/** Server handler for a text edit. */
export const editHandler = (d: CliDeps): EditHandler => async (appId, { lang, fields }) => {
  try {
    const { issues } = await applyEdits(d.hubDir, appId, lang, fields);
    const errors = issues.filter((i) => i.level === 'error').length;
    const warnings = issues.length - errors;
    return { ok: true, message: errors || warnings ? `Saved. ${errors} error(s), ${warnings} warning(s) in the checks.` : 'Saved.' };
  } catch (e) {
    return { ok: false, message: messageOf(e) };
  }
};

/** Server handler for Create PR. */
export const prHandler = (d: CliDeps, now: () => Date = () => new Date()): PrHandler => async (appId) => {
  try {
    const r = await createEditPr(d, appId, now);
    return { ok: true, message: 'PR opened', url: r.url };
  } catch (e) {
    return { ok: false, message: messageOf(e) };
  }
};
