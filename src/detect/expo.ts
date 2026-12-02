import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface ExpoApp {
  name: string;
  slug: string;
  version: string;
  androidPackage?: string;
  iosBundleId?: string;
  owner?: string;
}

const exists = (p: string) => access(p).then(() => true, () => false);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

export async function detectExpoApp(dir: string): Promise<ExpoApp> {
  let text: string;
  try {
    text = await readFile(join(dir, 'app.json'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    for (const f of ['app.config.ts', 'app.config.js', 'app.config.mjs', 'app.config.cjs']) {
      if (await exists(join(dir, f))) throw new Error('app.config.ts is not supported yet; add app.json');
    }
    throw new Error(`Not an Expo app: no app.json in ${dir}`);
  }
  const expo = (JSON.parse(text) as { expo?: Record<string, unknown> }).expo;
  if (!expo || typeof expo !== 'object') throw new Error(`Not an Expo app: app.json in ${dir} has no expo key`);
  const name = str(expo.name);
  const slug = str(expo.slug);
  const version = str(expo.version);
  if (!name || !slug || !version) throw new Error('app.json expo.name, expo.slug and expo.version are required');
  const android = (expo.android ?? {}) as Record<string, unknown>;
  const ios = (expo.ios ?? {}) as Record<string, unknown>;
  const androidPackage = str(android.package);
  const iosBundleId = str(ios.bundleIdentifier);
  const owner = str(expo.owner);
  return {
    name, slug, version,
    ...(androidPackage ? { androidPackage } : {}),
    ...(iosBundleId ? { iosBundleId } : {}),
    ...(owner ? { owner } : {}),
  };
}
