import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { loadBrandKit, enabledImageTypes, type BrandKit } from '../../brand/kit.js';
import { hasErrors } from '../../check/check.js';
import { checkPlayImages } from '../../check/images.js';
import { loadApp, loadHub } from '../../config/load.js';
import { resolveAppRepo } from '../../config/paths.js';
import type { AppConfig } from '../../config/schema.js';
import { readBrand } from '../../content/brand.js';
import type { Issue, Lang } from '../../types.js';
import {
  checkCaptions, draftCaptions, readCaptions, readScenes, writeCaptions, type CaptionFile, type Scenes,
} from '../../visuals/captions.js';
import { applyStudioDesign, buildGoldieConfig, collectGoldieOutputs } from '../../visuals/goldie.js';
import type { CliDeps } from '../deps.js';
import { CliRefusal, emit, formatIssue, type Ctx } from '../output.js';

const GOLDIE = ['--yes', 'goldie@0.5'];
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
const exists = (p: string) => stat(p).then(() => true, () => false);
const cacheDir = () => process.env.STOREHUB_CACHE_DIR || join(homedir(), '.cache', 'storehub');

interface Opts { apk?: string; appRepo?: string; lang?: string; draftCaptions?: boolean; studio?: boolean }

async function loadScenes(appDir: string): Promise<Scenes> {
  try {
    return await readScenes(appDir);
  } catch (e) {
    if (missing(e)) throw new CliRefusal(`Missing ${join(appDir, 'screenshots/scenes.yml')}. List the scenes to capture.`);
    throw new CliRefusal((e as Error).message);
  }
}

async function loadAllCaptions(appDir: string, langs: Lang[]): Promise<Record<Lang, CaptionFile>> {
  const out: Record<Lang, CaptionFile> = {};
  for (const lang of langs) out[lang] = await readCaptions(appDir, lang);
  return out;
}

/** Drafts captions with the model for every language and writes them; locked captions are kept. */
async function draft(ctx: Ctx, app: AppConfig, appDir: string, langs: Lang[]): Promise<number> {
  const { d } = ctx;
  const { config: hub } = await loadHub(d.hubDir);
  const scenes = await loadScenes(appDir);
  const result = await draftCaptions({
    model: await d.model(hub),
    brand: await readBrand(d.hubDir, appDir),
    scenes,
    languages: langs,
    existing: await loadAllCaptions(appDir, langs),
  });
  const written: string[] = [];
  for (const lang of langs) {
    const file = result.captions[lang];
    if (!file) continue;
    await writeCaptions(appDir, lang, file);
    written.push(`apps/${app.id}/screenshots/captions/${lang}.yml`);
  }
  const ok = !hasErrors(result.issues);
  emit(ctx, { ok, written, issues: result.issues }, [
    ...written.map((w) => `✓ wrote ${w}`),
    ...result.issues.map(formatIssue),
    ...(ok ? ['Review the captions, lock the ones you like, then run storehub screenshots with --apk.'] : []),
  ]);
  return ok ? 0 : 1;
}

/** Refuses a missing or debug APK. A missing `aapt` only warns. */
async function checkApk(ctx: Ctx, apk: string | undefined): Promise<{ apk: string; notes: string[] }> {
  if (!apk) throw new CliRefusal('--apk is required: build a release APK (see the hub README).');
  if (!(await exists(apk))) throw new CliRefusal(`${apk} does not exist.`);
  let badging: string | undefined;
  try {
    const r = await ctx.d.run('aapt', ['dump', 'badging', apk]);
    if (r.code === 0) badging = r.stdout;
  } catch (e) {
    if (!missing(e)) throw e;
  }
  if (badging === undefined) return { apk, notes: ['! aapt is not available, so the APK was not checked for a debug build'] };
  if (badging.includes('application-debuggable')) {
    throw new CliRefusal('This APK is a debug build; Goldie needs a release build.');
  }
  return { apk, notes: [] };
}

const tail = (r: { stderr: string; stdout: string }, n = 20) =>
  (r.stderr.trim() || r.stdout.trim()).split('\n').slice(-n).join('\n');

/** Failed checks on phone screenshots are errors here; the other image types are `storehub graphics`' job. */
function scopeIssues(issues: Issue[], lang?: string): Issue[] {
  return issues
    .filter((i) => !lang || !i.lang || i.lang === lang)
    .map((i) =>
      i.level === 'error' && !i.field.endsWith('phoneScreenshots')
        ? { ...i, level: 'warning' as const, message: `${i.message}; run storehub graphics` }
        : i,
    );
}

/** Runs Goldie (or its studio) for an app and writes phone screenshots into the hub. Never commits. */
export async function screenshots(ctx: Ctx, appId: string, opts: Opts): Promise<number> {
  const { d } = ctx;
  const app = await loadApp(d.hubDir, appId);
  const play = app.stores.play;
  if (opts.lang && !play.languages.includes(opts.lang)) {
    throw new CliRefusal(`${opts.lang} is not a Play language of ${appId} (${play.languages.join(', ')}).`);
  }
  const appDir = join(d.hubDir, 'apps', app.id);
  const langs = opts.lang
    ? [opts.lang]
    : [play.defaultLanguage, ...play.languages.filter((l) => l !== play.defaultLanguage)];

  if (opts.draftCaptions) return draft(ctx, app, appDir, langs);

  const { apk, notes } = await checkApk(ctx, opts.apk);
  const scenes = await loadScenes(appDir);
  const captions = await loadAllCaptions(appDir, langs);
  const captionIssues = checkCaptions(scenes, captions, langs);
  if (hasErrors(captionIssues)) {
    ctx.d.stdout(`${captionIssues.map(formatIssue).join('\n')}\n`);
    throw new CliRefusal('Fix the captions first (or run storehub screenshots --draft-captions).');
  }

  let repo: string;
  try {
    repo = await resolveAppRepo(app.id, opts.appRepo);
  } catch (e) {
    throw new CliRefusal((e as Error).message);
  }
  let kit: BrandKit;
  try {
    kit = await loadBrandKit(d.hubDir, appDir);
  } catch (e) {
    throw new CliRefusal((e as Error).message);
  }
  let design: unknown;
  try {
    design = JSON.parse(await readFile(join(appDir, 'goldie.design.json'), 'utf8'));
  } catch (e) {
    if (!missing(e)) throw new CliRefusal(`Could not read apps/${app.id}/goldie.design.json: ${(e as Error).message}`);
  }

  let config: string;
  try {
    config = buildGoldieConfig({
      app, kit, appRepo: repo, flowsDir: join(appDir, 'screenshots', 'flows'), apkPath: apk,
      scenes, captions, languages: langs, design,
    });
  } catch (e) {
    throw new CliRefusal((e as Error).message);
  }

  const workDir = join(cacheDir(), app.id, 'goldie');
  const configPath = join(workDir, 'goldie.config.ts');
  const designPath = join(workDir, 'goldie.design.json');
  await mkdir(workDir, { recursive: true });
  // Goldie reads a design file next to its config; the repo's is passed to the config instead, so a leftover is stale.
  await rm(designPath, { force: true });
  await writeFile(configPath, config, 'utf8');
  const env = { GOLDIE_CONFIG: configPath };
  const goldie = (sub: string, extra: { inherit?: boolean } = {}) =>
    d.run('npx', [...GOLDIE, sub], { cwd: workDir, env, ...extra });

  if (opts.studio) return studio({ ctx, appDir, workDir, designPath, kit, scenes, langs, run: () => goldie('studio', { inherit: true }) });

  await rm(join(workDir, 'out'), { recursive: true, force: true });
  for (const sub of ['doctor', 'all']) {
    const r = await goldie(sub);
    if (r.code !== 0) throw new CliRefusal(`goldie ${sub} failed (exit ${r.code}):\n${tail(r)}`);
  }

  let collected: { written: string[]; previewVideos: string[] };
  try {
    collected = await collectGoldieOutputs({
      workDir, appDir, device: app.visuals.play.screenshots.device, languages: langs, scenes,
      previewVideo: app.visuals.play.screenshots.previewVideo,
    });
  } catch (e) {
    throw new CliRefusal((e as Error).message);
  }

  const issues = scopeIssues(
    await checkPlayImages(appDir, { languages: play.languages, defaultLanguage: play.defaultLanguage, enabled: enabledImageTypes(app) }),
    opts.lang,
  );
  const ok = !hasErrors(issues);
  const rel = (p: string) => relative(d.hubDir, p);
  emit(ctx, { ok, written: collected.written.map(rel), previewVideos: collected.previewVideos.map(rel), issues }, [
    ...notes,
    ...collected.written.map((w) => `✓ wrote ${rel(w)}`),
    ...issues.map(formatIssue),
    'Review the images, then commit them or use the dashboard\'s Create PR.',
    ...collected.previewVideos.map((v) => `Preview video: ${rel(v)} (Play takes a YouTube link; upload it there).`),
  ]);
  return ok ? 0 : 1;
}

async function studio(o: {
  ctx: Ctx; appDir: string; workDir: string; designPath: string; kit: BrandKit; scenes: Scenes; langs: Lang[];
  run: () => Promise<{ code: number }>;
}): Promise<number> {
  const lines: string[] = [];
  const r = await o.run();
  if (r.code !== 0) lines.push(`! the studio exited with code ${r.code}`);
  let text: string | undefined;
  try {
    text = await readFile(o.designPath, 'utf8');
  } catch (e) {
    if (!missing(e)) throw e;
  }
  if (text === undefined) {
    emit(o.ctx, { ok: true, applied: false }, [...lines, 'No design was saved in the studio; nothing changed.']);
    return 0;
  }
  let result: Awaited<ReturnType<typeof applyStudioDesign>>;
  try {
    result = await applyStudioDesign({
      appDir: o.appDir, kit: o.kit, design: JSON.parse(text), scenes: o.scenes, languages: o.langs,
    });
  } catch (e) {
    throw new CliRefusal(`Could not apply the studio design: ${(e as Error).message}`);
  }
  const ref = (s: { lang: string; id: string }) => `${s.lang} ${s.id}`;
  emit(o.ctx, { ok: true, applied: true, ...result }, [
    ...lines,
    '✓ applied the studio design to captions, scene order and goldie.override.yml',
    ...result.skippedLocked.map((s) => `! ${ref(s)}: caption is locked, studio edit skipped`),
    ...result.skippedNoHeadline.map((s) => `! ${ref(s)}: no caption to add a subhead to, skipped`),
    'Review the changes, then run storehub screenshots to render them.',
  ]);
  return 0;
}

/** Opens the Goldie studio for an app and applies what was saved when it closes. Logs to the CLI's stdout. */
export async function runStudio(d: CliDeps, appId: string, o: { apk: string; appRepo?: string }): Promise<{ ok: boolean; message: string }> {
  try {
    const code = await screenshots({ d, json: false }, appId, { apk: o.apk, studio: true, ...(o.appRepo ? { appRepo: o.appRepo } : {}) });
    return code === 0
      ? { ok: true, message: 'Screenshot studio closed.' }
      : { ok: false, message: 'Screenshot studio closed with errors.' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
