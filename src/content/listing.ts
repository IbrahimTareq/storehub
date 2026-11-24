import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { safeSegment } from '../config/load.js';
import type { PlayListing, PlayListings } from '../types.js';

const FILES = {
  title: 'title.txt',
  shortDescription: 'short_description.txt',
  fullDescription: 'full_description.txt',
} as const satisfies Record<keyof PlayListing, string>;

const playDir = (appDir: string) => join(appDir, 'listing', 'play');
const stripOneNewline = (s: string) => s.replace(/\r?\n$/, '');

export async function readPlayListings(appDir: string): Promise<PlayListings> {
  let langs: string[];
  try {
    const entries = await readdir(playDir(appDir), { withFileTypes: true });
    langs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }
  const out: PlayListings = {};
  for (const lang of langs) {
    const dir = join(playDir(appDir), safeSegment('lang', lang));
    const listing = {} as PlayListing;
    for (const [key, file] of Object.entries(FILES) as [keyof PlayListing, string][]) {
      try {
        listing[key] = stripOneNewline(await readFile(join(dir, file), 'utf8'));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`listing/play/${lang}/${file} is missing`);
        throw e;
      }
    }
    out[lang] = listing;
  }
  return out;
}

export async function writePlayListings(appDir: string, l: PlayListings): Promise<void> {
  for (const [lang, listing] of Object.entries(l)) {
    const dir = join(playDir(appDir), safeSegment('lang', lang));
    await mkdir(dir, { recursive: true });
    for (const [key, file] of Object.entries(FILES) as [keyof PlayListing, string][]) {
      await writeFile(join(dir, file), `${listing[key]}\n`, 'utf8');
    }
  }
}
