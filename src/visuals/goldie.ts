/**
 * Adapter for Goldie v0.5 (software-mansion-labs/goldie, tag v0.5.0).
 *
 * The config contract mirrors Goldie's `src/config.ts` (`GoldieConfig`,
 * `ScreenshotScene`, `PreviewScene`, `Theme`, `DesignOverrides`), its output
 * layout mirrors `src/render.ts` (`out/screenshots/<device>/<locale>/NN-<id>.png`,
 * `out/previews/<device>/<locale>/<id>.mp4`), and the studio's design file
 * mirrors `studio/src/manifest.ts` (`SavedDesign`). A breaking Goldie change is
 * contained to this module.
 */
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Document, isMap, isSeq, parseDocument } from 'yaml';
import type { BrandKit } from '../brand/kit.js';
import { safeSegment } from '../config/load.js';
import type { AppConfig } from '../config/schema.js';
import type { Lang } from '../types.js';
import type { CaptionFile, Scenes } from './captions.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrRecord = (v: unknown): v is Record<string, string> =>
  isObj(v) && Object.values(v).every((x) => typeof x === 'string');

/** Goldie's first bundled bezel variant; android devices ignore it, but Goldie reads `frame` unconditionally. */
const DEFAULT_FRAME_VARIANT = '17-pro-silver';
/** Goldie's example-config defaults for the two required ratio fields. */
const THEME_DEFAULTS = { copyHeightRatio: 0.24, deviceWidthRatio: 0.84 };
const PREVIEW_SCENE_ID = 'storehub-preview';

/** Design keys that map onto Goldie's theme; the studio writes them and `goldie.override.yml` stores them. */
const THEME_KEYS = ['background', 'fontFamily', 'template', 'layout', 'screenOnly', 'sceneLayouts'] as const;
/** Design keys storehub keeps elsewhere: copy in captions/<lang>.yml, order in scenes.yml. */
const MAPPED_KEYS = new Set<string>(['copy', 'order', ...THEME_KEYS]);

function sceneLayoutsOf(v: unknown): Record<string, string> {
  return isStrRecord(v) ? v : {};
}

export function buildGoldieConfig(o: {
  app: AppConfig;
  kit: BrandKit;
  appRepo: string;
  flowsDir: string;
  apkPath: string;
  scenes: Scenes;
  captions: Record<Lang, CaptionFile>;
  languages: Lang[];
  design?: unknown;
}): string {
  const { colors, fonts } = o.kit.tokens;
  const { sceneLayouts: kitLayouts, ...goldieRest } = o.kit.goldie as Obj;
  const design = isObj(o.design) ? o.design : {};

  const fontFiles: { family: string; files: Record<string, string> }[] = [];
  for (const f of o.kit.fontFiles) {
    let entry = fontFiles.find((e) => e.family === f.family);
    if (!entry) fontFiles.push((entry = { family: f.family, files: {} }));
    entry.files[f.weight] = f.path;
  }

  const theme: Obj = {
    background: o.kit.goldie.background ?? colors.background,
    headlineColor: o.kit.goldie.headlineColor ?? colors.text,
    subheadColor: o.kit.goldie.subheadColor ?? colors.text,
    fontFamily: fonts.heading.family,
    fontFiles,
    ...THEME_DEFAULTS,
    ...goldieRest,
  };
  for (const k of ['background', 'fontFamily', 'template', 'layout'] as const) {
    if (typeof design[k] === 'string') theme[k] = design[k];
  }
  if (typeof design.screenOnly === 'boolean') theme.screenOnly = design.screenOnly;

  const layouts = { ...sceneLayoutsOf(kitLayouts), ...sceneLayoutsOf(design.sceneLayouts) };
  const scenes: Obj[] = o.scenes.scenes.map((s) => {
    const entries = o.languages.map((lang) => [lang, o.captions[lang]?.captions.find((c) => c.id === s.id)] as const);
    const headline: Record<string, string> = {};
    for (const [lang, c] of entries) if (c) headline[lang] = c.headline;
    // Goldie's renderer throws on a subhead map missing a locale, so a scene with any subhead gets one per locale.
    const hasSubhead = entries.some(([, c]) => c?.subhead);
    const subhead = hasSubhead ? Object.fromEntries(entries.map(([lang, c]) => [lang, c?.subhead ?? ''])) : undefined;
    return {
      kind: 'screenshot',
      id: s.id,
      flow: s.flow,
      headline,
      ...(subhead ? { subhead } : {}),
      ...(layouts[s.id] ? { layout: layouts[s.id] } : {}),
    };
  });
  if (o.app.visuals.play.screenshots.previewVideo) {
    scenes.push({ kind: 'preview', id: PREVIEW_SCENE_ID, segments: o.scenes.scenes.map((s) => ({ id: s.id, flow: s.flow })) });
  }

  let frame: Obj = { variant: DEFAULT_FRAME_VARIANT };
  if (isStrRecord(design.frames) && Object.keys(design.frames).length > 0) frame = { variant: design.frames };
  else if (typeof design.frame === 'string') frame = { variant: design.frame };

  const config = {
    appRoot: resolve(o.appRepo),
    flowsDir: resolve(o.flowsDir),
    // iOS-only fields Goldie's type requires; unused with android-only devices.
    appPath: '',
    bundleId: o.app.stores.play.packageName,
    android: { appPath: resolve(o.apkPath), applicationId: o.app.stores.play.packageName },
    devices: [o.app.visuals.play.screenshots.device],
    locales: o.languages,
    appearance: 'light',
    frame,
    theme,
    // Cosmetic, studio only.
    store: {
      name: o.app.name,
      subtitle: {},
      developer: '',
      category: '',
      rating: 0,
      ratingCount: '',
      ageRating: '',
      price: '',
      description: {},
    },
    scenes,
  };
  return [
    '// Generated by storehub; edits are overwritten on the next run.',
    `export default ${JSON.stringify(config, null, 2)};`,
    '',
  ].join('\n');
}

const listDir = (dir: string) =>
  readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  });

/** Goldie names tiles `NN-<sceneId>.png`, or `NN-<sceneId>-<k>.png` for a panorama's slices. */
function orderShots(names: string[], scenes: Scenes): string[] {
  const ids = scenes.scenes.map((s) => s.id).sort((a, b) => b.length - a.length);
  const order = new Map(scenes.scenes.map((s, i) => [s.id, i]));
  const keyed = names.map((name) => {
    const m = /^(\d+)-(.+)\.png$/.exec(name)!;
    const rest = m[2]!;
    const id = ids.find((i) => rest === i || new RegExp(`^${i}-\\d+$`).test(rest));
    return { name, scene: id === undefined ? Number.POSITIVE_INFINITY : order.get(id)!, n: Number(m[1]) };
  });
  return keyed.sort((a, b) => a.scene - b.scene || a.n - b.n).map((k) => k.name);
}

export async function collectGoldieOutputs(o: {
  workDir: string;
  appDir: string;
  device: string;
  languages: Lang[];
  scenes: Scenes;
  previewVideo: boolean;
}): Promise<{ written: string[]; previewVideos: string[] }> {
  const device = safeSegment('device', o.device);
  const plan: { lang: string; src: string; shots: string[]; video?: string }[] = [];
  // Check every language before writing anything, so a failed run leaves graphics/ untouched.
  for (const lang of o.languages) {
    const src = join(o.workDir, 'out', 'screenshots', device, safeSegment('lang', lang));
    const shots = ((await listDir(src)) ?? []).filter((n) => /^\d+-.+\.png$/.test(n));
    if (shots.length === 0) throw new Error(`Goldie produced no screenshots for ${lang}.`);
    let video: string | undefined;
    if (o.previewVideo) {
      const previewDir = join(o.workDir, 'out', 'previews', device, lang);
      const name = ((await listDir(previewDir)) ?? []).filter((n) => n.endsWith('.mp4')).sort()[0];
      if (!name) throw new Error(`Goldie produced no preview video for ${lang}.`);
      video = join(previewDir, name);
    }
    plan.push({ lang, src, shots: orderShots(shots, o.scenes), video });
  }

  const written: string[] = [];
  const previewVideos: string[] = [];
  for (const { lang, src, shots, video } of plan) {
    const langDir = join(o.appDir, 'graphics', 'play', lang);
    const dest = join(langDir, 'phoneScreenshots');
    await mkdir(dest, { recursive: true });
    for (const [i, name] of shots.entries()) {
      const out = join(dest, `${String(i + 1).padStart(2, '0')}.png`);
      await copyFile(join(src, name), out);
      written.push(out);
    }
    for (const name of (await listDir(dest)) ?? []) {
      const m = /^(\d{2})\.png$/.exec(name);
      if (m && Number(m[1]) > shots.length) await rm(join(dest, name), { force: true });
    }

    if (video) {
      const out = join(langDir, 'preview.mp4');
      await copyFile(video, out);
      previewVideos.push(out);
    }
  }
  return { written, previewVideos };
}

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Writes the document only when its text changed, so untouched files stay byte-identical. */
async function saveDoc(path: string, before: string | undefined, doc: Document): Promise<void> {
  const after = doc.toString();
  if (after !== before) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, after, 'utf8');
  }
}

/** Goldie's reorderScenes: listed ids first, in that order; the rest keep their relative order after them. */
function reorder<T>(items: T[], idOf: (t: T) => string | undefined, order: string[]): T[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  const r = (t: T) => rank.get(idOf(t) ?? '') ?? Number.POSITIVE_INFINITY;
  return [...items].sort((a, b) => (r(a) === r(b) ? items.indexOf(a) - items.indexOf(b) : r(a) - r(b)));
}

export async function applyStudioDesign(o: {
  appDir: string;
  design: unknown;
  scenes: Scenes;
  languages: Lang[];
}): Promise<{ skippedLocked: { lang: Lang; id: string }[] }> {
  if (!isObj(o.design)) throw new Error('goldie.design.json from the studio is not a JSON object.');
  const design = o.design;
  const sceneIds = new Set(o.scenes.scenes.map((s) => s.id));
  const skippedLocked: { lang: Lang; id: string }[] = [];

  // Copy -> captions/<lang>.yml. Edited in place so comments, quoting and locked entries keep their bytes.
  const copy = isObj(design.copy) ? design.copy : {};
  for (const lang of o.languages) {
    const path = join(o.appDir, 'screenshots', 'captions', `${safeSegment('lang', lang)}.yml`);
    const before = await readText(path);
    const doc = before === undefined ? new Document({ captions: [] }) : parseDocument(before);
    if (doc.errors.length > 0) throw new Error(`${path}: ${doc.errors[0]!.message}`);
    const seq = doc.get('captions');
    if (!isSeq(seq)) throw new Error(`${path}: captions must be a list`);

    for (const [id, sceneCopy] of Object.entries(copy)) {
      if (!sceneIds.has(id) || !isObj(sceneCopy)) continue;
      const edits: Obj = {};
      for (const field of ['headline', 'subhead'] as const) {
        const byLang = sceneCopy[field];
        if (isObj(byLang) && typeof byLang[lang] === 'string') edits[field] = byLang[lang];
      }
      if (Object.keys(edits).length === 0) continue;

      const index = seq.items.findIndex((n) => isMap(n) && String(n.get('id')) === id);
      if (index === -1) {
        seq.add(doc.createNode({ id, headline: '', ...edits }));
        continue;
      }
      const entry = seq.items[index];
      if (!isMap(entry)) continue;
      const changed = Object.entries(edits).filter(([field, value]) => entry.get(field) !== value);
      if (changed.length === 0) continue;
      if (entry.get('locked') === true) {
        skippedLocked.push({ lang, id });
        continue;
      }
      for (const [field, value] of changed) entry.set(field, value);
    }
    await saveDoc(path, before, doc);
  }

  // Order -> scenes.yml.
  if (Array.isArray(design.order) && design.order.every((x) => typeof x === 'string')) {
    const path = join(o.appDir, 'screenshots', 'scenes.yml');
    const before = await readText(path);
    if (before === undefined) throw new Error(`${path} not found`);
    const doc = parseDocument(before);
    const seq = doc.get('scenes');
    if (!isSeq(seq)) throw new Error(`${path}: scenes must be a list`);
    seq.items = reorder(seq.items, (n) => (isMap(n) ? String(n.get('id')) : undefined), design.order as string[]);
    await saveDoc(path, before, doc);
  }

  // Layout and theme keys -> goldie.override.yml, merged over what is there.
  const themeEdits = THEME_KEYS.filter((k) => design[k] !== undefined);
  if (themeEdits.length > 0) {
    const path = join(o.appDir, 'goldie.override.yml');
    const before = await readText(path);
    const doc = before === undefined || before.trim() === '' ? new Document({}) : parseDocument(before);
    if (doc.errors.length > 0) throw new Error(`${path}: ${doc.errors[0]!.message}`);
    for (const k of themeEdits) doc.set(k, design[k]);
    await saveDoc(path, before, doc);
  }

  // Everything else -> apps/<id>/goldie.design.json, verbatim.
  const rest = Object.fromEntries(Object.entries(design).filter(([k]) => !MAPPED_KEYS.has(k)));
  const restPath = join(o.appDir, 'goldie.design.json');
  if (Object.keys(rest).length > 0) await writeFile(restPath, `${JSON.stringify(rest, null, 2)}\n`, 'utf8');
  else await rm(restPath, { force: true });

  return { skippedLocked };
}
