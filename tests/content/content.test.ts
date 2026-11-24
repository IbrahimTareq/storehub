import { describe, expect, it } from 'vitest';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPlayListings, writePlayListings } from '../../src/content/listing.js';
import { listNoteVersions, readNotes, writeNotes } from '../../src/content/notes.js';
import { readBrand } from '../../src/content/brand.js';

const fixture = fileURLToPath(new URL('../fixtures/hub', import.meta.url));
const tmpHub = async () => {
  const d = await mkdtemp(join(tmpdir(), 'hub-'));
  await cp(fixture, d, { recursive: true });
  return d;
};

describe('listings', () => {
  it('round-trips Arabic text with a trailing space', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'app-'));
    const l = { ar: { title: 'مؤذن', shortDescription: 'أوقات الصلاة', fullDescription: 'نص عربي طويل ' } };
    await writePlayListings(dir, l);
    expect(await readPlayListings(dir)).toEqual(l);
  });

  it('reads the fixture and returns {} when missing', async () => {
    const hub = await tmpHub();
    const app = join(hub, 'apps/muazzin');
    expect(Object.keys(await readPlayListings(app))).toEqual(['en-US']);
    await rm(join(app, 'listing'), { recursive: true });
    expect(await readPlayListings(app)).toEqual({});
  });

  it('names the missing file', async () => {
    const hub = await tmpHub();
    const app = join(hub, 'apps/muazzin');
    await rm(join(app, 'listing/play/en-US/title.txt'));
    await expect(readPlayListings(app)).rejects.toThrow(/title\.txt/);
  });

  it('rejects unsafe language names', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'app-'));
    await expect(
      writePlayListings(dir, { '../x': { title: 'a', shortDescription: 'b', fullDescription: 'c' } }),
    ).rejects.toThrow(/Invalid lang/);
  });
});

describe('notes', () => {
  it('round-trips and lists versions sorted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'app-'));
    expect(await listNoteVersions(dir)).toEqual([]);
    await writeNotes(dir, '1.10.0', { 'en-US': 'Ten' });
    await writeNotes(dir, '1.2.0', { 'en-US': 'Two', ar: 'اثنان' });
    expect(await readNotes(dir, '1.2.0')).toEqual({ 'en-US': 'Two', ar: 'اثنان' });
    expect(await listNoteVersions(dir)).toEqual(['1.2.0', '1.10.0']);
    expect(await readNotes(dir, '9.9.9')).toEqual({});
    await expect(writeNotes(dir, '../x', {})).rejects.toThrow(/Invalid version/);
  });
});

describe('brand', () => {
  it('collects never-say items from brand and override', async () => {
    const hub = await tmpHub();
    const app = join(hub, 'apps/muazzin');
    await writeFile(join(app, 'brand.override.md'), '## Never say\n- guaranteed\n- Miracle\n');
    const b = await readBrand(hub, app);
    expect(b.neverSay).toContain('guaranteed');
    expect(b.neverSay).toContain('miracle');
    expect(b.raw).toContain('Calm, respectful');
    expect(b.raw).toContain('Miracle');
  });

  it('works without override', async () => {
    const b = await readBrand(fixture);
    expect(b.neverSay).toEqual(['guaranteed']);
  });
});
