import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { loadApp, loadHub, safeSegment } from '../../config/load.js';
import { AppConfig } from '../../config/schema.js';
import { writePlayListings } from '../../content/listing.js';
import { detectExpoApp } from '../../detect/expo.js';
import { readLiveState } from '../../play/state.js';
import type { CliDeps } from '../deps.js';
import { insertNotifyJob, regionDiff } from '../notify-job.js';
import { mustRun } from '../run.js';
import { CliRefusal, emit, type Ctx } from '../output.js';

const BRANCH = 'storehub/notify-job';
const exists = (p: string) => access(p).then(() => true, () => false);

async function repoFromRemote(d: CliDeps, appPath: string): Promise<string> {
  const r = await d.run('git', ['remote', 'get-url', 'origin'], { cwd: appPath });
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\s*$/.exec(r.stdout);
  if (r.code !== 0 || !m) throw new CliRefusal(`Could not tell the GitHub repo of ${appPath}; pass --repo owner/name`);
  return `${m[1]}/${m[2]}`;
}

async function workflows(appPath: string): Promise<string[]> {
  try {
    const files = await readdir(join(appPath, '.eas', 'workflows'));
    return files.filter((f) => /\.ya?ml$/.test(f)).sort().map((f) => `.eas/workflows/${f}`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

type Notify = { workflow: string; already: true } | { workflow: string; prUrl: string; diff?: string } | null;

const PR_TITLE = 'Notify storehub of new Android production builds';

/** The first workflow that can take the notify job (or already has it), on the current checkout. */
async function findTarget(appPath: string, template: string) {
  for (const workflow of await workflows(appPath)) {
    const before = await readFile(join(appPath, workflow), 'utf8');
    const result = insertNotifyJob(before, template);
    if (result.kind !== 'none') return { workflow, before, result };
  }
  return null;
}

/**
 * Adds the notify job on the `storehub/notify-job` branch of the app repo (reused when it exists, so a
 * failed run can be resumed) and opens a PR. Never touches the app's main.
 */
async function addNotifyJob(ctx: Ctx, appPath: string, repo: string, appId: string, hubRepo: string): Promise<Notify> {
  const { d } = ctx;
  const cwd = appPath;
  const template = (await readFile(join(d.templatesDir, 'app', 'eas-notify-job.yml'), 'utf8'))
    .replaceAll('{{HUB_REPO}}', hubRepo)
    .replaceAll('{{APP_ID}}', appId);
  const found = await findTarget(appPath, template);
  if (!found) return null;
  const { workflow } = found;
  if (found.result.kind === 'already') return { workflow, already: true };
  const dirty = await mustRun(d.run, 'git', ['status', '--porcelain', '--', workflow], { cwd });
  if (dirty.stdout.trim()) throw new CliRefusal(`Commit or stash your changes to ${workflow} first.`);

  const branchExists = (await mustRun(d.run, 'git', ['branch', '--list', BRANCH], { cwd })).stdout.trim() !== '';
  const original = (await d.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd })).stdout.trim();
  let diff: string | undefined;
  const show = (before: string, after: string) => {
    diff = regionDiff(workflow, before, after);
    if (!ctx.json) d.stdout(`${diff}\n`);
  };
  if (!branchExists) show(found.before, found.result.text);
  await mustRun(d.run, 'git', branchExists ? ['checkout', BRANCH] : ['checkout', '-b', BRANCH], { cwd });
  try {
    // On a reused branch the job may already be committed; insert only when it is not.
    const before = await readFile(join(appPath, workflow), 'utf8');
    const r = branchExists ? insertNotifyJob(before, template) : found.result;
    if (r.kind === 'none') throw new Error(`${workflow} on ${BRANCH} has no Android submit job`);
    if (r.kind === 'inserted') {
      if (branchExists) show(before, r.text);
      await writeFile(join(appPath, workflow), r.text);
      await mustRun(d.run, 'git', ['add', '--', workflow], { cwd });
      await mustRun(d.run, 'git', ['commit', '-m', 'ci: notify storehub of new Android production builds'], { cwd });
    }
    await mustRun(d.run, 'git', ['push', '-u', 'origin', BRANCH], { cwd });
    if (branchExists) {
      const open = await d.run('gh', ['pr', 'list', '--repo', repo, '--head', BRANCH, '--json', 'url', '--jq', '.[0].url // empty'], { cwd });
      if (open.code === 0 && open.stdout.trim()) return { workflow, prUrl: open.stdout.trim(), ...(diff ? { diff } : {}) };
    }
    const submitJob = found.result.submitJob;
    const pr = await mustRun(d.run, 'gh', [
      'pr', 'create', '--repo', repo, '--head', BRANCH,
      '--title', PR_TITLE,
      '--body', [
        `Adds the \`storehub_notify\` job after \`${submitJob}\`. It reads the build from EAS and sends a`,
        `\`storehub-build\` repository dispatch to ${hubRepo}, which attaches tester notes on the internal track.`,
        '',
        'Before merging, add the EAS environment variable `STOREHUB_DISPATCH_TOKEN` (secret, production):',
        'a fine-grained GitHub token allowed to send repository dispatches to the hub.',
      ].join('\n'),
    ], { cwd });
    return { workflow, prUrl: pr.stdout.trim(), ...(diff ? { diff } : {}) };
  } finally {
    if (original && original !== 'HEAD' && original !== BRANCH) await d.run('git', ['checkout', original], { cwd });
  }
}

/** The stored Play key when there is one, otherwise the --key file (read only; add never stores it). */
async function playKey(d: CliDeps, keyPath: string | undefined): Promise<string | undefined> {
  if (keyPath === undefined) return undefined;
  try {
    return await d.secret('play-key');
  } catch {
    return readFile(resolve(d.hubDir, keyPath), 'utf8');
  }
}

/** Writes apps/<id>/app.yml and the live listings from one read-only edit. */
async function writeHubEntry(d: CliDeps, appDir: string, base: { id: string; name: string; repo: string; easOwner: string; packageName: string }, keyPath?: string) {
  const live = await readLiveState(await d.playClient(base.packageName, await playKey(d, keyPath)), []);
  const defaultLanguage = live.details.defaultLanguage;
  const languages = [...new Set([...Object.keys(live.listings), defaultLanguage])].sort();
  const app = AppConfig.parse({
    id: base.id, name: base.name, repo: base.repo, easOwner: base.easOwner,
    stores: { play: { packageName: base.packageName, defaultLanguage, languages } },
  });
  await mkdir(appDir, { recursive: true });
  await writePlayListings(appDir, live.listings);
  await writeFile(join(appDir, 'app.yml'), stringify(app));
  return languages;
}

export async function add(ctx: Ctx, appRepoPath: string, o: { repo?: string; key?: string }): Promise<number> {
  const { d } = ctx;
  const appPath = resolve(d.hubDir, appRepoPath);
  const expo = await detectExpoApp(appPath);
  if (!expo.androidPackage) throw new CliRefusal('app.json has no expo.android.package; phase 1 adds Play apps only');
  if (!expo.owner) throw new CliRefusal('app.json has no expo.owner (the EAS account)');
  const id = safeSegment('app id', expo.slug);
  const appDir = join(d.hubDir, 'apps', id);
  const { config: hub } = await loadHub(d.hubDir);
  const repo = o.repo ?? (await repoFromRemote(d, appPath));

  // Resumable: an entry for the same package is kept as it is and the run goes on to the notify step.
  let languages: string[];
  let resumed = false;
  if (await exists(join(appDir, 'app.yml'))) {
    const existing = await loadApp(d.hubDir, id);
    if (existing.stores.play.packageName !== expo.androidPackage) {
      throw new CliRefusal(`apps/${id} is already in the hub for ${existing.stores.play.packageName}, not ${expo.androidPackage}`);
    }
    languages = existing.stores.play.languages;
    resumed = true;
  } else {
    languages = await writeHubEntry(d, appDir, { id, name: expo.name, repo, easOwner: expo.owner, packageName: expo.androidPackage }, o.key);
  }

  const notify = await addNotifyJob(ctx, appPath, repo, id, hub.hubRepo);
  emit(ctx, { app: id, packageName: expo.androidPackage, languages, resumed, appYml: `apps/${id}/app.yml`, notify }, [
    resumed
      ? `apps/${id} is already in the hub (${expo.androidPackage}); kept it as it is.`
      : `Added ${id} (${expo.androidPackage}): apps/${id}/app.yml and the live listings for ${languages.join(', ')}.`,
    notify === null
      ? 'No EAS workflow job submits Android production builds; add templates/app/eas-notify-job.yml to it by hand.'
      : 'already' in notify
        ? `${notify.workflow} already notifies storehub.`
        : `Opened ${notify.prUrl} on ${repo} adding the notify job to ${notify.workflow}.`,
    `Next: storehub connect play --app ${id} --key <service-account.json> --set-github-secret, set the EAS variable STOREHUB_DISPATCH_TOKEN on the app, and commit apps/${id} to the hub in a PR.`,
  ]);
  return 0;
}
