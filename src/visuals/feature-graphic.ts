import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import type { Page } from 'playwright';
import { z } from 'zod';
import type { BrandKit } from '../brand/kit.js';
import type { Lang } from '../types.js';

export const FeatureCopy = z.object({
  headline: z.record(z.string(), z.string()),
  subhead: z.record(z.string(), z.string()).optional(),
});
export type FeatureCopy = z.infer<typeof FeatureCopy>;

/** Thrown by the default renderer when Playwright has no Chromium to launch. */
export class ChromiumMissingError extends Error {
  constructor() {
    super("Playwright's Chromium is not installed. Run: npx playwright install chromium");
  }
}

const RTL_BASES = ['ar', 'he', 'fa', 'ur'];
const FONT_FORMATS: Record<string, string> = { '.ttf': 'truetype', '.otf': 'opentype', '.woff': 'woff', '.woff2': 'woff2' };

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** For a CSS string in single or double quotes; `<` is escaped so a family can't close the <style>. */
const cssEscape = (s: string) =>
  s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/'/g, "\\'").replace(/\r?\n/g, '\\a ').replace(/</g, '\\3c ');

function fontFaces(kit: BrandKit): string {
  return kit.fontFiles
    .map((f) => {
      const format = FONT_FORMATS[extname(f.path).toLowerCase()];
      const src = `url("${pathToFileURL(f.path).href}")${format ? ` format("${format}")` : ''}`;
      return `@font-face { font-family: "${cssEscape(f.family)}"; font-weight: ${f.weight}; src: ${src}; }`;
    })
    .join('\n');
}

/** Fills every `{{…}}` in one pass, so placeholder-looking copy is never expanded. */
export function fillFeatureTemplate(
  html: string,
  o: { kit: BrandKit; lang: Lang; headline: string; subhead?: string },
): string {
  const { tokens } = o.kit;
  const base = o.lang.split('-')[0]!.toLowerCase();
  const values: Record<string, string> = {
    lang: escapeHtml(o.lang),
    dir: RTL_BASES.includes(base) ? 'rtl' : 'ltr',
    fontFaces: fontFaces(o.kit),
    'colors.primary': tokens.colors.primary,
    'colors.background': tokens.colors.background,
    'colors.text': tokens.colors.text,
    'colors.accent': tokens.colors.accent,
    'fonts.heading': cssEscape(tokens.fonts.heading.family),
    'fonts.body': cssEscape(tokens.fonts.body.family),
    headline: escapeHtml(o.headline),
    subhead: escapeHtml(o.subhead ?? ''),
    logo: o.kit.logoPath ? pathToFileURL(o.kit.logoPath).href : '',
  };
  // No logo: drop the element that would render as a broken image.
  const source = o.kit.logoPath ? html : html.replace(/<img\b[^>]*\{\{\s*logo\s*\}\}[^>]*>/g, '');
  return source.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (_m, name: string) => {
    const v = values[name];
    if (v === undefined) throw new Error(`Unfilled template placeholder: {{${name}}}`);
    return v;
  });
}

/**
 * Renders with Playwright's Chromium. Playwright is loaded here only, never at import. The HTML goes
 * through a temp file because `setContent` pages may not load file:// fonts or images.
 * `inspect` runs against the page just before the screenshot.
 */
export async function defaultRenderHtml(html: string, inspect?: (page: Page) => Promise<void>): Promise<Buffer> {
  const { chromium } = await import('playwright');
  let browser;
  try {
    browser = await chromium.launch();
  } catch (e) {
    if (/Executable doesn't exist|playwright install/i.test(e instanceof Error ? e.message : String(e))) {
      throw new ChromiumMissingError();
    }
    throw e;
  }
  const dir = await mkdtemp(join(tmpdir(), 'storehub-fg-'));
  try {
    const file = join(dir, 'feature-graphic.html');
    await writeFile(file, html);
    const page = await browser.newPage({ viewport: { width: 1024, height: 500 } });
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await inspect?.(page);
    return await page.screenshot({ type: 'png' });
  } finally {
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Renders `html` and writes a 1024×500 PNG flattened onto `background`, so it has no alpha. */
export async function renderFeatureGraphic(
  html: string,
  outPath: string,
  o: { background: string; render?: (html: string) => Promise<Buffer> },
): Promise<void> {
  const shot = await (o.render ?? defaultRenderHtml)(html);
  const png = await sharp(shot).flatten({ background: o.background }).png().toBuffer();
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, png);
}
