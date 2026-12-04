import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';

const PathsFile = z.object({ apps: z.record(z.string(), z.string()).default({}) });

const configDir = () => process.env.STOREHUB_CONFIG_DIR || join(homedir(), '.config', 'storehub');

/** The local checkout of an app: the flag, else `paths.yml` in the storehub config dir. */
export async function resolveAppRepo(appId: string, flag?: string): Promise<string> {
  if (flag) return flag;
  let text: string | undefined;
  try {
    text = await readFile(join(configDir(), 'paths.yml'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const found = text === undefined ? undefined : PathsFile.parse(parse(text) ?? {}).apps[appId];
  if (!found) {
    throw new Error(`No local path for ${appId}. Pass --app-repo <path> or add it to ~/.config/storehub/paths.yml.`);
  }
  return found;
}

/** Remembers where an app is checked out, keeping the other apps in `paths.yml`. */
export async function recordAppRepo(appId: string, absPath: string): Promise<void> {
  const file = join(configDir(), 'paths.yml');
  let apps: Record<string, string> = {};
  try {
    apps = PathsFile.parse(parse(await readFile(file, 'utf8')) ?? {}).apps;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  await mkdir(configDir(), { recursive: true });
  await writeFile(file, stringify({ apps: { ...apps, [appId]: absPath } }));
}
