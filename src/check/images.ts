import { stat } from 'node:fs/promises';
import { relative } from 'node:path';
import sharp, { type Metadata } from 'sharp';
import { hasPlayGraphics, readRepoImages, type RepoImage } from '../content/images.js';
import { PLAY_SPEC } from '../specs/play.js';
import type { ImageType, Issue, Lang } from '../types.js';

export interface ImageCheckOptions {
  languages: Lang[];
  defaultLanguage: Lang;
  enabled: ImageType[];
}

const R = PLAY_SPEC.images;
const err = (code: string, type: ImageType, lang: Lang, message: string): Issue => ({
  level: 'error',
  code,
  field: `images.${type}`,
  lang,
  message,
});

async function checkOne(appDir: string, type: ImageType, lang: Lang, img: RepoImage): Promise<Issue[]> {
  const name = relative(appDir, img.path).split('\\').join('/');
  const bad = (code: string, msg: string) => err(code, type, lang, `${name}: ${msg}`);
  let meta: Metadata;
  let bytes: number;
  try {
    bytes = (await stat(img.path)).size;
    meta = await sharp(img.path).metadata();
  } catch {
    return [bad('image-format', 'cannot be read as an image')];
  }
  const { format, width, height, hasAlpha } = meta;
  if (!format || !width || !height) return [bad('image-format', 'cannot be read as an image')];

  const issues: Issue[] = [];
  const allowed =
    type === 'icon' ? R.iconFormats.value : type === 'featureGraphic' ? R.featureGraphicFormats.value : R.screenshotFormats.value;
  if (!allowed.includes(format)) {
    issues.push(bad('image-format', `is ${format}, must be ${allowed.join(' or ')}`));
  }

  if (type === 'icon' || type === 'featureGraphic') {
    const want = type === 'icon' ? R.iconSize.value : R.featureGraphicSize.value;
    if (width !== want.width || height !== want.height) {
      issues.push(bad('image-size', `is ${width}x${height}, must be ${want.width}x${want.height}`));
    }
  } else {
    const { min, max } = R.screenshotSide.value;
    const short = Math.min(width, height);
    const long = Math.max(width, height);
    if (short < min || long > max) {
      issues.push(bad('image-size', `is ${width}x${height}, each side must be ${min}-${max} px`));
    } else if (long / short > R.screenshotMaxRatio.value) {
      issues.push(bad('image-size', `is ${width}x${height}, longest side must be at most ${R.screenshotMaxRatio.value}x the shortest`));
    }
  }

  if (type === 'featureGraphic' && hasAlpha && !R.featureGraphicAlpha.value) {
    issues.push(bad('image-alpha', 'has an alpha channel, which Play does not allow on the feature graphic'));
  }

  const maxBytes = type === 'icon' ? R.iconMaxKb.value * 1024 : type === 'phoneScreenshots' ? R.screenshotMaxMb.value * 1024 * 1024 : undefined;
  if (maxBytes !== undefined && bytes > maxBytes) {
    issues.push(bad('image-file-size', `is ${Math.ceil(bytes / 1024)} KB, limit is ${Math.round(maxBytes / 1024)} KB`));
  }
  return issues;
}

const IMAGES_NOT_SET_UP: Issue = {
  level: 'warning',
  code: 'images-not-set-up',
  field: 'images',
  message: 'No store images in the hub yet; images are left as they are on Play.',
};

const imagePath = (lang: Lang, type: ImageType) =>
  `graphics/play/${lang}/${type === 'phoneScreenshots' ? 'phoneScreenshots' : `${type}.png`}`;

/**
 * An app with no `graphics/play/` folder has not adopted store images: one warning, no rules. Once the
 * folder exists the default language needs every enabled type.
 */
export async function checkPlayImages(appDir: string, o: ImageCheckOptions): Promise<Issue[]> {
  if (!(await hasPlayGraphics(appDir))) return [{ ...IMAGES_NOT_SET_UP }];
  const repo = await readRepoImages(appDir);
  const issues: Issue[] = [];
  for (const [lang, have] of Object.entries(repo)) {
    const types = Object.keys(have) as ImageType[];
    if (!o.languages.includes(lang)) {
      if (types.length) {
        issues.push({ level: 'warning', code: 'images-ignored', field: 'images', lang,
          message: `graphics/play/${lang} is ignored: ${lang} is not one of the app languages` });
      }
      continue;
    }
    for (const type of types.filter((t) => !o.enabled.includes(t))) {
      issues.push({ level: 'warning', code: 'images-ignored', field: `images.${type}`, lang,
        message: `${imagePath(lang, type)} is ignored: ${type} is disabled for this app` });
    }
  }
  for (const lang of o.languages) {
    const have = repo[lang] ?? {};
    for (const type of o.enabled) {
      const imgs = have[type] ?? [];
      if (imgs.length === 0) {
        if (lang === o.defaultLanguage) {
          issues.push(err('image-missing', type, lang, `the default language ${lang} has no ${type} image`));
        }
        continue;
      }
      if (type === 'phoneScreenshots') {
        const { min, max } = R.screenshotCount.value;
        if (imgs.length < min || imgs.length > max) {
          issues.push(err('image-count', type, lang, `${imgs.length} phone screenshots, Play needs ${min}-${max}`));
        }
      }
      for (const img of imgs) issues.push(...(await checkOne(appDir, type, lang, img)));
    }
  }
  return issues;
}
