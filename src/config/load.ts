import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { AppConfig, HubConfig, Ledger, ReleaseFile } from './schema.js';

async function readYaml(path: string): Promise<unknown | undefined> {
  try {
    return parse(await readFile(path, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

async function writeYaml(path: string, data: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, stringify(data), 'utf8');
}

/** The exact YAML text of a release file; shared by writeRelease and the release lane's PR files. */
export function serializeRelease(r: ReleaseFile): string {
  return stringify(ReleaseFile.parse(r));
}

export function safeSegment(kind: string, value: string): string {
  if (!value || /[/\\]/.test(value) || value.includes('..')) throw new Error(`Invalid ${kind}: ${JSON.stringify(value)}`);
  return value;
}

const appDir = (hubDir: string, appId: string) => join(hubDir, 'apps', safeSegment('appId', appId));

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/);
  const pb = b.split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0';
    const y = pb[i] ?? '0';
    const nx = Number(x);
    const ny = Number(y);
    const c = Number.isNaN(nx) || Number.isNaN(ny) ? x.localeCompare(y) : nx - ny;
    if (c !== 0) return c;
  }
  return 0;
}

export async function loadHub(dir: string): Promise<{ config: HubConfig; dir: string }> {
  const raw = await readYaml(join(dir, 'storehub.yml'));
  if (raw === undefined) throw new Error(`storehub.yml not found in ${dir}`);
  return { config: HubConfig.parse(raw), dir };
}

export async function loadApp(hubDir: string, appId: string): Promise<AppConfig> {
  const raw = await readYaml(join(appDir(hubDir, appId), 'app.yml'));
  if (raw === undefined) throw new Error(`apps/${appId}/app.yml not found`);
  return AppConfig.parse(raw);
}

export async function listApps(hubDir: string): Promise<string[]> {
  try {
    const entries = await readdir(join(hubDir, 'apps'), { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

const ledgerPath = (hubDir: string, appId: string) => join(appDir(hubDir, appId), 'state', 'ledger.yml');

export async function readLedger(hubDir: string, appId: string): Promise<Ledger> {
  const raw = await readYaml(ledgerPath(hubDir, appId));
  return raw === undefined ? { builds: [] } : Ledger.parse(raw);
}

export async function writeLedger(hubDir: string, appId: string, l: Ledger): Promise<void> {
  await writeYaml(ledgerPath(hubDir, appId), Ledger.parse(l));
}

const releasePath = (hubDir: string, appId: string, version: string) =>
  join(appDir(hubDir, appId), 'releases', `${safeSegment('version', version)}.yml`);

export async function readRelease(hubDir: string, appId: string, version: string): Promise<ReleaseFile | null> {
  const raw = await readYaml(releasePath(hubDir, appId, version));
  return raw === undefined ? null : ReleaseFile.parse(raw);
}

export async function writeRelease(hubDir: string, appId: string, r: ReleaseFile): Promise<void> {
  const path = releasePath(hubDir, appId, r.version);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, serializeRelease(r), 'utf8');
}

export async function listReleases(hubDir: string, appId: string): Promise<ReleaseFile[]> {
  let files: string[];
  try {
    files = await readdir(join(appDir(hubDir, appId), 'releases'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const out: ReleaseFile[] = [];
  for (const f of files.filter((n) => n.endsWith('.yml')).sort()) {
    out.push(ReleaseFile.parse(await readYaml(join(appDir(hubDir, appId), 'releases', f))));
  }
  return out.sort((a, b) => compareVersions(a.version, b.version));
}
