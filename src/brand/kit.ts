import { access, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import type { AppConfig } from '../config/schema.js';
import type { ImageType } from '../types.js';

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'must be #RRGGBB');
const FontSpec = z.object({
  family: z.string().min(1),
  files: z
    .object({ '400': z.string(), '500': z.string(), '700': z.string() })
    .partial()
    .refine((f) => Object.keys(f).length > 0, 'at least one weight is required'),
});

export const BrandTokens = z.object({
  colors: z.object({ primary: hex, background: hex, text: hex, accent: hex }),
  fonts: z.object({ heading: FontSpec, body: FontSpec }),
  logo: z.string().optional(),
});
export type BrandTokens = z.infer<typeof BrandTokens>;

export const GoldieTheme = z.looseObject({
  template: z.string().optional(),
  layout: z.string().optional(),
  screenOnly: z.boolean().optional(),
  background: z.string().optional(),
  headlineColor: z.string().optional(),
  subheadColor: z.string().optional(),
  decorations: z.array(z.unknown()).optional(),
});
export type GoldieTheme = z.infer<typeof GoldieTheme>;

export interface BrandKit {
  tokens: BrandTokens;
  goldie: GoldieTheme;
  fontFiles: { family: string; weight: string; path: string }[];
  logoPath?: string;
  featureTemplatePath: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readYaml(path: string): Promise<Obj | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  const v = parse(text);
  return isObj(v) ? v : {};
}

const exists = (p: string) => access(p).then(() => true, () => false);

/** One level deep: nested objects merge key by key, everything else is replaced. */
function merge(base: Obj, over: Obj | undefined): Obj {
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) {
    out[k] = isObj(v) && isObj(out[k]) ? { ...(out[k] as Obj), ...v } : v;
  }
  return out;
}

/** The hub's brand tokens merged with the app's override. Needs no font files or templates. */
export async function loadBrandTokens(hubDir: string, appDir: string): Promise<BrandTokens> {
  const brandDir = resolve(hubDir, 'brand');
  const hubTokens = await readYaml(join(brandDir, 'tokens.yml'));
  if (!hubTokens) throw new Error(`Brand tokens not found: ${join(brandDir, 'tokens.yml')}`);
  return BrandTokens.parse(merge(hubTokens, await readYaml(join(appDir, 'tokens.override.yml'))));
}

export async function loadBrandKit(hubDir: string, appDir: string): Promise<BrandKit> {
  const brandDir = resolve(hubDir, 'brand');
  const tokens = await loadBrandTokens(hubDir, appDir);
  const goldie = GoldieTheme.parse(
    merge((await readYaml(join(brandDir, 'goldie.yml'))) ?? {}, await readYaml(join(appDir, 'goldie.override.yml'))),
  );

  const fontFiles = (['heading', 'body'] as const).flatMap((role) =>
    Object.entries(tokens.fonts[role].files).map(([weight, rel]) => ({
      family: tokens.fonts[role].family,
      weight,
      rel: rel!,
      path: resolve(brandDir, rel!),
    })),
  );
  for (const f of fontFiles) {
    if (!(await exists(f.path))) throw new Error(`Font file not found: ${f.rel}. Add it to brand/fonts/.`);
  }

  const appTemplate = resolve(appDir, 'graphics/feature-graphic.html');
  const hubTemplate = join(brandDir, 'templates/feature-graphic.html');
  const featureTemplatePath = (await exists(appTemplate)) ? appTemplate : hubTemplate;
  if (!(await exists(featureTemplatePath))) throw new Error(`Feature graphic template not found: ${featureTemplatePath}`);

  return {
    tokens,
    goldie,
    fontFiles: fontFiles.map(({ family, weight, path }) => ({ family, weight, path })),
    ...(tokens.logo ? { logoPath: resolve(brandDir, tokens.logo) } : {}),
    featureTemplatePath,
  };
}

export function enabledImageTypes(app: AppConfig): ImageType[] {
  const play = app.visuals.play;
  const types: ImageType[] = ['phoneScreenshots'];
  if (play.featureGraphic.enabled) types.push('featureGraphic');
  types.push('icon');
  return types;
}
