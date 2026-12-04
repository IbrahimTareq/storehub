import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { loadApp, loadHub, safeSegment } from '../../config/load.js';
import { recordAppRepo } from '../../config/paths.js';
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

/** The first workflow that can take the notify job (or already has it), in the working tree. */
async function findTarget(appPath: string, template: string) {
  for (const workflow of await workflows(appPath)) {
    const before = await readFile(join(appPath, workflow), 'utf8');
    const result = insertNotifyJob(before, template);
    if (result.kind !== 'none') return { workflow, before, result };
  }
  return null;
}

/** The remote default branch (`origin/HEAD`), falling back to `origin/main`. */
async function remoteDefault(d: CliDeps, cwd: string): Promise<string> {
  const r = await d.run('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd });
  const ref = r.stdout.trim();
  return r.code === 0 && ref ? ref : 'origin/main';
}

/**
 * Adds the notify job on the `storehub/notify-job` branch of the app repo and opens a PR. A new branch starts
 * from the remote default branch, not the current checkout; an existing one is reused, so a failed run can be
 * resumed. Never touches the app's main, and switches back to the branch the repo was on.
 */
async function addNotifyJob(ctx: Ctx, appPath: string, repo: string, appId: string, hubRepo: string): Promise<Notify> {
  const { d } = ctx;
  const cwd = appPath;
  const template = (await readFile(join(d.templatesDir, 'app', 'eas-notify-job.yml'), 'utf8'))
    .replaceAll('{{HUB_REPO}}', hubRepo)
    .replaceAll('{{APP_ID}}', appId);
  if ((await workflows(appPath)).length === 0) return null;
  const dirty = (await mustRun(d.run, 'git', ['status', '--porcelain', '--', '.eas/workflows'], { cwd })).stdout
    .split('\n').map((l) => l.slice(3).trim()).filter(Boolean);
  if (dirty.length > 0) throw new CliRefusal(`Commit or stash your changes to ${dirty.join(', ')} first.`);

  const branchExists = (await mustRun(d.run, 'git', ['branch', '--list', BRANCH], { cwd })).stdout.trim() !== '';
  const original = (await d.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd })).stdout.trim();
  if (branchExists) {
    await mustRun(d.run, 'git', ['checkout', BRANCH], { cwd });
  } else {
    await mustRun(d.run, 'git', ['fetch', 'origin'], { cwd });
    await mustRun(d.run, 'git', ['checkout', '-b', BRANCH, await remoteDefault(d, cwd)], { cwd });
  }
  // A new branch with nothing committed on it is removed again on the way out.
  let keepBranch = branchExists;
  try {
    const found = await findTarget(appPath, template);
    if (!found) return null;
    const { workflow, before, result } = found;
    // On the default branch the job is already there: nothing to do. On a reused branch it may be committed already.
    if (result.kind === 'already' && !branchExists) return { workflow, already: true };
    keepBranch = true;
    let diff: string | undefined;
    if (result.kind === 'inserted') {
      diff = regionDiff(workflow, before, result.text);
      if (!ctx.json) d.stdout(`${diff}\n`);
      await writeFile(join(appPath, workflow), result.text);
      await mustRun(d.run, 'git', ['add', '--', workflow], { cwd });
      await mustRun(d.run, 'git', ['commit', '-m', 'ci: notify storehub of new Android production builds'], { cwd });
    }
    await mustRun(d.run, 'git', ['push', '-u', 'origin', BRANCH], { cwd });
    if (branchExists) {
      const open = await d.run('gh', ['pr', 'list', '--repo', repo, '--head', BRANCH, '--json', 'url', '--jq', '.[0].url // empty'], { cwd });
      if (open.code === 0 && open.stdout.trim()) return { workflow, prUrl: open.stdout.trim(), ...(diff ? { diff } : {}) };
    }
    const submitJob = result.kind === 'inserted' ? result.submitJob : 'the Android submit job';
    const pr = await mustRun(d.run, 'gh', [
      'pr', 'create', '--repo', repo, '--head', BRANCH,
      '--title', PR_TITLE,
      '--body', [
        `Adds the \`storehub_notify\` job after \`${submitJob}\`. It sends the build's version, build number and commit as a`,
        `\`storehub-build\` repository dispatch to ${hubRepo}, which attaches tester notes on the internal track.`,
        '',
        'Before merging, add the EAS environment variable `STOREHUB_DISPATCH_TOKEN` (secret, production):',
        'a fine-grained GitHub token allowed to send repository dispatches to the hub.',
      ].join('\n'),
    ], { cwd });
    return { workflow, prUrl: pr.stdout.trim(), ...(diff ? { diff } : {}) };
  } finally {
    if (original && original !== 'HEAD' && original !== BRANCH) {
      const back = await d.run('git', ['checkout', original], { cwd });
      if (back.code === 0 && !keepBranch) await d.run('git', ['branch', '-D', BRANCH], { cwd });
    }
  }
}

/** The --key file when given (read only; add never stores it), otherwise undefined: the stored key is used. */
async function playKey(d: CliDeps, keyPath: string | undefined): Promise<string | undefined> {
  return keyPath === undefined ? undefined : readFile(resolve(d.hubDir, keyPath), 'utf8');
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

/** Creates the visuals stubs that are missing; an existing file (possibly edited) is never overwritten. */
async function writeVisualsStubs(appDir: string, app: { name: string; defaultLanguage: string }): Promise<void> {
  const stubs: [string, unknown][] = [
    ['screenshots/scenes.yml', { scenes: [] }],
    [`screenshots/captions/${app.defaultLanguage}.yml`, { captions: [] }],
    ['graphics/feature-graphic.yml', { headline: { [app.defaultLanguage]: app.name } }],
  ];
  for (const [rel, content] of stubs) {
    const path = join(appDir, rel);
    if (await exists(path)) continue;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, stringify(content));
  }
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
    await writeVisualsStubs(appDir, { name: existing.name, defaultLanguage: existing.stores.play.defaultLanguage });
  } else {
    languages = await writeHubEntry(d, appDir, { id, name: expo.name, repo, easOwner: expo.owner, packageName: expo.androidPackage }, o.key);
    await writeVisualsStubs(appDir, { name: expo.name, defaultLanguage: (await loadApp(d.hubDir, id)).stores.play.defaultLanguage });
  }
  await recordAppRepo(id, appPath);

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
