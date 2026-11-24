import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compareVersions, safeSegment } from '../config/load.js';
import type { ReleaseNotes } from '../types.js';

const notesDir = (appDir: string, version: string) => join(appDir, 'notes', safeSegment('version', version));

export async function readNotes(appDir: string, version: string): Promise<ReleaseNotes> {
  const dir = notesDir(appDir, version);
  let files: string[];
  try {
    files = await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }
  const out: ReleaseNotes = {};
  for (const f of files.filter((n) => n.endsWith('.txt')).sort()) {
    const lang = f.slice(0, -'.txt'.length);
    out[lang] = (await readFile(join(dir, f), 'utf8')).replace(/\r?\n$/, '');
  }
  return out;
}

export async function writeNotes(appDir: string, version: string, notes: ReleaseNotes): Promise<void> {
  const dir = notesDir(appDir, version);
  await mkdir(dir, { recursive: true });
  for (const [lang, text] of Object.entries(notes)) {
    await writeFile(join(dir, `${safeSegment('lang', lang)}.txt`), `${text}\n`, 'utf8');
  }
}

export async function listNoteVersions(appDir: string): Promise<string[]> {
  try {
    const entries = await readdir(join(appDir, 'notes'), { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort(compareVersions);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
