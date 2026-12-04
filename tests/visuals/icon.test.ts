import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { makePlayIcon } from '../../src/visuals/icon.js';
import { makePng } from '../helpers/png.js';

describe('makePlayIcon', () => {
  it('resizes a 1024 source to a 512x512 PNG, creating folders', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'icon-'));
    await writeFile(join(dir, 'src.png'), await makePng(1024, 1024));
    await makePlayIcon(join(dir, 'src.png'), join(dir, 'x/y/icon.png'));
    const m = await sharp(join(dir, 'x/y/icon.png')).metadata();
    expect([m.width, m.height, m.format]).toEqual([512, 512, 'png']);
  });

  it('refuses a source under 512x512', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'icon-'));
    await writeFile(join(dir, 'src.png'), await makePng(256, 256));
    await expect(makePlayIcon(join(dir, 'src.png'), join(dir, 'icon.png'))).rejects.toThrow(
      'Icon source must be at least 512×512 (got 256×256).',
    );
  });
});
