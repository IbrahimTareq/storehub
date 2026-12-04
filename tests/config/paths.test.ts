import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAppRepo } from '../../src/config/paths.js';

const saved = process.env.STOREHUB_CONFIG_DIR;
afterEach(() => {
  if (saved === undefined) delete process.env.STOREHUB_CONFIG_DIR;
  else process.env.STOREHUB_CONFIG_DIR = saved;
});

describe('resolveAppRepo', () => {
  it('prefers the flag', async () => {
    expect(await resolveAppRepo('muazzin', '/flag/path')).toBe('/flag/path');
  });

  it('reads paths.yml from STOREHUB_CONFIG_DIR', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cfg-'));
    await writeFile(join(dir, 'paths.yml'), 'apps:\n  muazzin: /code/muazzin\n');
    process.env.STOREHUB_CONFIG_DIR = dir;
    expect(await resolveAppRepo('muazzin')).toBe('/code/muazzin');
  });

  it('throws the exact message when nothing is configured', async () => {
    process.env.STOREHUB_CONFIG_DIR = await mkdtemp(join(tmpdir(), 'cfg-'));
    await expect(resolveAppRepo('muazzin')).rejects.toThrow(
      'No local path for muazzin. Pass --app-repo <path> or add it to ~/.config/storehub/paths.yml.',
    );
  });

  it('throws when the app is not listed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cfg-'));
    await writeFile(join(dir, 'paths.yml'), 'apps:\n  other: /x\n');
    process.env.STOREHUB_CONFIG_DIR = dir;
    await expect(resolveAppRepo('muazzin')).rejects.toThrow('No local path for muazzin.');
  });
});
