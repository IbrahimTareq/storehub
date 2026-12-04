import { join } from 'node:path';
import { draftNotes, NEUTRAL_NOTE } from '../ai/draft-notes.js';
import { hasErrors } from '../check/check.js';
import { loadApp, readLedger, writeLedger } from '../config/load.js';
import { readBrand } from '../content/brand.js';
import { markTrack, previousBuild, recordBuild } from '../ledger/ledger.js';
import { applyPlan } from '../play/publish.js';
import type { BuildEvent, Issue, ReleaseNotes, TrackRelease } from '../types.js';
import type { LaneDeps } from './deps.js';

const LOOKUP_ATTEMPTS = 5;
const LOOKUP_INTERVAL_MS = 30_000;
const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const formatIssue = (i: Issue) => `- [${i.level}] ${i.code} (${i.field}${i.lang ? `, ${i.lang}` : ''}): ${i.message}`;

/** Read the internal track in a short-lived edit that is always deleted (nothing is committed). */
async function lookupInternal(deps: LaneDeps): Promise<TrackRelease[]> {
  const id = await deps.play.openEdit();
  try {
    return await deps.play.getTrack(id, 'internal');
  } finally {
    await deps.play.deleteEdit(id);
  }
}

export async function handleBuild(
  deps: LaneDeps,
  e: BuildEvent,
): Promise<{ status: 'recorded' | 'duplicate'; usedFallback: boolean; issueUrl?: string; notOnInternal?: true }> {
  const app = await loadApp(deps.hubDir, e.app);
  const rec = recordBuild(await readLedger(deps.hubDir, e.app), e, deps.now());
  // A build already on internal is done. An android build recorded without it is resumed (an earlier run failed
  // part-way). Phase 1 has no iOS lane, so a repeated non-android build is simply a duplicate.
  if (!rec.isNew) {
    const existing = rec.ledger.builds.find((b) => b.platform === e.platform && b.buildNumber === e.buildNumber);
    if (e.platform !== 'android' || !existing || existing.tracks.some((t) => t.track === 'internal')) {
      return { status: 'duplicate', usedFallback: false };
    }
  }

  // Persist the build first so a later crash does not lose it.
  let ledger = rec.ledger;
  if (rec.isNew) await writeLedger(deps.hubDir, e.app, ledger);
  // Phase 1 is Play only: other platforms are recorded and nothing else.
  if (e.platform !== 'android') return { status: 'recorded', usedFallback: false };

  const prev = previousBuild(ledger, e.buildNumber);
  const commits = await deps.github.compareCommits(app.repo, prev?.commitSha ?? null, e.commitSha);
  const languages = app.stores.play.languages;
  const brand = await readBrand(deps.hubDir, join(deps.hubDir, 'apps', app.id));
  const drafted = await draftNotes({
    model: deps.model,
    commits,
    languages,
    audience: 'testers',
    brand,
    ...(prev?.testerNotes ? { previousNotes: prev.testerNotes } : {}),
  });

  let notes: ReleaseNotes = drafted.notes;
  let usedFallback = drafted.usedFallback;
  let issueUrl: string | undefined;
  if (hasErrors(drafted.issues)) {
    notes = Object.fromEntries(languages.map((l) => [l, NEUTRAL_NOTE]));
    usedFallback = true;
    issueUrl = (
      await deps.github.openIssue(
        deps.hub.hubRepo,
        `storehub: tester notes for ${e.app} ${e.version} (${e.buildNumber}) failed checks`,
        drafted.issues.map(formatIssue).join('\n'),
      )
    ).url;
  }

  const sleep = deps.sleep ?? realSleep;
  let releases: TrackRelease[] | undefined;
  for (let attempt = 1; attempt <= LOOKUP_ATTEMPTS; attempt++) {
    const track = await lookupInternal(deps);
    if (track.some((r) => r.versionCodes.includes(e.buildNumber))) {
      releases = track;
      break;
    }
    if (attempt < LOOKUP_ATTEMPTS) await sleep(LOOKUP_INTERVAL_MS);
  }

  if (!releases) {
    const issue = await deps.github.openIssue(
      deps.hub.hubRepo,
      `storehub: build ${e.buildNumber} of ${e.app} ${e.version} not found on the internal track`,
      `Build ${e.buildNumber} (commit ${e.commitSha}) was not on the internal track after ${LOOKUP_ATTEMPTS} lookups, ` +
        `${LOOKUP_INTERVAL_MS / 1000}s apart. It is recorded in the ledger, but no tester notes were attached.`,
    );
    return { status: 'recorded', usedFallback, issueUrl: issue.url, notOnInternal: true };
  }

  const updated = releases.map((r) => (r.versionCodes.includes(e.buildNumber) ? { ...r, releaseNotes: notes } : r));
  await applyPlan(
    deps.play,
    { listings: [], trackUpdates: [{ track: 'internal', releases: updated }], images: [], changesNotSentForReview: app.stores.play.changesNotSentForReview },
    { dryRun: false },
  );

  ledger = markTrack(ledger, e.buildNumber, 'internal', deps.now());
  ledger = {
    builds: ledger.builds.map((b) =>
      b.platform === 'android' && b.buildNumber === e.buildNumber ? { ...b, testerNotes: notes } : b,
    ),
  };
  await writeLedger(deps.hubDir, e.app, ledger);
  return { status: 'recorded', usedFallback, ...(issueUrl ? { issueUrl } : {}) };
}
