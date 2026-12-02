import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectExpoApp } from '../../src/detect/expo.js';
import { copyFixture } from '../helpers/cli.js';

describe('detectExpoApp', () => {
  it("reads muazzin's app.json", async () => {
    const dir = await copyFixture('app');
    expect(await detectExpoApp(dir)).toEqual({
      name: 'Muazzin',
      slug: 'muazzin',
      version: '1.0.0',
      androidPackage: 'com.muazzin.app',
      iosBundleId: 'com.muazzin.app',
      owner: 'bisicos',
    });
  });

  it('throws when app.json has no expo key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'storehub-app-'));
    await writeFile(join(dir, 'app.json'), '{"name":"x"}');
    await expect(detectExpoApp(dir)).rejects.toThrow('Not an Expo app');
  });

  it('throws when there is no app.json at all', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'storehub-app-'));
    await expect(detectExpoApp(dir)).rejects.toThrow('Not an Expo app');
  });

  it('refuses app.config.ts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'storehub-app-'));
    await writeFile(join(dir, 'app.config.ts'), 'export default {}');
    await expect(detectExpoApp(dir)).rejects.toThrow('app.config.ts is not supported yet; add app.json');
  });
});
