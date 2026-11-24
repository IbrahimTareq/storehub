import { writePlayListings } from '../content/listing.js';
import type { PlayLiveState, TrackName, TrackRelease } from '../types.js';
import type { PlayClient } from './client.js';

export async function readLiveState(play: PlayClient, tracks: TrackName[]): Promise<PlayLiveState> {
  const id = await play.openEdit();
  try {
    const details = await play.getDetails(id);
    const listings = await play.listListings(id);
    const trackMap: Partial<Record<TrackName, TrackRelease[]>> = {};
    for (const t of tracks) trackMap[t] = await play.getTrack(id, t);
    return { details, listings, tracks: trackMap as PlayLiveState['tracks'] };
  } finally {
    await play.deleteEdit(id);
  }
}

export async function pullPlay(play: PlayClient, appDir: string, tracks: TrackName[]): Promise<PlayLiveState> {
  const state = await readLiveState(play, tracks);
  await writePlayListings(appDir, state.listings);
  return state;
}
