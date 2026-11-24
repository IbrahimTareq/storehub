import { describe, expect, it } from 'vitest';
import { diffPlay } from '../../src/diff/diff.js';
import { createPlayClient } from '../../src/play/client.js';
import { applyPlan, planFromDiff, type PublishPlan } from '../../src/play/publish.js';
import type { PlayListing, PlayLiveState, TrackRelease } from '../../src/types.js';
import { createFakePlay, type FakePlayOpts } from '../helpers/fake-play.js';

const L = (t: string): PlayListing => ({ title: t, shortDescription: `${t}-s`, fullDescription: `${t}-f` });
const initial: PlayLiveState = {
  details: { defaultLanguage: 'en-US', contactEmail: 'a@b.c' },
  listings: { 'en-US': L('Old'), 'fr-FR': L('Fr') },
  tracks: { production: [{ versionCodes: ['7'], status: 'completed', releaseNotes: { 'en-US': 'hi' } }] },
};
const rel: TrackRelease = { versionCodes: ['8'], status: 'draft', releaseNotes: { 'en-US': 'new' } };

function setup(opts?: FakePlayOpts) {
  const fake = createFakePlay(initial, opts);
  const play = createPlayClient({
    serviceAccountJson: '{}', packageName: 'com.x', fetch: fake.fetch, getAccessToken: async () => 't',
  });
  return { fake, play };
}
const plan: PublishPlan = {
  listings: [{ lang: 'en-US', listing: L('New') }, { lang: 'de-DE', listing: L('De') }],
  trackUpdates: [{ track: 'production', releases: [rel] }],
  changesNotSentForReview: false,
};

describe('applyPlan', () => {
  it('commits listings and tracks in one edit', async () => {
    const { fake, play } = setup();
    const r = await applyPlan(play, plan, { dryRun: false });
    expect(r.committed).toBe(true);
    expect(r.editId).not.toBe('');
    expect(fake.editsOpened).toBe(1);
    expect(fake.editsCommitted).toBe(1);
    const c = fake.committed();
    expect(c.listings['en-US']?.title).toBe('New');
    expect(c.listings['de-DE']?.title).toBe('De');
    expect(c.tracks.production?.[0]?.versionCodes).toEqual(['8']);
  });

  it('deletes the edit and commits nothing when the second putListing fails', async () => {
    let puts = 0;
    const { fake, play } = setup({
      failOn: (r) => (r.method === 'PUT' && r.path.includes('/listings/') && ++puts === 2 ? { status: 500 } : undefined),
    });
    await expect(applyPlan(play, plan, { dryRun: false })).rejects.toMatchObject({ status: 500 });
    expect(fake.editsCommitted).toBe(0);
    expect(fake.editsDeleted).toBe(1);
    expect(fake.committed()).toEqual(initial);
  });

  it('keeps the original error when deleteEdit also fails', async () => {
    const { play } = setup({
      failOn: (r) => {
        if (r.method === 'PUT' && r.path.includes('/listings/')) return { status: 500 };
        if (r.method === 'DELETE') return { status: 503 };
        return undefined;
      },
    });
    await expect(applyPlan(play, plan, { dryRun: false })).rejects.toMatchObject({ status: 500 });
  });

  it('dry run validates, deletes the edit and does not commit', async () => {
    const { fake, play } = setup();
    const r = await applyPlan(play, plan, { dryRun: true });
    expect(r.committed).toBe(false);
    expect(fake.validateCalls).toBe(1);
    expect(fake.editsCommitted).toBe(0);
    expect(fake.editsDeleted).toBe(1);
    expect(fake.committed()).toEqual(initial);
  });

  it('does not open an edit for an empty plan', async () => {
    const { fake, play } = setup();
    const r = await applyPlan(play, { listings: [], trackUpdates: [], changesNotSentForReview: false }, { dryRun: false });
    expect(r).toEqual({ committed: false, editId: '' });
    expect(fake.editsOpened).toBe(0);
  });
});

describe('planFromDiff', () => {
  it('groups by language with the full repo listing and skips live-only languages', async () => {
    const repo = { 'en-US': { ...L('Old'), title: 'Changed' }, 'de-DE': L('De') };
    const diff = diffPlay(initial, { listings: repo });
    expect(diff.liveOnlyLanguages).toEqual(['fr-FR']);
    const listings = planFromDiff(diff, repo);
    expect(listings).toEqual([
      { lang: 'en-US', listing: repo['en-US'] },
      { lang: 'de-DE', listing: repo['de-DE'] },
    ]);

    const { fake, play } = setup();
    await applyPlan(play, { listings, trackUpdates: [], changesNotSentForReview: false }, { dryRun: false });
    const c = fake.committed();
    expect(c.listings['fr-FR']).toEqual(L('Fr'));
    expect(c.listings['en-US']).toEqual(repo['en-US']);
  });
});
