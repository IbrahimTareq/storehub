import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import type { RepoImages } from '../content/images.js';
import type { PlayDiff } from '../diff/diff.js';
import type { ImageType, Lang, PlayListing, PlayListings, TrackName, TrackRelease } from '../types.js';
import type { PlayClient } from './client.js';

export interface PublishPlan {
  listings: { lang: Lang; listing: PlayListing }[];
  trackUpdates: { track: TrackName; releases: TrackRelease[] }[];
  /** Each entry replaces every live image of that language and type with `files` (absolute paths), in order. */
  images: { lang: Lang; type: ImageType; files: string[] }[];
  changesNotSentForReview: boolean;
}

const CONTENT_TYPES: Record<string, 'image/png' | 'image/jpeg'> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

function contentType(file: string): 'image/png' | 'image/jpeg' {
  const t = CONTENT_TYPES[extname(file).toLowerCase()];
  if (!t) throw new Error(`Cannot upload ${file}: only .png, .jpg and .jpeg images are supported`);
  return t;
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

export function planImages(diff: PlayDiff, repo: RepoImages): PublishPlan['images'] {
  return diff.imageChanges.map(({ lang, type }) => {
    const imgs = repo[lang]?.[type];
    if (!imgs?.length) throw new Error(`Diff lists ${lang} ${type} but the repo has no ${type} images for it`);
    return { lang, type, files: imgs.map((i) => i.path) };
  });
}

/**
 * An upload Play stored with a different sha256 than the local file's (Play re-encoded it, or reported no
 * hash). The diff compares hashes, so such an image looks changed again on every publish. `index` is 0-based.
 */
export interface HashMismatch { lang: Lang; type: ImageType; index: number; local: string; play: string }

export async function applyPlan(
  play: PlayClient,
  plan: PublishPlan,
  o: { dryRun: boolean },
): Promise<{ committed: boolean; editId: string; hashMismatches: HashMismatch[] }> {
  const hashMismatches: HashMismatch[] = [];
  if (plan.listings.length === 0 && plan.trackUpdates.length === 0 && plan.images.length === 0) {
    return { committed: false, editId: '', hashMismatches };
  }
  const id = await play.openEdit();
  let deleting = false;
  try {
    for (const { lang, listing } of plan.listings) await play.putListing(id, lang, listing);
    // After the listings, so a new language's listing exists before its images.
    for (const { lang, type, files } of plan.images) {
      await play.deleteAllImages(id, lang, type);
      for (const [index, f] of files.entries()) {
        const bytes = await readFile(f);
        const stored = await play.uploadImage(id, lang, type, bytes, contentType(f));
        const local = createHash('sha256').update(bytes).digest('hex');
        const playSha = stored.sha256 ?? '';
        if (!playSha || playSha.toLowerCase() !== local) hashMismatches.push({ lang, type, index, local, play: playSha });
      }
    }
    for (const { track, releases } of plan.trackUpdates) await play.putTrack(id, track, releases);
    await play.validateEdit(id);
    if (o.dryRun) {
      deleting = true;
      await play.deleteEdit(id);
      return { committed: false, editId: id, hashMismatches };
    }
    await play.commitEdit(id, { changesNotSentForReview: plan.changesNotSentForReview });
    return { committed: true, editId: id, hashMismatches };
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
