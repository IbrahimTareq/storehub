import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkPlayImages } from '../../src/check/images.js';
import { readRepoImages } from '../../src/content/images.js';
import { makePng } from '../helpers/png.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'storehub-img-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const put = async (lang: string, rel: string, data: Buffer) => {
  const file = join(dir, 'graphics', 'play', lang, rel);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, data);
};
const shots = async (lang: string, n: number, w = 1080, h = 1920) => {
  for (let i = 1; i <= n; i++) await put(lang, `phoneScreenshots/${String(i).padStart(2, '0')}.png`, await makePng(w, h));
};
const ALL = ['phoneScreenshots', 'featureGraphic', 'icon'] as const;
const run = (languages = ['en-US'], enabled: (typeof ALL)[number][] = [...ALL]) =>
  checkPlayImages(dir, { languages, defaultLanguage: 'en-US', enabled });
const full = async (lang: string) => {
  await put(lang, 'icon.png', await makePng(512, 512, { alpha: true }));
  await put(lang, 'featureGraphic.png', await makePng(1024, 500));
  await shots(lang, 2);
};

describe('checkPlayImages', () => {
  it('is clean for a valid set', async () => {
    await full('en-US');
    expect(await run()).toEqual([]);
  });

  it('flags alpha on a feature graphic', async () => {
    await full('en-US');
    await put('en-US', 'featureGraphic.png', await makePng(1024, 500, { alpha: true }));
    const issues = await run();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ level: 'error', code: 'image-alpha', field: 'images.featureGraphic', lang: 'en-US' });
    expect(issues[0]!.message).toContain('graphics/play/en-US/featureGraphic.png');
    expect(issues[0]!.message).not.toContain(dir);
  });

  it('allows alpha on a 512x512 icon', async () => {
    await full('en-US');
    expect(await run()).toEqual([]);
  });

  it('flags a wrong icon size', async () => {
    await full('en-US');
    await put('en-US', 'icon.png', await makePng(256, 256));
    expect(await run()).toMatchObject([{ code: 'image-size', field: 'images.icon' }]);
  });

  it('flags a wrong feature graphic size', async () => {
    await full('en-US');
    await put('en-US', 'featureGraphic.png', await makePng(1000, 500));
    expect(await run()).toMatchObject([{ code: 'image-size', field: 'images.featureGraphic' }]);
  });

  it('accepts a JPEG feature graphic', async () => {
    await full('en-US');
    await put('en-US', 'featureGraphic.png', await makePng(1024, 500, { format: 'jpeg' }));
    expect(await run()).toEqual([]);
  });

  it('flags a JPEG icon', async () => {
    await full('en-US');
    await put('en-US', 'icon.png', await makePng(512, 512, { format: 'jpeg' }));
    expect(await run()).toMatchObject([{ code: 'image-format', field: 'images.icon' }]);
  });

  it('flags one screenshot', async () => {
    await full('en-US');
    await rm(join(dir, 'graphics/play/en-US/phoneScreenshots/02.png'));
    expect(await run()).toMatchObject([{ code: 'image-count', field: 'images.phoneScreenshots' }]);
  });

  it('flags nine screenshots', async () => {
    await full('en-US');
    await shots('en-US', 9);
    expect(await run()).toMatchObject([{ code: 'image-count', field: 'images.phoneScreenshots' }]);
  });

  it('accepts eight screenshots', async () => {
    await full('en-US');
    await shots('en-US', 8);
    expect(await run()).toEqual([]);
  });

  it('flags a screenshot taller than 2.3x its width', async () => {
    await full('en-US');
    await put('en-US', 'phoneScreenshots/01.png', await makePng(1080, 3000));
    const issues = await run();
    expect(issues).toMatchObject([{ code: 'image-size', field: 'images.phoneScreenshots' }]);
    expect(issues[0]!.message).toContain('phoneScreenshots/01.png');
  });

  it('flags a screenshot side under 320', async () => {
    await full('en-US');
    await put('en-US', 'phoneScreenshots/01.png', await makePng(300, 600));
    expect(await run()).toMatchObject([{ code: 'image-size' }]);
  });

  it('flags an oversize icon file', async () => {
    await full('en-US');
    // Noise defeats PNG compression, so a 512x512 RGBA image exceeds 1024 KB.
    const sharp = (await import('sharp')).default;
    const raw = Buffer.alloc(512 * 512 * 4);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
    const big = await sharp(raw, { raw: { width: 512, height: 512, channels: 4 } }).png({ compressionLevel: 0 }).toBuffer();
    expect(big.length).toBeGreaterThan(1024 * 1024);
    await put('en-US', 'icon.png', big);
    expect(await run()).toMatchObject([{ code: 'image-file-size', field: 'images.icon' }]);
  });

  it('reports image-missing for a default-language type with no file', async () => {
    await put('en-US', 'icon.png', await makePng(512, 512));
    await shots('en-US', 2);
    const issues = await run();
    expect(issues).toMatchObject([{ level: 'error', code: 'image-missing', field: 'images.featureGraphic', lang: 'en-US' }]);
  });

  it('does not require disabled types', async () => {
    await put('en-US', 'icon.png', await makePng(512, 512));
    expect(await run(['en-US'], ['icon'])).toEqual([]);
  });

  it('does not require types in a non-default language', async () => {
    await full('en-US');
    await put('ar', 'icon.png', await makePng(512, 512));
    expect(await run(['en-US', 'ar'])).toEqual([]);
  });

  it('reports image-format with the file name for a corrupt image instead of throwing', async () => {
    await full('en-US');
    await put('en-US', 'featureGraphic.png', Buffer.from('not an image'));
    const issues = await run();
    expect(issues).toMatchObject([{ code: 'image-format', field: 'images.featureGraphic', lang: 'en-US' }]);
    expect(issues[0]!.message).toContain('featureGraphic.png');
  });
});

describe('checkPlayImages before visuals are set up', () => {
  const NOT_SET_UP = {
    level: 'warning', code: 'images-not-set-up', field: 'images', message: 'No store images in the hub yet; images are left as they are on Play.',
  };

  it('gives only the not-set-up warning when graphics/play does not exist', async () => {
    expect(await run()).toEqual([NOT_SET_UP]);
  });

  it('applies the full rules as soon as graphics/play exists, even empty', async () => {
    await mkdir(join(dir, 'graphics', 'play'), { recursive: true });
    expect((await run()).map((i) => i.code)).toEqual(['image-missing', 'image-missing', 'image-missing']);
  });

  it('still refuses a default language with only screenshots', async () => {
    await shots('en-US', 2);
    const issues = await run();
    expect(issues.filter((i) => i.level === 'error').map((i) => i.field)).toEqual(['images.featureGraphic', 'images.icon']);
  });
});

describe('checkPlayImages ignored images', () => {
  it('warns about a language folder outside the configured languages', async () => {
    await full('en-US');
    await put('ar', 'icon.png', await makePng(512, 512));
    expect(await run()).toEqual([
      { level: 'warning', code: 'images-ignored', field: 'images', lang: 'ar', message: 'graphics/play/ar is ignored: ar is not one of the app languages' },
    ]);
  });

  it('warns about images of a disabled type, naming the path', async () => {
    await full('en-US');
    expect(await run(['en-US'], ['phoneScreenshots', 'icon'])).toEqual([
      {
        level: 'warning', code: 'images-ignored', field: 'images.featureGraphic', lang: 'en-US',
        message: 'graphics/play/en-US/featureGraphic.png is ignored: featureGraphic is disabled for this app',
      },
    ]);
  });
});

describe('readRepoImages', () => {
  it('returns {} when graphics/play is missing', async () => {
    expect(await readRepoImages(dir)).toEqual({});
  });

  it('returns absolute paths, sha256 of the bytes and screenshots sorted by name', async () => {
    const icon = await makePng(512, 512);
    await put('en-US', 'icon.png', icon);
    for (const n of ['10', '02', '01']) await put('en-US', `phoneScreenshots/${n}.png`, await makePng(400, 800 + Number(n)));
    const got = await readRepoImages(dir);
    expect(got['en-US']!.icon).toEqual([
      { path: join(dir, 'graphics/play/en-US/icon.png'), sha256: createHash('sha256').update(icon).digest('hex') },
    ]);
    expect(got['en-US']!.phoneScreenshots!.map((i) => i.path.split('/').pop())).toEqual(['01.png', '02.png', '10.png']);
    expect(got['en-US']!.featureGraphic).toBeUndefined();
  });
});
