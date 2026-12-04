import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import sharp from 'sharp';

/** The 512×512 Play icon from the app's own icon. */
export async function makePlayIcon(srcPath: string, outPath: string): Promise<void> {
  const { width = 0, height = 0 } = await sharp(srcPath).metadata();
  if (width < 512 || height < 512) throw new Error(`Icon source must be at least 512×512 (got ${width}×${height}).`);
  await mkdir(dirname(outPath), { recursive: true });
  await sharp(srcPath).resize(512, 512).png().toFile(outPath);
}
