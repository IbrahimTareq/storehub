import { Command, CommanderError } from 'commander';
import { VERSION } from '../index.js';
import { PublishError } from '../lanes/publish.js';
import { ReleaseError } from '../lanes/release.js';
import { RolloutError } from '../lanes/rollout.js';
import { add } from './commands/add.js';
import { check } from './commands/check.js';
import { connect } from './commands/connect.js';
import { graphics } from './commands/graphics.js';
import { diff } from './commands/diff.js';
import { init } from './commands/init.js';
import { internal } from './commands/internal.js';
import { publish } from './commands/publish.js';
import { pull } from './commands/pull.js';
import { release } from './commands/release.js';
import { rollout } from './commands/rollout.js';
import { screenshots } from './commands/screenshots.js';
import { ui } from './commands/ui.js';
import { buildDeps, type CliDeps } from './deps.js';
import { CliRefusal, printError, type Ctx } from './output.js';

/** Exit codes: 0 OK, 1 failed checks or a refusal, 2 anything unexpected. */
const exitCodeFor = (e: unknown) =>
  e instanceof CliRefusal || e instanceof ReleaseError || e instanceof PublishError || e instanceof RolloutError ? 1 : 2;

export async function runCli(argv: string[], o: { cwd?: string; deps?: Partial<CliDeps> } = {}): Promise<number> {
  const d = buildDeps(o.cwd ?? process.cwd(), o.deps);
  const program = new Command();
  let code = 0;
  const ctx = (): Ctx => ({ d, json: Boolean(program.opts().json) });
  const action = <A extends unknown[]>(f: (c: Ctx, ...a: A) => Promise<number>) =>
    async (...a: A) => void (code = await f(ctx(), ...a));

  program
    .name('storehub')
    .description('Automate Google Play store releases for Expo apps')
    .version(VERSION)
    .option('--json', 'print machine-readable JSON')
    .exitOverride()
    .configureOutput({ writeOut: d.stdout, writeErr: d.stderr });

  program.command('init').description('create a hub from the template and write the brand basics')
    .argument('<dir>').option('--repo <owner/name>', 'also create this private GitHub repo')
    .action(action((c, dir: string, opts: { repo?: string }) => init(c, dir, opts)));
  program.command('connect').description('store a store key and check its permissions (play)')
    .argument('<store>').requiredOption('--app <id>').requiredOption('--key <path>', 'service account JSON')
    .option('--set-github-secret', 'also set STOREHUB_PLAY_KEY on the hub repo with gh')
    .action(action((c, store: string, opts: { app: string; key: string; setGithubSecret?: boolean }) => connect(c, store, opts)));
  program.command('add').description('add an Expo app: app.yml, live listings, and a PR adding the notify job')
    .argument('<app-repo-path>').option('--repo <owner/name>', 'the app GitHub repo (default: its origin remote)')
    .option('--key <path>', 'Play service account JSON for the read-only pull when none is stored (not stored)')
    .action(action((c, path: string, opts: { repo?: string; key?: string }) => add(c, path, opts)));
  program.command('pull').description('write the live Play listing into the hub (read-only)')
    .argument('<app>').action(action((c, app: string) => pull(c, app)));
  program.command('check').description('check listings and pending notes (no store access)')
    .argument('[app]').action(action((c, app: string | undefined) => check(c, app)));
  program.command('diff').description('compare the hub listing with the live one')
    .argument('<app>').option('--markdown', 'print the PR markdown')
    .action(action((c, app: string, opts: { markdown?: boolean }) => diff(c, app, opts)));
  program.command('graphics').description('render the Play feature graphic and icon into the hub (writes files only)')
    .argument('<app>').option('--app-repo <path>', 'local checkout of the app (default: ~/.config/storehub/paths.yml)')
    .option('--lang <lang>', 'only this Play language')
    .action(action((c, app: string, opts: { appRepo?: string; lang?: string }) => graphics(c, app, opts)));
  program.command('screenshots').description('capture Play screenshots with Goldie into the hub (writes files only)')
    .argument('<app>').option('--apk <path>', 'a release APK of the app')
    .option('--app-repo <path>', 'local checkout of the app (default: ~/.config/storehub/paths.yml)')
    .option('--lang <lang>', 'only this Play language')
    .option('--draft-captions', 'draft the caption files with the model; no capture')
    .option('--studio', 'open the Goldie studio, then apply what you saved')
    .action(action((c, app: string, opts: { apk?: string; appRepo?: string; lang?: string; draftCaptions?: boolean; studio?: boolean }) => screenshots(c, app, opts)));
  program.command('ui').description('open the local dashboard (127.0.0.1 only)')
    .option('--port <n>', 'port to listen on', '4848').option('--no-open', 'do not open the browser')
    .action(action((c, opts: { port: string; open: boolean }) => {
      if (!/^\d+$/.test(opts.port) || Number(opts.port) > 65535) throw new CliRefusal(`--port must be 0-65535, got ${opts.port}.`);
      return ui(c, { port: Number(opts.port), open: opts.open });
    }));
  program.command('internal').description('record a build and attach tester notes (internal lane)')
    .requiredOption('--payload <json>', 'the build event').action(action((c, opts: { payload: string }) => internal(c, opts.payload)));
  program.command('release').description('open the release PR for a tested build')
    .argument('<app>').option('--build <n>').option('--dry-run', 'print the PR body; open nothing')
    .action(action((c, app: string, opts: { build?: string; dryRun?: boolean }) => release(c, app, opts)));
  program.command('publish').description('publish the hub to Play (all apps, or one)')
    .option('--app <id>').option('--dry-run', 'validate and discard; commit nothing').option('--pr <n>', 'comment the result on this PR')
    .action(action((c, opts: { app?: string; dryRun?: boolean; pr?: string }) => publish(c, opts)));
  program.command('rollout').description('step, halt or resume the production rollout')
    .argument('<app>').argument('<action>', 'next | halt | resume')
    .action(action((c, app: string, act: string) => rollout(c, app, act)));

  try {
    await program.parseAsync(argv, { from: 'user' });
    return code;
  } catch (e) {
    if (e instanceof CommanderError) return e.exitCode;
    const message = e instanceof Error ? e.message : String(e);
    printError(ctx(), message);
    return exitCodeFor(e);
  } finally {
    d.close();
  }
}
