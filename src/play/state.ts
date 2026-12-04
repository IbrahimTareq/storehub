import { writePlayListings } from '../content/listing.js';
import type { ImageType, PlayLiveState, TrackName, TrackRelease } from '../types.js';
import type { PlayClient } from './client.js';

/**
 * Whether a live release's name says it carries `version`: the name is the version, contains `(version)`
 * (Play's default "<code> (<version>)"), or starts with `version ` (e.g. "1.2.0 (42)").
 */
export function namesVersion(r: TrackRelease, version: string): boolean {
  const n = r.name;
  if (n === undefined) return false;
  return n === version || n.includes(`(${version})`) || n.startsWith(`${version} `);
}

export async function readLiveState(
  play: PlayClient,
  tracks: TrackName[],
  opts: { images?: ImageType[] } = {},
): Promise<PlayLiveState> {
  const id = await play.openEdit();
  let failed = false;
  try {
    const details = await play.getDetails(id);
    const listings = await play.listListings(id);
    const trackMap: PlayLiveState['tracks'] = {};
    for (const t of tracks) trackMap[t] = await play.getTrack(id, t);
    if (!opts.images) return { details, listings, tracks: trackMap };
    const images: NonNullable<PlayLiveState['images']> = {};
    for (const lang of Object.keys(listings)) {
      const byType: NonNullable<PlayLiveState['images']>[string] = {};
      for (const t of opts.images) byType[t] = await play.listImages(id, lang, t);
      images[lang] = byType;
    }
    return { details, listings, tracks: trackMap, images };
  } catch (e) {
    failed = true;
    throw e;
  } finally {
    try {
      await play.deleteEdit(id);
    } catch (e) {
      if (!failed) throw e;
    }
  }
}

export async function pullPlay(play: PlayClient, appDir: string, tracks: TrackName[]): Promise<PlayLiveState> {
  const state = await readLiveState(play, tracks);
  await writePlayListings(appDir, state.listings);
  return state;
}
