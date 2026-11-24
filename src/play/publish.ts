import type { PlayDiff } from '../diff/diff.js';
import type { Lang, PlayListing, PlayListings, TrackName, TrackRelease } from '../types.js';
import type { PlayClient } from './client.js';

export interface PublishPlan {
  listings: { lang: Lang; listing: PlayListing }[];
  trackUpdates: { track: TrackName; releases: TrackRelease[] }[];
  changesNotSentForReview: boolean;
}

export function planFromDiff(diff: PlayDiff, repo: PlayListings): PublishPlan['listings'] {
  const langs = new Set<Lang>([...diff.listingChanges.map((c) => c.lang), ...diff.newLanguages]);
  const out: PublishPlan['listings'] = [];
  for (const lang of langs) {
    const listing = repo[lang];
    if (!listing) throw new Error(`Diff lists language ${lang} but the repo has no listing for it`);
    out.push({ lang, listing });
  }
  return out;
}

export async function applyPlan(
  play: PlayClient,
  plan: PublishPlan,
  o: { dryRun: boolean },
): Promise<{ committed: boolean; editId: string }> {
  if (plan.listings.length === 0 && plan.trackUpdates.length === 0) return { committed: false, editId: '' };
  const id = await play.openEdit();
  let deleting = false;
  try {
    for (const { lang, listing } of plan.listings) await play.putListing(id, lang, listing);
    for (const { track, releases } of plan.trackUpdates) await play.putTrack(id, track, releases);
    await play.validateEdit(id);
    if (o.dryRun) {
      deleting = true;
      await play.deleteEdit(id);
      return { committed: false, editId: id };
    }
    await play.commitEdit(id, { changesNotSentForReview: plan.changesNotSentForReview });
    return { committed: true, editId: id };
  } catch (e) {
    if (!deleting) {
      try {
        await play.deleteEdit(id);
      } catch {
        // keep the original error
      }
    }
    throw e;
  }
}
