import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { BrandKit } from '../../src/brand/kit.js';
import { AppConfig } from '../../src/config/schema.js';
import type { CaptionFile, Scenes } from '../../src/visuals/captions.js';
import { applyStudioDesign, buildGoldieConfig, collectGoldieOutputs } from '../../src/visuals/goldie.js';

const app = AppConfig.parse({
  id: 'muazzin',
  name: 'Muazzin',
  repo: 'me/muazzin',
  easOwner: 'me',
  stores: { play: { packageName: 'com.muazzin.app', defaultLanguage: 'en-US', languages: ['en-US', 'ar'] } },
});

const kit: BrandKit = {
  tokens: {
    colors: { primary: '#0F5132', background: '#F6F3EA', text: '#1B1B1B', accent: '#C9A227' },
    fonts: {
      heading: { family: 'Zain', files: { '700': 'fonts/Zain-Bold.ttf' } },
      body: { family: 'Zain', files: { '400': 'fonts/Zain-Regular.ttf' } },
    },
  },
  goldie: { template: 'editorial', headlineColor: '#0F5132', sceneLayouts: { qibla: 'hero' } },
  fontFiles: [
    { family: 'Zain', weight: '700', path: '/hub/brand/fonts/Zain-Bold.ttf' },
    { family: 'Zain', weight: '400', path: '/hub/brand/fonts/Zain-Regular.ttf' },
  ],
  featureTemplatePath: '/hub/brand/templates/feature-graphic.html',
};

const scenes: Scenes = {
  scenes: [
    { id: 'home', flow: 'open-home', note: 'Home with prayer times' },
    { id: 'qibla', flow: 'open-qibla', note: 'Qibla compass' },
    { id: 'times', flow: 'open-times', note: 'Prayer times' },
  ],
};

const captions: Record<string, CaptionFile> = {
  'en-US': {
    captions: [
      { id: 'home', headline: 'Never miss a prayer', subhead: 'Athan on time, every time', locked: true },
      { id: 'qibla', headline: 'Find the qibla' },
      { id: 'times', headline: 'Accurate times' },
    ],
  },
  ar: {
    captions: [
      { id: 'home', headline: 'لا تفوتك صلاة' },
      { id: 'qibla', headline: 'اتجاه القبلة', subhead: 'بوصلة دقيقة' },
      { id: 'times', headline: 'مواقيت دقيقة' },
    ],
  },
};

async function evaluate(source: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'goldie-cfg-'));
  const file = join(dir, 'goldie.config.mjs');
  await writeFile(file, source.replace(/^import type .*$/m, ''));
  return (await import(pathToFileURL(file).href)).default;
}

describe('buildGoldieConfig', () => {
  const build = (design?: unknown) =>
    buildGoldieConfig({
      app,
      kit,
      appRepo: '/code/muazzin',
      flowsDir: '/hub/apps/muazzin/screenshots/flows',
      apkPath: '/tmp/app-release.apk',
      scenes,
      captions,
      languages: ['en-US', 'ar'],
      ...(design === undefined ? {} : { design }),
    });

  it('emits a plain object literal in Goldie v0.5 config shape', async () => {
    const source = build();
    expect(source).toMatch(/^export default \{/m);
    const cfg = await evaluate(source);
    expect(cfg.appRoot).toBe('/code/muazzin');
    expect(cfg.flowsDir).toBe('/hub/apps/muazzin/screenshots/flows');
    expect(cfg.android).toEqual({ appPath: '/tmp/app-release.apk', applicationId: 'com.muazzin.app' });
    expect(cfg.devices).toEqual(['pixel-10-pro']);
    expect(cfg.locales).toEqual(['en-US', 'ar']);
    expect(cfg.locales[0]).toBe('en-US');
    expect(cfg.appearance).toBe('light');
    expect(cfg.frame).toEqual({ variant: '17-pro-silver' });
    expect(cfg.store.name).toBe('Muazzin');
  });

  it('builds the theme from tokens, then goldie.yml keys, with absolute fontFiles grouped by family', async () => {
    const cfg = await evaluate(build());
    expect(cfg.theme).toMatchObject({
      background: '#F6F3EA',
      headlineColor: '#0F5132',
      subheadColor: '#1B1B1B',
      fontFamily: 'Zain',
      copyHeightRatio: 0.24,
      deviceWidthRatio: 0.84,
      template: 'editorial',
    });
    expect(cfg.theme.fontFiles).toEqual([
      { family: 'Zain', files: { '700': '/hub/brand/fonts/Zain-Bold.ttf', '400': '/hub/brand/fonts/Zain-Regular.ttf' } },
    ]);
    for (const f of cfg.theme.fontFiles) for (const p of Object.values(f.files)) expect(isAbsolute(p as string)).toBe(true);
    expect(cfg.theme.sceneLayouts).toBeUndefined();
  });

  it('declares each scene as a screenshot scene with per-locale copy, in scene order', async () => {
    const cfg = await evaluate(build());
    expect(cfg.scenes.map((s: any) => s.id)).toEqual(['home', 'qibla', 'times']);
    const qibla = cfg.scenes[1];
    expect(qibla).toEqual({
      kind: 'screenshot',
      id: 'qibla',
      flow: 'open-qibla',
      headline: { 'en-US': 'Find the qibla', ar: 'اتجاه القبلة' },
      subhead: { 'en-US': '', ar: 'بوصلة دقيقة' },
    });
    expect(cfg.scenes[0].headline.ar).toBe('لا تفوتك صلاة');
    expect(cfg.scenes[2].subhead).toBeUndefined();
  });

  it('emits per-scene layouts as top-level sceneLayouts, never baked into scene.layout', async () => {
    const cfg = await evaluate(build());
    expect(cfg.sceneLayouts).toEqual({ qibla: 'hero' });
    for (const s of cfg.scenes) expect(s.layout).toBeUndefined();
  });

  it('throws when a locale has no caption for a scene', () => {
    const partial = { ...captions, ar: { captions: captions.ar!.captions.filter((c) => c.id !== 'times') } };
    expect(() =>
      buildGoldieConfig({ app, kit, appRepo: '/r', flowsDir: '/f', apkPath: '/a.apk', scenes, captions: partial, languages: ['en-US', 'ar'] }),
    ).toThrow(/^Missing caption for scene times in ar\.$/);
  });

  it('adds a preview scene only when previewVideo is on', async () => {
    expect((await evaluate(build())).scenes.some((s: any) => s.kind === 'preview')).toBe(false);
    const withVideo = AppConfig.parse({ ...app, visuals: { play: { screenshots: { previewVideo: true } } } });
    const cfg = await evaluate(
      buildGoldieConfig({
        app: withVideo,
        kit,
        appRepo: '/code/muazzin',
        flowsDir: '/f',
        apkPath: '/a.apk',
        scenes,
        captions,
        languages: ['en-US', 'ar'],
      }),
    );
    expect(cfg.scenes.at(-1)).toEqual({
      kind: 'preview',
      id: 'storehub-preview',
      segments: [
        { id: 'home', flow: 'open-home' },
        { id: 'qibla', flow: 'open-qibla' },
        { id: 'times', flow: 'open-times' },
      ],
    });
  });

  it('layers a stored design over the theme and frame', async () => {
    const cfg = await evaluate(build({ frames: { 'iphone-6.9': '17-pro-blue' }, layout: 'tilt', sceneLayouts: { home: 'minimal' } }));
    expect(cfg.frame).toEqual({ variant: { 'iphone-6.9': '17-pro-blue' } });
    expect(cfg.theme.layout).toBe('tilt');
    expect(cfg.sceneLayouts).toEqual({ qibla: 'hero', home: 'minimal' });
    expect(cfg.scenes[0].layout).toBeUndefined();
  });

  it('keeps hostile strings inert', async () => {
    const evil = '"; process.exit(1); //${1}`';
    const source = buildGoldieConfig({
      app,
      kit,
      appRepo: '/code/muazzin',
      flowsDir: '/f',
      apkPath: '/a.apk',
      scenes: { scenes: [{ id: 'home', flow: evil, note: '' }] },
      captions: { 'en-US': { captions: [{ id: 'home', headline: evil }] } },
      languages: ['en-US'],
    });
    const cfg = await evaluate(source);
    expect(cfg.scenes[0].flow).toBe(evil);
    expect(cfg.scenes[0].headline['en-US']).toBe(evil);
  });
});

describe('collectGoldieOutputs', () => {
  async function setup(langs: string[]) {
    const workDir = await mkdtemp(join(tmpdir(), 'goldie-work-'));
    const appDir = await mkdtemp(join(tmpdir(), 'goldie-app-'));
    for (const lang of langs) {
      const dir = join(workDir, 'out', 'screenshots', 'pixel-10-pro', lang);
      await mkdir(dir, { recursive: true });
      // Written out of order on purpose; Goldie's NN- prefix is the strip order.
      await writeFile(join(dir, '03-times.png'), `times-${lang}`);
      await writeFile(join(dir, '01-home.png'), `home-${lang}`);
      await writeFile(join(dir, '02-qibla.png'), `qibla-${lang}`);
      await writeFile(join(dir, '.01-home.png.rgba.png'), 'temp');
    }
    return { workDir, appDir };
  }

  it('copies PNGs to NN.png in scene order and deletes a stale 04.png', async () => {
    const { workDir, appDir } = await setup(['en-US', 'ar']);
    const shots = join(appDir, 'graphics', 'play', 'en-US', 'phoneScreenshots');
    await mkdir(shots, { recursive: true });
    await writeFile(join(shots, '04.png'), 'stale');
    await writeFile(join(shots, 'notes.txt'), 'keep me');

    const res = await collectGoldieOutputs({ workDir, appDir, device: 'pixel-10-pro', languages: ['en-US', 'ar'], scenes, previewVideo: false });

    expect((await readdir(shots)).sort()).toEqual(['01.png', '02.png', '03.png', 'notes.txt']);
    expect(await readFile(join(shots, '01.png'), 'utf8')).toBe('home-en-US');
    expect(await readFile(join(shots, '02.png'), 'utf8')).toBe('qibla-en-US');
    expect(await readFile(join(shots, '03.png'), 'utf8')).toBe('times-en-US');
    expect(await readFile(join(appDir, 'graphics', 'play', 'ar', 'phoneScreenshots', '03.png'), 'utf8')).toBe('times-ar');
    expect(res.written).toHaveLength(6);
    expect(res.previewVideos).toEqual([]);
  });

  it('throws the exact message when a language folder is missing, before writing anything', async () => {
    const { workDir, appDir } = await setup(['en-US']);
    await expect(
      collectGoldieOutputs({ workDir, appDir, device: 'pixel-10-pro', languages: ['en-US', 'ar'], scenes, previewVideo: false }),
    ).rejects.toThrow(/^Goldie produced no screenshots for ar\.$/);
    await expect(readdir(join(appDir, 'graphics'))).rejects.toThrow();
  });

  it('rejects a language that is not a safe path segment', async () => {
    const { workDir, appDir } = await setup(['en-US']);
    await expect(
      collectGoldieOutputs({ workDir, appDir, device: 'pixel-10-pro', languages: ['../x'], scenes, previewVideo: false }),
    ).rejects.toThrow(/Invalid lang/);
  });

  it('copies the preview video only when previewVideo is true', async () => {
    const { workDir, appDir } = await setup(['en-US']);
    const prev = join(workDir, 'out', 'previews', 'pixel-10-pro', 'en-US');
    await mkdir(prev, { recursive: true });
    await writeFile(join(prev, 'storehub-preview.mp4'), 'video');

    const off = await collectGoldieOutputs({ workDir, appDir, device: 'pixel-10-pro', languages: ['en-US'], scenes, previewVideo: false });
    expect(off.previewVideos).toEqual([]);
    await expect(readFile(join(appDir, 'graphics', 'play', 'en-US', 'preview.mp4'))).rejects.toThrow();

    const on = await collectGoldieOutputs({ workDir, appDir, device: 'pixel-10-pro', languages: ['en-US'], scenes, previewVideo: true });
    const dest = join(appDir, 'graphics', 'play', 'en-US', 'preview.mp4');
    expect(on.previewVideos).toEqual([dest]);
    expect(await readFile(dest, 'utf8')).toBe('video');
  });
});

describe('applyStudioDesign', () => {
  const enYaml = [
    '# reviewed by hand',
    'captions:',
    '  - id: home',
    '    headline: "Never miss a prayer"',
    "    subhead: 'Athan on time, every time'",
    '    locked: true',
    '  - id: qibla',
    '    headline: Find the qibla',
    '  - id: times',
    '    headline: Accurate times',
    '',
  ].join('\n');
  const arYaml = ['captions:', '  - id: home', '    headline: لا تفوتك صلاة', '  - id: qibla', '    headline: اتجاه القبلة', '  - id: times', '    headline: مواقيت دقيقة', ''].join('\n');
  const scenesYaml = [
    'scenes:',
    '  - id: home',
    '    flow: open-home',
    '    note: Home with prayer times',
    '  - id: qibla',
    '    flow: open-qibla',
    '    note: Qibla compass',
    '  - id: times',
    '    flow: open-times',
    '    note: Prayer times',
    '',
  ].join('\n');

  async function setup() {
    const appDir = await mkdtemp(join(tmpdir(), 'goldie-studio-'));
    await mkdir(join(appDir, 'screenshots', 'captions'), { recursive: true });
    await writeFile(join(appDir, 'screenshots', 'captions', 'en-US.yml'), enYaml);
    await writeFile(join(appDir, 'screenshots', 'captions', 'ar.yml'), arYaml);
    await writeFile(join(appDir, 'screenshots', 'scenes.yml'), scenesYaml);
    await writeFile(join(appDir, 'goldie.override.yml'), '# app tweaks\nheadlineColor: "#112233"\n');
    return appDir;
  }

  const design = {
    background: '#000000',
    fontFamily: 'Zain, sans-serif',
    frames: { 'iphone-6.9': '17-pro-blue' },
    copy: {
      home: { headline: { 'en-US': 'Studio rewrite of home' } },
      qibla: { headline: { 'en-US': 'Point to Makkah' }, subhead: { ar: 'بوصلة' } },
      ghost: { headline: { 'en-US': 'No such scene' } },
    },
    order: ['qibla', 'home'],
    template: '',
    layout: 'hero',
    screenOnly: true,
    sceneLayouts: { qibla: 'tilt' },
    futureKey: { keep: 1 },
  };

  it('keeps the locked home caption byte-identical, updates qibla and reports the skip', async () => {
    const appDir = await setup();
    const res = await applyStudioDesign({ appDir, kit, design, scenes, languages: ['en-US', 'ar'] });

    expect(res.skippedLocked).toEqual([{ lang: 'en-US', id: 'home' }]);
    const en = await readFile(join(appDir, 'screenshots', 'captions', 'en-US.yml'), 'utf8');
    expect(en).toBe(enYaml.replace('headline: Find the qibla', 'headline: Point to Makkah'));
    const ar = parse(await readFile(join(appDir, 'screenshots', 'captions', 'ar.yml'), 'utf8'));
    expect(ar.captions[1]).toEqual({ id: 'qibla', headline: 'اتجاه القبلة', subhead: 'بوصلة' });
  });

  it('writes order to scenes.yml, layout and theme keys to goldie.override.yml and the rest to goldie.design.json', async () => {
    const appDir = await setup();
    await applyStudioDesign({ appDir, kit, design, scenes, languages: ['en-US', 'ar'] });

    const sc = parse(await readFile(join(appDir, 'screenshots', 'scenes.yml'), 'utf8'));
    expect(sc.scenes.map((s: any) => s.id)).toEqual(['qibla', 'home', 'times']);
    expect(sc.scenes[0]).toEqual({ id: 'qibla', flow: 'open-qibla', note: 'Qibla compass' });

    const overrideText = await readFile(join(appDir, 'goldie.override.yml'), 'utf8');
    expect(overrideText).toContain('# app tweaks');
    expect(parse(overrideText)).toEqual({
      headlineColor: '#112233',
      background: '#000000',
      fontFamily: 'Zain, sans-serif',
      template: '',
      layout: 'hero',
      screenOnly: true,
      sceneLayouts: { qibla: 'tilt' },
    });

    expect(JSON.parse(await readFile(join(appDir, 'goldie.design.json'), 'utf8'))).toEqual({
      frames: { 'iphone-6.9': '17-pro-blue' },
      futureKey: { keep: 1 },
    });
  });

  it('leaves files alone when the design changes nothing', async () => {
    const appDir = await setup();
    const res = await applyStudioDesign({
      appDir,
      kit,
      design: { copy: { home: { headline: { 'en-US': 'Never miss a prayer' } } }, order: ['home', 'qibla', 'times'] },
      scenes,
      languages: ['en-US', 'ar'],
    });
    expect(res.skippedLocked).toEqual([]);
    expect(await readFile(join(appDir, 'screenshots', 'captions', 'en-US.yml'), 'utf8')).toBe(enYaml);
    expect(await readFile(join(appDir, 'screenshots', 'scenes.yml'), 'utf8')).toBe(scenesYaml);
    await expect(readFile(join(appDir, 'goldie.design.json'))).rejects.toThrow();
  });

  it('merges studio scene layouts into the override per scene id', async () => {
    const appDir = await setup();
    await writeFile(join(appDir, 'goldie.override.yml'), 'sceneLayouts:\n  qibla: tilt\n');
    const kitNow: BrandKit = { ...kit, goldie: { ...kit.goldie, sceneLayouts: { qibla: 'tilt' } } };
    await applyStudioDesign({ appDir, kit: kitNow, design: { sceneLayouts: { times: 'minimal' } }, scenes, languages: ['en-US'] });
    expect(parse(await readFile(join(appDir, 'goldie.override.yml'), 'utf8'))).toEqual({
      sceneLayouts: { qibla: 'tilt', times: 'minimal' },
    });
  });

  it('does not pin theme values the generated config already had', async () => {
    const appDir = await setup();
    const before = await readFile(join(appDir, 'goldie.override.yml'), 'utf8');
    await applyStudioDesign({
      appDir,
      kit,
      design: { background: '#F6F3EA', fontFamily: 'Zain', template: 'editorial', sceneLayouts: { qibla: 'hero' } },
      scenes,
      languages: ['en-US'],
    });
    expect(await readFile(join(appDir, 'goldie.override.yml'), 'utf8')).toBe(before);
  });

  it('skips and reports a subhead-only edit for a scene with no caption entry', async () => {
    const appDir = await setup();
    const arPath = join(appDir, 'screenshots', 'captions', 'ar.yml');
    const arNoTimes = arYaml.replace('  - id: times\n    headline: مواقيت دقيقة\n', '');
    await writeFile(arPath, arNoTimes);
    const res = await applyStudioDesign({
      appDir,
      kit,
      design: { copy: { times: { subhead: { ar: 'فقط عنوان فرعي' } } } },
      scenes,
      languages: ['en-US', 'ar'],
    });
    expect(res.skippedNoHeadline).toEqual([{ lang: 'ar', id: 'times' }]);
    expect(await readFile(arPath, 'utf8')).toBe(arNoTimes);
  });

  it('removes apps/<id>/goldie.design.json when nothing is left over', async () => {
    const appDir = await setup();
    await writeFile(join(appDir, 'goldie.design.json'), '{"frames":{"iphone-6.9":"17-pro-blue"}}\n');
    await applyStudioDesign({ appDir, kit, design: { layout: 'hero' }, scenes, languages: ['en-US'] });
    await expect(readFile(join(appDir, 'goldie.design.json'))).rejects.toThrow();
  });

  it('rejects a design that is not an object', async () => {
    const appDir = await setup();
    await expect(applyStudioDesign({ appDir, kit, design: [1], scenes, languages: ['en-US'] })).rejects.toThrow(/goldie.design.json/);
  });
});
