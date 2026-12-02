import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPlayClient } from '../../src/play/client.js';
import type { PlayLiveState } from '../../src/types.js';
import { cliHarness } from '../helpers/cli.js';
import { createFakePlay, type FakePlayOpts } from '../helpers/fake-play.js';

const KEY = JSON.stringify({ client_email: 'bot@p.iam.gserviceaccount.com', private_key: 'SECRET-KEY-MATERIAL' });
const LIVE: PlayLiveState = { details: { defaultLanguage: 'en-US' }, listings: {}, tracks: { internal: [] } };

async function setup(failOn?: FakePlayOpts['failOn']) {
  const keyDir = await mkdtemp(join(tmpdir(), 'storehub-key-'));
  const keyPath = join(keyDir, 'key.json');
  await writeFile(keyPath, KEY);
  const fake = createFakePlay(LIVE, failOn ? { failOn } : {});
  const stored: [string, string][] = [];
  const keys: (string | undefined)[] = [];
  const h = await cliHarness({
    deps: {
      storeSecret: async (n, v) => void stored.push([n, v]),
      playClient: async (packageName, keyJson) => {
        keys.push(keyJson);
        return createPlayClient({ serviceAccountJson: keyJson ?? '', packageName, fetch: fake.fetch, getAccessToken: async () => 't' });
      },
    },
  });
  return { h, fake, stored, keys, keyPath };
}

describe('storehub connect play', () => {
  it('checks every permission with real calls, discards the edit and stores the key', async () => {
    const s = await setup();
    const r = await s.h.run('connect', 'play', '--app', 'muazzin', '--key', s.keyPath);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout.match(/✓/g)).toHaveLength(6);
    expect(s.keys).toEqual([KEY]);
    expect(s.fake.calls.map((c) => `${c.method} ${c.path.replace(/edit-\d+/, 'E')}`)).toEqual([
      'POST /edits', 'GET /edits/E/details', 'GET /edits/E/listings', 'GET /edits/E/tracks/internal', 'POST /edits/E:validate', 'DELETE /edits/E',
    ]);
    expect(s.fake.editsCommitted).toBe(0);
    expect(s.stored).toEqual([['play-key', KEY]]);
    expect(r.stdout).not.toContain('SECRET-KEY-MATERIAL');
    expect(s.h.runs).toHaveLength(0);
  });

  it('reports the failing endpoint and status, still deletes the edit, stores nothing and exits 1', async () => {
    const s = await setup((req) => (req.path.endsWith('/listings') ? { status: 403 } : undefined));
    const r = await s.h.run('connect', 'play', '--app', 'muazzin', '--key', s.keyPath);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/✗ .*listings.*403/);
    expect(s.fake.editsDeleted).toBe(1);
    expect(s.stored).toEqual([]);
  });

  it('--set-github-secret pipes the key to gh secret set on the hub repo', async () => {
    const s = await setup();
    const r = await s.h.run('connect', 'play', '--app', 'muazzin', '--key', s.keyPath, '--set-github-secret');
    expect(r.code).toBe(0);
    expect(s.h.runs).toEqual([{ cmd: 'gh', args: ['secret', 'set', 'STOREHUB_PLAY_KEY', '--repo', 'bisicos/store-hub'], cwd: s.h.hubDir, input: KEY }]);
    expect(r.stdout).not.toContain('SECRET-KEY-MATERIAL');
  });

  it('warns when the key file is inside the hub repo', async () => {
    const s = await setup();
    await writeFile(join(s.h.hubDir, 'key.json'), KEY);
    const r = await s.h.run('connect', 'play', '--app', 'muazzin', '--key', 'key.json');
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('Key file is inside the hub repo; keep it out of git.');
  });

  it('--json prints the checks', async () => {
    const s = await setup();
    const r = await s.h.run('--json', 'connect', 'play', '--app', 'muazzin', '--key', s.keyPath);
    const j = JSON.parse(r.stdout) as { ok: boolean; checks: { name: string; ok: boolean }[] };
    expect(j.ok).toBe(true);
    expect(j.checks).toHaveLength(6);
  });

  it('rejects a file that is not a service account key without echoing it', async () => {
    const s = await setup();
    await writeFile(s.keyPath, 'not json SECRET-KEY-MATERIAL');
    const r = await s.h.run('connect', 'play', '--app', 'muazzin', '--key', s.keyPath);
    expect(r.code).toBe(1);
    expect(r.stderr + r.stdout).not.toContain('SECRET-KEY-MATERIAL');
  });
});
