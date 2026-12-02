import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadApp } from '../../src/config/load.js';
import { createPlayClient } from '../../src/play/client.js';
import { cliHarness, copyFixture } from '../helpers/cli.js';
import { createFakePlay } from '../helpers/fake-play.js';

const KEY = JSON.stringify({ client_email: 'bot@p.iam.gserviceaccount.com', private_key: 'SECRET-KEY-MATERIAL' });

describe('onboarding: init -> add --key -> connect', () => {
  it('works on an empty hub with the key used, not stored, by add', async () => {
    const hubDir = await mkdtemp(join(tmpdir(), 'storehub-onboard-'));
    const keyPath = join(await mkdtemp(join(tmpdir(), 'storehub-key-')), 'key.json');
    await writeFile(keyPath, KEY);
    const appDir = await copyFixture('app');
    const fake = createFakePlay({
      details: { defaultLanguage: 'en-US' },
      listings: { 'en-US': { title: 'Muazzin', shortDescription: 'Prayer times.', fullDescription: 'Full.' } },
      tracks: { internal: [] },
    });
    const keys: (string | undefined)[] = [];
    const stored: string[] = [];
    const h = await cliHarness({
      hubDir,
      answers: ['Bisicos', 'Calm and plain.', 'guaranteed'],
      deps: {
        storeSecret: async (n) => void stored.push(n),
        playClient: async (packageName, keyJson) => {
          keys.push(keyJson);
          return createPlayClient({ serviceAccountJson: keyJson ?? '', packageName, fetch: fake.fetch, getAccessToken: async () => 't' });
        },
      },
    });

    const init = await h.run('init', '.', '--repo', 'bisicos/store-hub');
    expect(init.code).toBe(0);
    expect(init.stdout).toMatch(/storehub add <app-repo-path> --key[\s\S]*storehub connect play --app <id> --key .* --set-github-secret/);

    const add = await h.run('add', appDir, '--repo', 'bisicos/muazzin', '--key', keyPath);
    expect(add.stderr).toBe('');
    expect(add.code).toBe(0);
    expect(keys).toEqual([KEY]);
    expect(stored).toEqual([]);
    expect((await loadApp(hubDir, 'muazzin')).stores.play.packageName).toBe('com.muazzin.app');
    expect(await readFile(join(hubDir, 'apps/muazzin/listing/play/en-US/title.txt'), 'utf8')).toBe('Muazzin\n');

    const connect = await h.run('connect', 'play', '--app', 'muazzin', '--key', keyPath, '--set-github-secret');
    expect(connect.code).toBe(0);
    expect(stored).toEqual(['play-key']);
    expect(h.runs.find((c) => c.cmd === 'gh' && c.args[0] === 'secret')).toMatchObject({
      args: ['secret', 'set', 'STOREHUB_PLAY_KEY', '--repo', 'bisicos/store-hub'], input: KEY,
    });
    expect(fake.editsCommitted).toBe(0);
    for (const r of [init, add, connect]) expect(r.stdout).not.toContain('SECRET-KEY-MATERIAL');
  });
});
