import { join } from 'node:path';
import { enabledImageTypes } from '../brand/kit.js';
import { checkPlayContent, checkReleaseNotes, hasErrors } from '../check/check.js';
import { checkPlayImages } from '../check/images.js';
import { listReleases, loadApp, readLedger, writeLedger, writeRelease } from '../config/load.js';
import type { AppConfig, LedgerBuild, ReleaseFile } from '../config/schema.js';
import { readBrand } from '../content/brand.js';
import { hasPlayGraphics, readRepoImages, selectImages } from '../content/images.js';
import { readPlayListings } from '../content/listing.js';
import { readNotes } from '../content/notes.js';
import { diffPlay, renderImagesMarkdown } from '../diff/diff.js';
import { userFacingCommits } from '../git/commits.js';
import { findBuild, lastOnTrack, markTrack } from '../ledger/ledger.js';
import { applyPlan, planFromDiff, planImages, type PublishPlan } from '../play/publish.js';
import { namesVersion, readLiveState } from '../play/state.js';
import type { Issue, ReleaseNotes, TrackRelease } from '../types.js';
import { nextVersion } from '../version/version.js';
import type { LaneDeps } from './deps.js';

export class PublishError extends Error {}

const SUPPORTED_PATH = ['internal', 'production'];

const formatIssue = (i: Issue) => `- [${i.level}] ${i.code} (${i.field}${i.lang ? `, ${i.lang}` : ''}): ${i.message}`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function sameNotes(a: ReleaseNotes, b: ReleaseNotes): boolean {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

/** The production release for a pending release: one release, at the first rollout step. */
function productionRelease(r: ReleaseFile, notes: ReleaseNotes): TrackRelease {
  const first = r.rollout.steps[0];
  if (first === undefined) throw new PublishError(`Release ${r.version} has no rollout steps`);
  // Play only accepts userFraction on a staged (inProgress/halted) release.
  return first === 100
    ? { versionCodes: [r.buildNumber], status: 'completed', releaseNotes: notes }
    : { versionCodes: [r.buildNumber], status: 'inProgress', userFraction: first / 100, releaseNotes: notes };
}

/** The live completed release with the highest version code, if any. */
function latestCompleted(releases: TrackRelease[]): TrackRelease | undefined {
  const top = (r: TrackRelease) => Math.max(...r.versionCodes.map(Number));
  return releases.filter((r) => r.status === 'completed').reduce<TrackRelease | undefined>((a, r) => (!a || top(r) > top(a) ? r : a), undefined);
}

/** The ledger build a pending release names; production only takes builds that were on internal. */
function testedBuild(ledger: Awaited<ReturnType<typeof readLedger>>, r: ReleaseFile): LedgerBuild {
  const b = findBuild(ledger, r.buildNumber);
  if (!b) throw new PublishError(`Build ${r.buildNumber} is not in the ledger.`);
  if (!b.tracks.some((t) => t.track === 'internal')) {
    throw new PublishError(`Build ${r.buildNumber} never reached the internal track; production only takes tested builds.`);
  }
  if (b.version !== r.version) {
    throw new PublishError(`Release ${r.version} names build ${r.buildNumber}, which is version ${b.version}.`);
  }
  return b;
}

async function openBumpPr(
  deps: LaneDeps,
  app: AppConfig,
  build: LedgerBuild,
  previousProductionSha: string | null,
): Promise<string> {
  const commits = await deps.github.compareCommits(app.repo, previousProductionSha, build.commitSha);
  const next = nextVersion(build.version, userFacingCommits(commits));
  const file = await deps.github.getFile(app.repo, 'app.json');
  const json = JSON.parse(file.content) as { expo?: { version?: unknown } };
  if (!json.expo || typeof json.expo !== 'object') throw new Error(`${app.repo}:app.json has no expo section`);
  json.expo.version = next;
  const branch = `storehub/bump-${next}`;
  const title = `chore: bump version to ${next}`;
  await deps.github.createBranchWithFiles({
    repo: app.repo,
    base: 'main',
    branch,
    message: title,
    files: { 'app.json': `${JSON.stringify(json, null, 2)}\n` },
  });
  const pr = await deps.github.openPullRequest({
    repo: app.repo,
    base: 'main',
    head: branch,
    title,
    body: `Next builds will carry ${next}. Opened by storehub after publishing ${build.version} (${build.buildNumber}).`,
  });
  return pr.url;
}

export async function publishApp(
  deps: LaneDeps,
  /** `imageBaseUrl` (a GitHub blob URL for the hub at the PR's ref) adds image thumbnails to the PR comment. */
  o: { appId: string; dryRun: boolean; prNumber?: number; imageBaseUrl?: string },
): Promise<{ committed: boolean; summary: string; bumpPrUrl?: string; error?: string }> {
  // 1. Everything that can refuse happens before any edit is opened.
  const app = await loadApp(deps.hubDir, o.appId);
  const play = app.stores.play;
  const path = play.promotionPath;
  if (path.length !== SUPPORTED_PATH.length || path.some((t, i) => t !== SUPPORTED_PATH[i])) {
    throw new PublishError(`Promotion path ${path.join(' -> ')} is not supported yet`);
  }

  const appDir = join(deps.hubDir, 'apps', app.id);
  const releases = await listReleases(deps.hubDir, o.appId);
  const pendingAll = releases.filter((r) => r.status === 'pending');
  if (pendingAll.length > 1) {
    throw new PublishError(`${app.id} has more than one pending release (${pendingAll.map((r) => r.version).join(', ')})`);
  }
  const pending = pendingAll[0];
  const latestPublished = releases.filter((r) => r.status === 'published').at(-1);

  const ledger = await readLedger(deps.hubDir, o.appId);
  const pendingBuild = pending ? testedBuild(ledger, pending) : undefined;
  const pendingNotes = pending ? await readNotes(appDir, pending.version) : undefined;
  const publishedNotes = latestPublished ? await readNotes(appDir, latestPublished.version) : undefined;

  const listings = await readPlayListings(appDir);
  const brand = await readBrand(deps.hubDir, appDir);
  const refuseOnErrors = (issues: Issue[]) => {
    if (hasErrors(issues)) {
      throw new PublishError(`Checks failed for ${app.id}:\n${issues.filter((i) => i.level === 'error').map(formatIssue).join('\n')}`);
    }
  };
  const imageTypes = enabledImageTypes(app);
  // No graphics/play folder: the app has not adopted store images, so images are left alone on Play.
  const imagesSetUp = await hasPlayGraphics(appDir);
  const imageIssues = await checkPlayImages(appDir, { languages: play.languages, defaultLanguage: play.defaultLanguage, enabled: imageTypes });
  refuseOnErrors([
    ...checkPlayContent({ listings, requiredLanguages: play.languages, brand, ...(pendingNotes ? { notes: pendingNotes } : {}) }),
    ...imageIssues,
  ]);
  // Only checked images are published: the configured languages and the enabled types.
  const images = imagesSetUp ? selectImages(await readRepoImages(appDir), play.languages, imageTypes) : {};

  // 2. Build the whole plan from the live state.
  const live = await readLiveState(deps.play, ['production'], imagesSetUp ? { images: imageTypes } : {});
  const production = live.tracks.production ?? [];
  // F2: never two releases under one version. The pending build itself may already be live (a re-run records it).
  if (pending && production.some((r) => !r.versionCodes.includes(pending.buildNumber) && namesVersion(r, pending.version))) {
    throw new PublishError(
      `Version ${pending.version} is already live on production for ${app.id}. Merge the version-bump PR on ${app.repo} and ship a new build first.`,
    );
  }
  const diff = diffPlay(live, { listings, images });
  const plan: PublishPlan = {
    listings: planFromDiff(diff, listings),
    trackUpdates: [],
    images: planImages(diff, images),
    changesNotSentForReview: play.changesNotSentForReview,
  };
  const bullets: string[] = [];
  if (plan.listings.length > 0) {
    const langs = plan.listings.map(({ lang }) => (diff.newLanguages.includes(lang) ? `${lang} (new)` : lang));
    bullets.push(`Listing updated: ${langs.join(', ')}`);
  }
  for (const { lang, type, files } of plan.images) bullets.push(`Images: ${lang} ${type} (${files.length})`);
  if (diff.liveOnlyLanguages.length > 0) {
    bullets.push(`Live on Play but not in the repo, left alone: ${diff.liveOnlyLanguages.join(', ')}`);
  }
  for (const i of imageIssues) if (i.level === 'warning') bullets.push(`${i.message} (${i.code})`);

  const alreadyLive = pending !== undefined && production.some((r) => r.versionCodes.includes(pending.buildNumber));
  const promoting = pending !== undefined && !alreadyLive;
  if (promoting && pending && pendingNotes) {
    const rolling = production.filter((r) => r.status === 'inProgress' || r.status === 'halted');
    if (rolling.length > 0) {
      throw new PublishError(
        `A rollout is already in progress on production for ${app.id} (build ${rolling.flatMap((r) => r.versionCodes).join(', ')}). ` +
          'Finish or halt it with storehub rollout before releasing.',
      );
    }
    const rel = productionRelease(pending, pendingNotes);
    // A staged rollout keeps the current completed release serving everyone outside the fraction.
    const current = rel.status === 'inProgress' ? latestCompleted(production) : undefined;
    plan.trackUpdates.push({ track: 'production', releases: current ? [current, rel] : [rel] });
    bullets.push(`Promoted build ${pending.buildNumber} (${pending.version}) to production at ${pending.rollout.steps[0]}%`);
  }

  // Notes sync: a promotion replaces the track, so it only runs when nothing is being promoted.
  const syncTarget = promoting ? undefined : alreadyLive ? pending : latestPublished;
  const syncNotes = alreadyLive ? pendingNotes : publishedNotes;
  if (syncTarget && syncNotes && Object.keys(syncNotes).length > 0) {
    const liveRelease = production.find((r) => r.versionCodes.includes(syncTarget.buildNumber));
    // Repo notes win per language; a language only live is kept, never dropped.
    const merged = liveRelease ? { ...liveRelease.releaseNotes, ...syncNotes } : undefined;
    if (liveRelease && merged && !sameNotes(liveRelease.releaseNotes, merged)) {
      // Only notes that are about to be pushed are checked; old notes matching live never block a publish.
      // The live-state edit is already deleted, so this still refuses before any write edit is opened.
      refuseOnErrors(checkReleaseNotes(merged, play.languages, brand));
      plan.trackUpdates.push({
        track: 'production',
        releases: production.map((r) => (r === liveRelease ? { ...r, releaseNotes: merged } : r)),
      });
      bullets.push(`Release notes for ${syncTarget.version} (build ${syncTarget.buildNumber}) synced from the repo`);
    }
  }
  // A promotion keeps the previous completed release as it is live; afterwards only the promoted release's notes sync.
  if (promoting && pending && latestPublished && publishedNotes && Object.keys(publishedNotes).length > 0) {
    const prev = production.find((r) => r.versionCodes.includes(latestPublished.buildNumber));
    if (prev && !sameNotes(prev.releaseNotes, { ...prev.releaseNotes, ...publishedNotes })) {
      bullets.push(
        `Notes change for ${latestPublished.version} was not pushed: this publish promotes ${pending.version}, and only the latest release's notes are synced.`,
      );
    }
  }

  // 3. One edit for everything (applyPlan opens none for an empty plan).
  const storeUnchanged = plan.listings.length === 0 && plan.trackUpdates.length === 0 && plan.images.length === 0;
  const result = await applyPlan(deps.play, plan, { dryRun: o.dryRun });
  for (const m of result.hashMismatches) {
    bullets.push(`Play stored a different hash for ${m.lang} ${m.type} #${m.index + 1}; it will be re-uploaded on every publish until this is resolved.`);
  }
  const head = storeUnchanged
    ? alreadyLive
      ? o.dryRun
        ? `Dry run for ${app.id}: no store changes needed.`
        : `Recorded ${app.id}: no store changes needed.`
      : `No changes for ${app.id}.`
    : o.dryRun
      ? `Dry run for ${app.id}: validated edit, nothing committed.`
      : result.committed
        ? `Published ${app.id}: committed edit ${result.editId}`
        : `No changes for ${app.id}.`;

  // 4. Record only what is now true on Play, then the version bump.
  let bumpPrUrl: string | undefined;
  let error: string | undefined;
  if (!o.dryRun && pending && pendingBuild && (result.committed || alreadyLive)) {
    const before = lastOnTrack({ builds: ledger.builds.filter((b) => b !== pendingBuild) }, 'production');
    try {
      // Ledger first: if the release write is lost, a re-run still sees the release pending, finds the build
      // live and records it again (markTrack is a no-op), instead of never opening the bump PR.
      await writeLedger(deps.hubDir, o.appId, markTrack(ledger, pending.buildNumber, 'production', deps.now()));
      await writeRelease(deps.hubDir, o.appId, { ...pending, status: 'published', publishedAt: deps.now() });
    } catch (e) {
      // Play already has the change: report it as committed, and leave the bump PR for the re-run.
      error = `Recording failed after publish: ${message(e)}`;
      bullets.push(`${error}. Re-run storehub publish to record it.`);
    }
    if (!error) {
      if (alreadyLive) bullets.push(`Build ${pending.buildNumber} was already on production; recorded as published.`);
      try {
        bumpPrUrl = await openBumpPr(deps, app, pendingBuild, before?.commitSha ?? null);
        bullets.push(`Opened version bump PR: ${bumpPrUrl}`);
      } catch (e) {
        bullets.push(`Version bump PR failed: ${message(e)}`);
      }
    }
  } else if (o.dryRun && alreadyLive && pending) {
    bullets.push(`Build ${pending.buildNumber} is already on production; it would be recorded as published.`);
  }

  let summary = [head, ...bullets.map((b) => `- ${b}`)].join('\n');
  if (o.prNumber !== undefined) {
    const imagesMd = renderImagesMarkdown(app.id, diff, o.imageBaseUrl);
    try {
      await deps.github.commentOnPullRequest(deps.hub.hubRepo, o.prNumber, imagesMd ? `${summary}\n\n${imagesMd}` : summary);
    } catch (e) {
      // The store is already changed; a failed comment must not report the publish as failed.
      summary += `\n- Comment on PR #${o.prNumber} failed: ${message(e)}`;
    }
  }
  return { committed: result.committed, summary, ...(bumpPrUrl ? { bumpPrUrl } : {}), ...(error ? { error } : {}) };
}

/** One app's outcome in a `storehub publish` run. */
export interface PublishHubResult {
  appId: string;
  ok: boolean;
  summary: string;
  committed: boolean;
  error?: string;
}
