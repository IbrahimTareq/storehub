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

/** Relative path (forward slashes, from the app dir) to file content for every language's notes. */
export function serializeNotes(version: string, notes: ReleaseNotes): Record<string, string> {
  const v = safeSegment('version', version);
  return Object.fromEntries(Object.entries(notes).map(([lang, text]) => [`notes/${v}/${safeSegment('lang', lang)}.txt`, `${text}\n`]));
}

export async function writeNotes(appDir: string, version: string, notes: ReleaseNotes): Promise<void> {
  await mkdir(notesDir(appDir, version), { recursive: true });
  for (const [rel, content] of Object.entries(serializeNotes(version, notes))) {
    await writeFile(join(appDir, rel), content, 'utf8');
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
