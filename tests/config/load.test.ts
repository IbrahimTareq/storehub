import { describe, expect, it } from 'vitest';
import { mkdtemp, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listApps, listReleases, loadApp, loadHub, readLedger, readRelease, writeLedger, writeRelease } from '../../src/config/load.js';
import type { ReleaseFile } from '../../src/config/schema.js';

const fixture = fileURLToPath(new URL('../fixtures/hub', import.meta.url));
const tmpHub = async () => {
  const d = await mkdtemp(join(tmpdir(), 'hub-'));
  await cp(fixture, d, { recursive: true });
  return d;
};

describe('load', () => {
  it('loads hub and app', async () => {
    expect((await loadHub(fixture)).config.hubRepo).toBe('bisicos/store-hub');
    expect((await loadApp(fixture, 'muazzin')).stores.play.packageName).toBe('com.muazzin.app');
  });
  it('listApps returns the app ids', async () => {
    expect(await listApps(fixture)).toEqual(['muazzin']);
  });
  it('readLedger on a missing file is empty', async () => {
    expect(await readLedger(fixture, 'muazzin')).toEqual({ builds: [] });
  });
  it('ledger round trips', async () => {
    const d = await tmpHub();
    const l = { builds: [{ app: 'muazzin', platform: 'android' as const, version: '1.0.0', buildNumber: '3', commitSha: 'abc', tracks: [{ track: 'internal', at: '2026-01-01T00:00:00Z' }], receivedAt: '2026-01-01T00:00:00Z' }] };
    await writeLedger(d, 'muazzin', l);
    expect(await readLedger(d, 'muazzin')).toEqual(l);
  });
  it('release round trips and lists', async () => {
    const d = await tmpHub();
    const r: ReleaseFile = { version: '1.0.0', buildNumber: '3', commitSha: 'abc', status: 'pending', rollout: { steps: [10, 50, 100], currentIndex: 0 }, createdAt: '2026-01-01T00:00:00Z' };
    expect(await readRelease(d, 'muazzin', '1.0.0')).toBeNull();
    await writeRelease(d, 'muazzin', r);
    expect(await readRelease(d, 'muazzin', '1.0.0')).toEqual(r);
    expect(await listReleases(d, 'muazzin')).toEqual([r]);
  });
  it('listReleases is empty when there is no releases dir', async () => {
    expect(await listReleases(fixture, 'muazzin')).toEqual([]);
  });
});
