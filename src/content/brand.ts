import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface Brand { raw: string; neverSay: string[] }

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

function neverSayItems(text: string): string[] {
  const items: string[] = [];
  let inSection = false;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      inSection = heading[1]!.trim().toLowerCase() === 'never say';
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.+?)\s*$/.exec(line);
    if (inSection && bullet) items.push(bullet[1]!.toLowerCase());
  }
  return items;
}

export async function readBrand(hubDir: string, appDir?: string): Promise<Brand> {
  const texts: string[] = [];
  const base = await readOptional(join(hubDir, 'brand', 'brand.md'));
  if (base !== undefined) texts.push(base);
  if (appDir) {
    const override = await readOptional(join(appDir, 'brand.override.md'));
    if (override !== undefined) texts.push(override);
  }
  return { raw: texts.join('\n\n'), neverSay: [...new Set(texts.flatMap(neverSayItems))] };
}
