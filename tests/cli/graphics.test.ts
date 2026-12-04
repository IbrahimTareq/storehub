import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { cliHarness } from '../helpers/cli.js';
import { makePng } from '../helpers/png.js';

const TEMPLATES = join(import.meta.dirname, '../../templates/hub/brand');

async function setup(o: { icon?: number; copy?: string | null; fonts?: boolean } = {}) {
  const h = await cliHarness({
    deps: { renderHtml: async (html: string) => { rendered.push(html); return makePng(1024, 500, { alpha: true }); } },
  });
  const rendered: string[] = [];
  await cp(join(TEMPLATES, 'tokens.yml'), join(h.hubDir, 'brand/tokens.yml'));
  await cp(join(TEMPLATES, 'templates'), join(h.hubDir, 'brand/templates'), { recursive: true });
  if (o.fonts !== false) {
    await mkdir(join(h.hubDir, 'brand/fonts'), { recursive: true });
    for (const f of ['Inter-Bold.ttf', 'Inter-Regular.ttf']) await writeFile(join(h.hubDir, 'brand/fonts', f), 'font');
  }
  const appDir = join(h.hubDir, 'apps/muazzin');
  await mkdir(join(appDir, 'graphics'), { recursive: true });
  if (o.copy !== null) {
    await writeFile(join(appDir, 'graphics/feature-graphic.yml'), o.copy ?? 'headline:\n  en-US: Never miss a prayer\nsubhead:\n  en-US: Accurate athan\n');
  }
  const repo = await mkdtemp(join(tmpdir(), 'apprepo-'));
  await writeFile(join(repo, 'app.json'), JSON.stringify({ expo: { icon: './assets/icon.png' } }));
  await mkdir(join(repo, 'assets'));
  await writeFile(join(repo, 'assets/icon.png'), await makePng(o.icon ?? 1024, o.icon ?? 1024));
  return { h, appDir, repo, rendered };
}

describe('storehub graphics', () => {
  it('writes the feature graphic and icon and exits 0, committing nothing', async () => {
    const { h, appDir, repo, rendered } = await setup();
    const r = await h.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    const fg = await sharp(join(appDir, 'graphics/play/en-US/featureGraphic.png')).metadata();
    expect([fg.width, fg.height, fg.hasAlpha]).toEqual([1024, 500, false]);
    const icon = await sharp(join(appDir, 'graphics/play/en-US/icon.png')).metadata();
    expect([icon.width, icon.height]).toEqual([512, 512]);
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).toContain('Never miss a prayer');
    expect(rendered[0]).not.toContain('{{');
    expect(h.runs.filter((c) => c.cmd === 'git')).toEqual([]);
    expect(h.fake.calls).toHaveLength(0);
  });

  it('exits 1 when the icon source is too small', async () => {
    const { h, repo } = await setup({ icon: 256 });
    const r = await h.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Icon source must be at least 512×512 (got 256×256).');
  });

  it('refuses when no app repo is known', async () => {
    const { h } = await setup();
    const saved = process.env.STOREHUB_CONFIG_DIR;
    process.env.STOREHUB_CONFIG_DIR = await mkdtemp(join(tmpdir(), 'cfg-'));
    try {
      const r = await h.run('graphics', 'muazzin');
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('No local path for muazzin.');
    } finally {
      if (saved === undefined) delete process.env.STOREHUB_CONFIG_DIR;
      else process.env.STOREHUB_CONFIG_DIR = saved;
    }
  });

  it('refuses an unknown --lang', async () => {
    const { h, repo } = await setup();
    const r = await h.run('graphics', 'muazzin', '--app-repo', repo, '--lang', 'fr');
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('fr');
  });

  it('refuses when the feature graphic copy file is missing', async () => {
    const { h, repo } = await setup({ copy: null });
    const r = await h.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('feature-graphic.yml');
  });

  it('refuses with install help when Chromium is missing', async () => {
    const { h, repo } = await setup();
    const h2 = await cliHarness({
      hubDir: h.hubDir,
      deps: { renderHtml: async () => { throw new (await import('../../src/visuals/feature-graphic.js')).ChromiumMissingError(); } },
    });
    const r = await h2.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Playwright's Chromium is not installed. Run: npx playwright install chromium");
  });

  it('reports problems in the images it wrote, but not missing screenshots', async () => {
    const ok = await setup();
    const r1 = await ok.h.run('graphics', 'muazzin', '--app-repo', ok.repo, '--json');
    const j = JSON.parse(r1.stdout) as { ok: boolean; issues: unknown[]; written: string[] };
    expect(j.written.sort()).toEqual(['icon.png', 'featureGraphic.png'].map((f) => `graphics/play/en-US/${f}`).sort());
    expect(j.issues).toEqual([]);
    expect(r1.code).toBe(0);
  });

  it('exits 1 on an image check error and does not report missing screenshots', async () => {
    const { h, repo, appDir } = await setup();
    await mkdir(join(appDir, 'graphics/play/en-US'), { recursive: true });
    // A wrong-size feature graphic is left on disk because the copy has no en-US headline to replace it.
    await writeFile(join(appDir, 'graphics/play/en-US/featureGraphic.png'), await makePng(10, 10));
    await writeFile(join(appDir, 'graphics/feature-graphic.yml'), 'headline:\n  fr: Bonjour\n');
    const r = await h.run('graphics', 'muazzin', '--app-repo', repo, '--json');
    const j = JSON.parse(r.stdout) as { issues: { code: string; field: string }[] };
    expect(r.code).toBe(1);
    expect(j.issues.map((i) => i.code)).toContain('image-size');
    expect(j.issues.some((i) => i.field.endsWith('phoneScreenshots'))).toBe(false);
  });

  it('refuses an unparseable app.json with the path and reason', async () => {
    const { h, repo } = await setup();
    await writeFile(join(repo, 'app.json'), '{ nope');
    const r = await h.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain(`Could not read ${join(repo, 'app.json')}: `);
  });

  it('refuses (exit 1) when a font file named in tokens.yml is missing', async () => {
    const { h, repo } = await setup({ fonts: false });
    const r = await h.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Font file not found: fonts/Inter-Bold.ttf. Add it to brand/fonts/.');
  });

  it('refuses (exit 1) when the brand tokens or feature template are missing', async () => {
    const { h, repo } = await setup();
    await rm(join(h.hubDir, 'brand/templates'), { recursive: true });
    const r = await h.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('Feature graphic template not found');
    await rm(join(h.hubDir, 'brand/tokens.yml'));
    const r2 = await h.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r2.code).toBe(1);
    expect(r2.stderr).toContain('Brand tokens not found');
  });

  it('warns that phone screenshots are missing for the default language, exit code unchanged', async () => {
    const { h, repo, appDir } = await setup();
    const warning = "Phone screenshots are missing for en-US; publishing will refuse until you run storehub screenshots. Don't commit graphics/play yet.";
    const r = await h.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r.code).toBe(0);
    expect(r.stdout + r.stderr).toContain(warning);
    await mkdir(join(appDir, 'graphics/play/en-US/phoneScreenshots'), { recursive: true });
    await writeFile(join(appDir, 'graphics/play/en-US/phoneScreenshots/01.png'), await makePng(1080, 1920));
    const r2 = await h.run('graphics', 'muazzin', '--app-repo', repo);
    expect(r2.code).toBe(0);
    expect(r2.stdout + r2.stderr).not.toContain('Phone screenshots are missing');
  });
});
