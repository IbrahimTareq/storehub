import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPlayClient } from '../../src/play/client.js';
import { pullPlay, readLiveState } from '../../src/play/state.js';
import type { PlayLiveState } from '../../src/types.js';
import { createFakePlay, type FakePlayOpts } from '../helpers/fake-play.js';

const initial: PlayLiveState = {
  details: { defaultLanguage: 'en-US', contactEmail: 'a@b.c' },
  listings: { 'en-US': { title: 'T', shortDescription: 'S', fullDescription: 'F' } },
  tracks: {
    production: [{ versionCodes: ['7'], status: 'completed', releaseNotes: { 'en-US': 'hi' } }],
  },
};

function setup(opts?: FakePlayOpts) {
  const fake = createFakePlay(initial, opts);
  const play = createPlayClient({
    serviceAccountJson: '{}', packageName: 'com.x', fetch: fake.fetch, getAccessToken: async () => 't',
  });
  return { fake, play };
}

describe('readLiveState', () => {
  it('reads details, listings and tracks, then deletes the edit without committing', async () => {
    const { fake, play } = setup();
    const s = await readLiveState(play, ['production', 'beta']);
    expect(s.details.defaultLanguage).toBe('en-US');
    expect(s.listings['en-US']?.title).toBe('T');
    expect(s.tracks.production?.[0]?.versionCodes).toEqual(['7']);
    expect(s.tracks.beta).toEqual([]);
    expect(fake.editsDeleted).toBe(1);
    expect(fake.editsCommitted).toBe(0);
  });

  it('still deletes the edit when getTrack throws', async () => {
    const { fake, play } = setup({
      failOn: (r) => (r.method === 'GET' && r.path.includes('/tracks/') ? { status: 500 } : undefined),
    });
    await expect(readLiveState(play, ['production'])).rejects.toMatchObject({ status: 500 });
    expect(fake.editsDeleted).toBe(1);
    expect(fake.editsCommitted).toBe(0);
  });
});

describe('readLiveState delete failure', () => {
  it('keeps the original error when deleteEdit also fails', async () => {
    const { play } = setup({
      failOn: (r) => {
        if (r.method === 'GET' && r.path.includes('/tracks/')) return { status: 500 };
        if (r.method === 'DELETE') return { status: 503 };
        return undefined;
      },
    });
    await expect(readLiveState(play, ['production'])).rejects.toMatchObject({ status: 500 });
  });
});

describe('pullPlay', () => {
  it('writes the live listings into the app dir', async () => {
    const { play } = setup();
    const dir = await mkdtemp(join(tmpdir(), 'pull-'));
    const s = await pullPlay(play, dir, ['production']);
    expect(s.listings['en-US']?.title).toBe('T');
    expect(await readFile(join(dir, 'listing/play/en-US/title.txt'), 'utf8')).toBe('T\n');
  });
});
