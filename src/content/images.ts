import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { safeSegment } from '../config/load.js';
import type { ImageType, Lang } from '../types.js';

export interface RepoImage {
  /** Absolute path. */
  path: string;
  sha256: string;
}
export type RepoImages = Record<Lang, Partial<Record<ImageType, RepoImage[]>>>;

const SINGLE: { type: ImageType; file: string }[] = [
  { type: 'icon', file: 'icon.png' },
  { type: 'featureGraphic', file: 'featureGraphic.png' },
];

const graphicsDir = (appDir: string) => join(appDir, 'graphics', 'play');
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

async function read(path: string): Promise<RepoImage | undefined> {
  try {
    return { path, sha256: createHash('sha256').update(await readFile(path)).digest('hex') };
  } catch (e) {
    if (missing(e)) return undefined;
    throw e;
  }
}

/** Whether the app has adopted store images: `graphics/play/` exists, even empty. */
export async function hasPlayGraphics(appDir: string): Promise<boolean> {
  try {
    return (await stat(graphicsDir(appDir))).isDirectory();
  } catch (e) {
    if (missing(e)) return false;
    throw e;
  }
}

export async function readRepoImages(appDir: string): Promise<RepoImages> {
  let langs: string[];
  try {
    const entries = await readdir(graphicsDir(appDir), { withFileTypes: true });
    langs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (e) {
    if (missing(e)) return {};
    throw e;
  }
  const out: RepoImages = {};
  for (const lang of langs) {
    const dir = join(graphicsDir(appDir), safeSegment('lang', lang));
    const images: Partial<Record<ImageType, RepoImage[]>> = {};
    for (const { type, file } of SINGLE) {
      const img = await read(join(dir, file));
      if (img) images[type] = [img];
    }
    try {
      const shotDir = join(dir, 'phoneScreenshots');
      const names = (await readdir(shotDir, { withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith('.png')).map((e) => e.name).sort();
      const shots: RepoImage[] = [];
      for (const n of names) shots.push((await read(join(shotDir, n)))!);
      if (shots.length) images.phoneScreenshots = shots;
    } catch (e) {
      if (!missing(e)) throw e;
    }
    out[lang] = images;
  }
  return out;
}

/** Only the given languages and image types: what storehub checks is all it may publish. */
export function selectImages(images: RepoImages, languages: Lang[], types: ImageType[]): RepoImages {
  const out: RepoImages = {};
  for (const lang of languages) {
    const have = images[lang];
    if (!have) continue;
    const picked: Partial<Record<ImageType, RepoImage[]>> = {};
    for (const t of types) if (have[t]?.length) picked[t] = have[t];
    out[lang] = picked;
  }
  return out;
}
