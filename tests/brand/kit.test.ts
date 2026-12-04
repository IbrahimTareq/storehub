import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parse } from 'yaml';
import { BrandTokens, enabledImageTypes, loadBrandKit, loadBrandTokens } from '../../src/brand/kit.js';
import { AppConfig } from '../../src/config/schema.js';

const tokensYml = `colors:
  primary: '#1B1B1B'
  background: '#FFFFFF'
  text: '#1B1B1B'
  accent: '#2563EB'
fonts:
  heading: { family: Inter, files: { '700': fonts/Inter-Bold.ttf } }
  body: { family: Inter, files: { '400': fonts/Inter-Regular.ttf } }
logo: logo.png
`;

async function setup(opts: { goldie?: string; appTokens?: string; appTemplate?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'kit-'));
  const hub = join(root, 'hub');
  const app = join(root, 'app');
  await mkdir(join(hub, 'brand/templates'), { recursive: true });
  await mkdir(join(app, 'graphics'), { recursive: true });
  await writeFile(join(hub, 'brand/tokens.yml'), tokensYml);
  await writeFile(join(hub, 'brand/templates/feature-graphic.html'), '<html></html>');
  await mkdir(join(hub, 'brand/fonts'), { recursive: true });
  for (const f of ['Inter-Bold.ttf', 'Inter-Regular.ttf', 'Lora.ttf']) await writeFile(join(hub, 'brand/fonts', f), 'font');
  if (opts.goldie) await writeFile(join(hub, 'brand/goldie.yml'), opts.goldie);
  if (opts.appTokens) await writeFile(join(app, 'tokens.override.yml'), opts.appTokens);
  if (opts.appTemplate) await writeFile(join(app, 'graphics/feature-graphic.html'), '<html>app</html>');
  return { hub, app };
}

describe('loadBrandKit', () => {
  it('merges overrides one level deep and resolves absolute paths', async () => {
    const { hub, app } = await setup({ appTokens: "colors:\n  primary: '#000000'\n" });
    const kit = await loadBrandKit(hub, app);
    expect(kit.tokens.colors.primary).toBe('#000000');
    expect(kit.tokens.colors.accent).toBe('#2563EB');
    expect(kit.fontFiles).toContainEqual({ family: 'Inter', weight: '700', path: join(hub, 'brand/fonts/Inter-Bold.ttf') });
    expect(kit.fontFiles.every((f) => isAbsolute(f.path))).toBe(true);
    expect(kit.logoPath).toBe(join(hub, 'brand/logo.png'));
    expect(kit.featureTemplatePath).toBe(join(hub, 'brand/templates/feature-graphic.html'));
  });
  it('replaces a whole FontSpec on override', async () => {
    const { hub, app } = await setup({
      appTokens: "fonts:\n  heading: { family: Lora, files: { '400': fonts/Lora.ttf } }\n",
    });
    const kit = await loadBrandKit(hub, app);
    expect(kit.tokens.fonts.heading).toEqual({ family: 'Lora', files: { '400': 'fonts/Lora.ttf' } });
    expect(kit.tokens.fonts.body.family).toBe('Inter');
  });
  it('prefers the app feature template', async () => {
    const { hub, app } = await setup({ appTemplate: true });
    expect((await loadBrandKit(hub, app)).featureTemplatePath).toBe(join(app, 'graphics/feature-graphic.html'));
  });
  it('throws when no feature template exists', async () => {
    const { hub, app } = await setup();
    await (await import('node:fs/promises')).rm(join(hub, 'brand/templates/feature-graphic.html'));
    await expect(loadBrandKit(hub, app)).rejects.toThrow(/Feature graphic template not found: /);
  });
  it('throws with the brand-relative path when a referenced font file is missing', async () => {
    const { hub, app } = await setup();
    await (await import('node:fs/promises')).rm(join(hub, 'brand/fonts/Inter-Regular.ttf'));
    await expect(loadBrandKit(hub, app)).rejects.toThrow('Font file not found: fonts/Inter-Regular.ttf. Add it to brand/fonts/.');
  });
  it('loadBrandTokens reads merged tokens without needing font files or a template', async () => {
    const { hub, app } = await setup({ appTokens: "colors:\n  accent: '#123456'\n" });
    await (await import('node:fs/promises')).rm(join(hub, 'brand/fonts'), { recursive: true });
    await (await import('node:fs/promises')).rm(join(hub, 'brand/templates'), { recursive: true });
    expect((await loadBrandTokens(hub, app)).colors.accent).toBe('#123456');
  });
  it('gives an empty goldie theme when goldie.yml is missing, and merges overrides and unknown keys', async () => {
    const a = await setup();
    expect((await loadBrandKit(a.hub, a.app)).goldie).toEqual({});
    const b = await setup({ goldie: 'template: editorial\nfoo: 1\n' });
    await writeFile(join(b.app, 'goldie.override.yml'), 'layout: split\n');
    expect((await loadBrandKit(b.hub, b.app)).goldie).toEqual({ template: 'editorial', foo: 1, layout: 'split' });
  });
});

describe('BrandTokens', () => {
  it('rejects a non-hex colour', () => {
    const t = parse(tokensYml);
    t.colors.primary = 'green';
    expect(BrandTokens.safeParse(t).success).toBe(false);
  });
});

const base = {
  id: 'a', name: 'A', repo: 'o/r', easOwner: 'o',
  stores: { play: { packageName: 'p.q', defaultLanguage: 'en-US', languages: ['en-US'] } },
};

describe('visuals config', () => {
  it('defaults when absent', () => {
    expect(AppConfig.parse(base).visuals).toEqual({
      play: { screenshots: { device: 'pixel-10-pro', previewVideo: false }, featureGraphic: { enabled: true }, icon: { source: 'app' } },
    });
  });
  it('enabledImageTypes honours featureGraphic.enabled', () => {
    expect(enabledImageTypes(AppConfig.parse(base))).toEqual(['phoneScreenshots', 'featureGraphic', 'icon']);
    const off = AppConfig.parse({ ...base, visuals: { play: { featureGraphic: { enabled: false } } } });
    expect(enabledImageTypes(off)).toEqual(['phoneScreenshots', 'icon']);
  });
});
