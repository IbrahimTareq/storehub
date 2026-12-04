import { join } from 'node:path';
import { draftNotes } from '../ai/draft-notes.js';
import { enabledImageTypes } from '../brand/kit.js';
import { checkPlayContent, hasErrors } from '../check/check.js';
import { checkPlayImages } from '../check/images.js';
import { listReleases, loadApp, readLedger, readRelease, serializeRelease } from '../config/load.js';
import type { ReleaseFile } from '../config/schema.js';
import { readBrand } from '../content/brand.js';
import { hasPlayGraphics, readRepoImages, selectImages } from '../content/images.js';
import { serializeNotes } from '../content/notes.js';
import { readPlayListings } from '../content/listing.js';
import { diffPlay, renderDiffMarkdown } from '../diff/diff.js';
import { findBuild, lastOnTrack, latestUnreleased } from '../ledger/ledger.js';
import { namesVersion, readLiveState } from '../play/state.js';
import type { Issue } from '../types.js';
import type { LaneDeps } from './deps.js';

export class ReleaseError extends Error {}

export async function prepareRelease(
  deps: LaneDeps,
  /** `imageBaseUrl` (a GitHub blob URL for the hub) adds image thumbnails to the PR body. */
  o: { appId: string; buildNumber?: string; dryRun?: boolean; imageBaseUrl?: string },
): Promise<{ prUrl?: string; version: string; buildNumber: string; issues: Issue[]; body: string }> {
  const app = await loadApp(deps.hubDir, o.appId);
  const ledger = await readLedger(deps.hubDir, o.appId);
  const build = o.buildNumber !== undefined ? findBuild(ledger, o.buildNumber) : latestUnreleased(ledger);
  if (!build) {
    throw new ReleaseError(
      o.buildNumber !== undefined
        ? `Build ${o.buildNumber} is not in the ledger.`
        : `No build is waiting to be released for ${app.id}.`,
    );
  }
  if (!build.tracks.some((t) => t.track === 'internal')) {
    throw new ReleaseError(`Build ${build.buildNumber} never reached the internal track; production only takes tested builds.`);
  }
  const { version } = build;
  if ((await readRelease(deps.hubDir, o.appId, version))?.status === 'published') {
    throw new ReleaseError(`Version ${version} is already published. Merge the version-bump PR on ${app.repo} and ship a new build first.`);
  }
  const pending = (await listReleases(deps.hubDir, o.appId)).find((r) => r.status === 'pending');
  if (pending) throw new ReleaseError(`A release for ${app.id} is already pending (${pending.version}). Merge or close its PR first.`);

  const appDir = join(deps.hubDir, 'apps', app.id);
  const imageTypes = enabledImageTypes(app);
  // No graphics/play folder: the app has not adopted store images, so images are left alone on Play.
  const imagesSetUp = await hasPlayGraphics(appDir);
  const live = await readLiveState(deps.play, ['production'], imagesSetUp ? { images: imageTypes } : {});
  if ((live.tracks.production ?? []).some((r) => namesVersion(r, version))) {
    throw new ReleaseError(
      `Version ${version} is already live on production for ${app.id}. Merge the version-bump PR on ${app.repo} and ship a new build first.`,
    );
  }

  const play = app.stores.play;
  const base = lastOnTrack(ledger, 'production')?.commitSha ?? null;
  const commits = await deps.github.compareCommits(app.repo, base, build.commitSha);
  const brand = await readBrand(deps.hubDir, appDir);
  const drafted = await draftNotes({ model: deps.model, commits, languages: play.languages, audience: 'public', brand });

  const listings = await readPlayListings(appDir);
  const images = imagesSetUp ? selectImages(await readRepoImages(appDir), play.languages, imageTypes) : {};
  const diff = diffPlay(live, { listings, images });
  const issues = [
    ...checkPlayContent({ listings, notes: drafted.notes, requiredLanguages: play.languages, brand }),
    ...(await checkPlayImages(appDir, { languages: play.languages, defaultLanguage: play.defaultLanguage, enabled: imageTypes })),
    ...drafted.issues,
  ];

  const releaseFile: ReleaseFile = {
    version,
    buildNumber: build.buildNumber,
    commitSha: build.commitSha,
    status: 'pending',
    rollout: { steps: play.rollout.steps, currentIndex: 0 },
    createdAt: deps.now(),
  };
  const files: Record<string, string> = { [`apps/${app.id}/releases/${version}.yml`]: serializeRelease(releaseFile) };
  for (const [rel, content] of Object.entries(serializeNotes(version, drafted.notes))) files[`apps/${app.id}/${rel}`] = content;

  const body = [
    ...(hasErrors(issues) ? ['**Checks failed — this PR cannot be merged until the errors below are fixed.**', ''] : []),
    renderDiffMarkdown(app.id, diff, {
      notes: { version, notes: drafted.notes },
      issues,
      ...(o.imageBaseUrl ? { imageBaseUrl: o.imageBaseUrl } : {}),
    }).trimEnd(),
    '',
    // With no production build to compare against, compareCommits returns the last 50 commits.
    ...(base === null ? ['> First storehub release: notes were drafted from the last 50 commits — review them carefully.', ''] : []),
    `Promotes build ${build.buildNumber} (${version}) along ${play.promotionPath.join(' -> ')}, first rollout step ${play.rollout.steps[0]}%.`,
    '',
    '- [ ] Notes reviewed in every language',
    '',
  ].join('\n');

  const result = { version, buildNumber: build.buildNumber, issues, body };
  if (o.dryRun) return result;

  const branch = `release/${app.id}-${version}`;
  await deps.github.createBranchWithFiles({
    repo: deps.hub.hubRepo,
    base: 'main',
    branch,
    message: `Release ${app.name} ${version}`,
    files,
  });
  const pr = await deps.github.openPullRequest({ repo: deps.hub.hubRepo, base: 'main', head: branch, title: `Release ${app.name} ${version}`, body });
  return { ...result, prUrl: pr.url };
}
