import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { loadHub, safeSegment } from '../../config/load.js';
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

type Notify = { workflow: string; already: true } | { workflow: string; prUrl: string; diff: string } | null;

/** Adds the notify job on a branch of the app repo and opens a PR. Never touches the app's main. */
async function addNotifyJob(ctx: Ctx, appPath: string, repo: string, appId: string, hubRepo: string): Promise<Notify> {
  const { d } = ctx;
  const template = (await readFile(join(d.templatesDir, 'app', 'eas-notify-job.yml'), 'utf8'))
    .replaceAll('{{HUB_REPO}}', hubRepo)
    .replaceAll('{{APP_ID}}', appId);
  for (const workflow of await workflows(appPath)) {
    const before = await readFile(join(appPath, workflow), 'utf8');
    const r = insertNotifyJob(before, template);
    if (r.kind === 'already') return { workflow, already: true };
    if (r.kind === 'none') continue;

    const diff = regionDiff(workflow, before, r.text);
    if (!ctx.json) d.stdout(`${diff}\n`);
    const cwd = appPath;
    const original = (await d.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd })).stdout.trim();
    await mustRun(d.run, 'git', ['checkout', '-b', BRANCH], { cwd });
    try {
      await writeFile(join(appPath, workflow), r.text);
      await mustRun(d.run, 'git', ['add', '--', workflow], { cwd });
      await mustRun(d.run, 'git', ['commit', '-m', 'ci: notify storehub of new Android production builds'], { cwd });
      await mustRun(d.run, 'git', ['push', '-u', 'origin', BRANCH], { cwd });
      const pr = await mustRun(d.run, 'gh', [
        'pr', 'create', '--repo', repo, '--head', BRANCH,
        '--title', 'Notify storehub of new Android production builds',
        '--body', [
          `Adds the \`storehub_notify\` job after \`${r.submitJob}\`. It reads the build from EAS and sends a`,
          `\`storehub-build\` repository dispatch to ${hubRepo}, which attaches tester notes on the internal track.`,
          '',
          'Before merging, add the EAS environment variable `STOREHUB_DISPATCH_TOKEN` (secret, production):',
          'a fine-grained GitHub token allowed to send repository dispatches to the hub.',
        ].join('\n'),
      ], { cwd });
      return { workflow, prUrl: pr.stdout.trim(), diff };
    } finally {
      if (original && original !== 'HEAD' && original !== BRANCH) await d.run('git', ['checkout', original], { cwd });
    }
  }
  return null;
}

export async function add(ctx: Ctx, appRepoPath: string, o: { repo?: string }): Promise<number> {
  const { d } = ctx;
  const appPath = resolve(d.hubDir, appRepoPath);
  const expo = await detectExpoApp(appPath);
  if (!expo.androidPackage) throw new CliRefusal('app.json has no expo.android.package; phase 1 adds Play apps only');
  if (!expo.owner) throw new CliRefusal('app.json has no expo.owner (the EAS account)');
  const id = safeSegment('app id', expo.slug);
  const appDir = join(d.hubDir, 'apps', id);
  if (await exists(join(appDir, 'app.yml'))) throw new CliRefusal(`apps/${id} is already in the hub`);
  const { config: hub } = await loadHub(d.hubDir);
  const repo = o.repo ?? (await repoFromRemote(d, appPath));

  // Read-only: the edit is discarded.
  const live = await readLiveState(await d.playClient(expo.androidPackage), []);
  const defaultLanguage = live.details.defaultLanguage;
  const languages = [...new Set([...Object.keys(live.listings), defaultLanguage])].sort();
  const app = AppConfig.parse({
    id, name: expo.name, repo, easOwner: expo.owner,
    stores: { play: { packageName: expo.androidPackage, defaultLanguage, languages } },
  });
  await mkdir(appDir, { recursive: true });
  await writePlayListings(appDir, live.listings);
  await writeFile(join(appDir, 'app.yml'), stringify(app));

  const notify = await addNotifyJob(ctx, appPath, repo, id, hub.hubRepo);
  emit(ctx, { app: id, packageName: expo.androidPackage, languages, appYml: `apps/${id}/app.yml`, notify }, [
    `Added ${id} (${expo.androidPackage}): apps/${id}/app.yml and the live listings for ${languages.join(', ')}.`,
    notify === null
      ? 'No EAS workflow job submits Android production builds; add templates/app/eas-notify-job.yml to it by hand.'
      : 'already' in notify
        ? `${notify.workflow} already notifies storehub.`
        : `Opened ${notify.prUrl} on ${repo} adding the notify job to ${notify.workflow}.`,
    'Next: set the EAS variable STOREHUB_DISPATCH_TOKEN on the app, then commit apps/' + id + ' to the hub in a PR.',
  ]);
  return 0;
}
