import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ImageType } from '../../src/types.js';
import { makePng } from './png.js';

export type ImageSet = Partial<Record<ImageType, Buffer[]>>;

/** A valid Play image set: `shots` distinct phone screenshots, a feature graphic and an icon. */
export async function validImages(shots = 2): Promise<Required<ImageSet>> {
  const phoneScreenshots: Buffer[] = [];
  for (let i = 0; i < shots; i++) phoneScreenshots.push(await makePng(320 + i * 10, 640 + i * 20));
  return { phoneScreenshots, featureGraphic: [await makePng(1024, 500)], icon: [await makePng(512, 512)] };
}

/** Writes `set` under `apps/<id>/graphics/play/<lang>/` with the hub's file names. */
export async function writeImages(appDir: string, lang: string, set: ImageSet): Promise<void> {
  const dir = join(appDir, 'graphics', 'play', lang);
  await mkdir(dir, { recursive: true });
  if (set.icon?.[0]) await writeFile(join(dir, 'icon.png'), set.icon[0]);
  if (set.featureGraphic?.[0]) await writeFile(join(dir, 'featureGraphic.png'), set.featureGraphic[0]);
  if (set.phoneScreenshots) {
    await mkdir(join(dir, 'phoneScreenshots'), { recursive: true });
    for (const [i, b] of set.phoneScreenshots.entries()) {
      await writeFile(join(dir, 'phoneScreenshots', `${String(i + 1).padStart(2, '0')}.png`), b);
    }
  }
}

/** The fake's initial live images for one language, from the same bytes. */
export const liveImages = (set: ImageSet) =>
  Object.fromEntries(Object.entries(set).map(([t, list]) => [t, (list ?? []).map((bytes) => ({ bytes }))]));
