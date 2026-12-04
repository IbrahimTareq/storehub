import { listReleases, loadApp, writeRelease } from '../config/load.js';
import type { ReleaseFile } from '../config/schema.js';
import { applyPlan } from '../play/publish.js';
import { readLiveState } from '../play/state.js';
import type { ReleaseStatus, TrackRelease } from '../types.js';
import type { LaneDeps } from './deps.js';

export class RolloutError extends Error {}

export interface RolloutResult { fraction: number; status: ReleaseStatus }

/** The latest published release and the live production release carrying its build. */
async function target(deps: LaneDeps, appId: string) {
  const app = await loadApp(deps.hubDir, appId);
  const release = (await listReleases(deps.hubDir, appId)).filter((r) => r.status === 'published').at(-1);
  if (!release) throw new RolloutError(`No published release to roll out for ${app.id}.`);
  const production = (await readLiveState(deps.play, ['production'])).tracks.production ?? [];
  const live = production.find((r) => r.versionCodes.includes(release.buildNumber));
  if (!live) throw new RolloutError(`Build ${release.buildNumber} is not on production for ${app.id}.`);
  return { app, release, production, live };
}

/** Replaces only the target release on the production track in one edit, then records the step. */
async function apply(
  deps: LaneDeps,
  t: Awaited<ReturnType<typeof target>>,
  next: { status: ReleaseStatus; fraction: number; currentIndex: number },
): Promise<RolloutResult> {
  const { userFraction: _drop, ...base } = t.live;
  const updated: TrackRelease =
    next.status === 'completed' ? { ...base, status: 'completed' } : { ...base, status: next.status, userFraction: next.fraction };
  // Reaching 100% makes this the only completed release: the previous one is superseded.
  const releases = t.production
    .filter((r) => r === t.live || next.status !== 'completed' || r.status !== 'completed')
    .map((r) => (r === t.live ? updated : r));
  await applyPlan(
    deps.play,
    { listings: [], trackUpdates: [{ track: 'production', releases }], images: [], changesNotSentForReview: t.app.stores.play.changesNotSentForReview },
    { dryRun: false },
  );
  // Only after Play committed, so a failed edit never advances the recorded step.
  const file: ReleaseFile = { ...t.release, rollout: { ...t.release.rollout, currentIndex: next.currentIndex } };
  await writeRelease(deps.hubDir, t.app.id, file);
  return { fraction: next.fraction, status: next.status };
}

const stepFraction = (r: ReleaseFile, i: number) => (r.rollout.steps[i] ?? 100) / 100;

export async function rolloutNext(deps: LaneDeps, appId: string): Promise<RolloutResult> {
  const t = await target(deps, appId);
  const { release } = t;
  if (t.live.status === 'halted') throw new RolloutError(`Rollout is halted; run storehub rollout ${t.app.id} resume first.`);
  const last = release.rollout.steps.length - 1;
  if (t.live.status === 'completed' || release.rollout.currentIndex >= last) {
    throw new RolloutError(`Rollout for ${t.app.id} ${release.version} is already at 100%.`);
  }
  const currentIndex = release.rollout.currentIndex + 1;
  const fraction = stepFraction(release, currentIndex);
  return apply(deps, t, { status: fraction >= 1 ? 'completed' : 'inProgress', fraction: Math.min(fraction, 1), currentIndex });
}

export async function rolloutHalt(deps: LaneDeps, appId: string): Promise<RolloutResult> {
  const t = await target(deps, appId);
  if (t.live.status === 'completed') {
    throw new RolloutError(`Rollout for ${t.app.id} ${t.release.version} is already complete and cannot be halted.`);
  }
  const { currentIndex } = t.release.rollout;
  return apply(deps, t, { status: 'halted', fraction: t.live.userFraction ?? stepFraction(t.release, currentIndex), currentIndex });
}

export async function rolloutResume(deps: LaneDeps, appId: string): Promise<RolloutResult> {
  const t = await target(deps, appId);
  if (t.live.status !== 'halted') throw new RolloutError(`Rollout for ${t.app.id} ${t.release.version} is not halted.`);
  const { currentIndex } = t.release.rollout;
  return apply(deps, t, { status: 'inProgress', fraction: stepFraction(t.release, currentIndex), currentIndex });
}
