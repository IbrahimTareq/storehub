import type { Ledger, LedgerBuild } from '../config/schema.js';
import type { BuildEvent, TrackName } from '../types.js';

// All functions are pure: they return new objects and never mutate their input.
// Builds are identified by platform + buildNumber. Functions that take only a
// buildNumber operate on platform 'android' builds (phase 1 is Play only).
// "Newest"/"previous" mean ledger (append) order, never buildNumber comparison.

const same = (b: LedgerBuild, platform: string, buildNumber: string) => b.platform === platform && b.buildNumber === buildNumber;
const android = (b: LedgerBuild) => b.platform === 'android';

/** Append a build; a repeat (same platform + buildNumber) returns the same ledger with isNew false. */
export function recordBuild(l: Ledger, e: BuildEvent, now: string): { ledger: Ledger; isNew: boolean } {
  if (l.builds.some((b) => same(b, e.platform, e.buildNumber))) return { ledger: l, isNew: false };
  return { ledger: { builds: [...l.builds, { ...e, tracks: [], receivedAt: now }] }, isNew: true };
}

/** Mark an android build as on `track`. Throws if unknown; a no-op if already on the track. */
export function markTrack(l: Ledger, buildNumber: string, track: TrackName, now: string): Ledger {
  if (!findBuild(l, buildNumber)) throw new Error(`Build ${buildNumber} is not in the ledger`);
  return {
    builds: l.builds.map((b) =>
      same(b, 'android', buildNumber) && !b.tracks.some((t) => t.track === track)
        ? { ...b, tracks: [...b.tracks, { track, at: now }] }
        : b,
    ),
  };
}

/** The android build with this buildNumber, or null. */
export function findBuild(l: Ledger, buildNumber: string): LedgerBuild | null {
  return l.builds.find((b) => same(b, 'android', buildNumber)) ?? null;
}

/** The android build received just before this one (ledger order), or null. */
export function previousBuild(l: Ledger, buildNumber: string): LedgerBuild | null {
  const android_ = l.builds.filter(android);
  const i = android_.findIndex((b) => b.buildNumber === buildNumber);
  return i > 0 ? (android_[i - 1] ?? null) : null;
}

/** The android build most recently marked on `track` (latest `at`; ties go to the later ledger entry). */
export function lastOnTrack(l: Ledger, track: TrackName): LedgerBuild | null {
  let best: LedgerBuild | null = null;
  let bestAt = '';
  for (const b of l.builds.filter(android)) {
    const t = b.tracks.find((x) => x.track === track);
    if (t && (best === null || t.at >= bestAt)) {
      best = b;
      bestAt = t.at;
    }
  }
  return best;
}

/** The newest android build (ledger order) that is on `internal` and not on `production`. */
export function latestUnreleased(l: Ledger): LedgerBuild | null {
  const has = (b: LedgerBuild, t: string) => b.tracks.some((x) => x.track === t);
  return l.builds.filter((b) => android(b) && has(b, 'internal') && !has(b, 'production')).at(-1) ?? null;
}
