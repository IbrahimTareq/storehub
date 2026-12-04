import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { enabledImageTypes } from '../brand/kit.js';
import type { CliDeps } from '../cli/deps.js';
import { checkPlayContent } from '../check/check.js';
import { checkPlayImages } from '../check/images.js';
import { listApps, listReleases, loadApp, safeSegment } from '../config/load.js';
import { readBrand } from '../content/brand.js';
import { hasPlayGraphics, readRepoImages, selectImages } from '../content/images.js';
import { readPlayListings } from '../content/listing.js';
import { diffPlay, type PlayDiff } from '../diff/diff.js';
import { readLiveState } from '../play/state.js';
import type { ImageType, Issue, Lang, PlayListings, PlayLiveState, ReleaseStatus, TrackRelease } from '../types.js';
import { checkCaptions, readCaptions, readScenes, type CaptionFile } from '../visuals/captions.js';

export type RepoImagesView = Record<Lang, Partial<Record<ImageType, { file: string; sha256: string }[]>>>;
export interface TrackSummary { versionCodes: string[]; status: ReleaseStatus; userFraction?: number; name?: string }

export interface AppView {
  id: string;
  name: string;
  defaultLanguage: Lang;
  languages: Lang[];
  /** False when the app has no graphics/play folder: images are not set up. */
  imagesSetUp: boolean;
  /**
   * `state.images[*][*].url` are Play URLs: server-side only. Renderers must never emit them; the
   * browser gets live images through the `/live-image/...` proxy.
   */
  live: { fetchedAt: string | null; error?: string; state: PlayLiveState | null };
  repo: { listings: PlayListings; images: RepoImagesView };
  /** null when live is unavailable. */
  diff: PlayDiff | null;
  issues: Issue[];
  tracks: { production?: TrackSummary; internal?: TrackSummary };
  pendingRelease?: { version: string; buildNumber: string };
  /** `status` is the live status of the release carrying its build, else the release file's status. */
  latestPublished?: { version: string; rolloutStep: number; rolloutPct: number; status: string };
}

export interface DashboardData {
  generatedAt: string;
  apps: AppView[];
}

export const cacheRoot = () => process.env.STOREHUB_CACHE_DIR || join(homedir(), '.cache', 'storehub');
const cachePath = (appId: string) => join(cacheRoot(), 'live', `${safeSegment('appId', appId)}.json`);

/** The cached live state for an app, or null when there is none or it is invalid. Never reads Play. */
export async function readCache(appId: string): Promise<{ fetchedAt: string; state: PlayLiveState } | null> {
  try {
    const v = JSON.parse(await readFile(cachePath(appId), 'utf8'));
    const ok = v && typeof v.fetchedAt === 'string' && v.state && typeof v.state === 'object' && v.state.listings && typeof v.state.listings === 'object';
    return ok ? v : null;
  } catch {
    return null;
  }
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The live Play state for an app, from the cache unless `refresh` is set or nothing is cached. A failed
 * read keeps the old cache (if any) and reports the error message only. The cache holds image URLs, never
 * credentials.
 */
export async function readLiveCached(
  appId: string,
  load: () => Promise<PlayLiveState>,
  o: { refresh: boolean; now: () => string },
): Promise<{ state: PlayLiveState | null; fetchedAt: string | null; error?: string }> {
  const cached = await readCache(appId);
  if (cached && !o.refresh) return { state: cached.state, fetchedAt: cached.fetchedAt };
  try {
    const state = await load();
    const fetchedAt = o.now();
    try {
      const path = cachePath(appId);
      await mkdir(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify({ fetchedAt, state }), 'utf8');
      await rename(tmp, path);
    } catch {
      // A cache that cannot be written must not lose the state just read.
    }
    return { state, fetchedAt };
  } catch (e) {
    return { state: cached?.state ?? null, fetchedAt: cached?.fetchedAt ?? null, error: messageOf(e) };
  }
}

/** The release with the highest version code: the newest build on the track, whatever its status. */
function summarise(releases: TrackRelease[] | undefined): TrackSummary | undefined {
  if (!releases?.length) return undefined;
  const top = (r: TrackRelease) => Math.max(0, ...r.versionCodes.map(Number).filter((n) => !Number.isNaN(n)));
  const r = releases.reduce((a, b) => (top(b) >= top(a) ? b : a));
  return {
    versionCodes: r.versionCodes,
    status: r.status,
    ...(r.userFraction !== undefined ? { userFraction: r.userFraction } : {}),
    ...(r.name !== undefined ? { name: r.name } : {}),
  };
}

async function buildApp(d: CliDeps, appId: string, refresh: boolean): Promise<AppView> {
  const app = await loadApp(d.hubDir, appId);
  const play = app.stores.play;
  const appDir = join(d.hubDir, 'apps', app.id);
  const imageTypes = enabledImageTypes(app);
  // No graphics/play folder: images are not set up, so none are read from Play or the repo.
  const imagesSetUp = await hasPlayGraphics(appDir);
  const listings = await readPlayListings(appDir);
  const repoImages = imagesSetUp ? selectImages(await readRepoImages(appDir), play.languages, imageTypes) : {};
  const brand = await readBrand(d.hubDir, appDir);

  const issues: Issue[] = [
    ...checkPlayContent({ listings, requiredLanguages: play.languages, brand }),
    ...(await checkPlayImages(appDir, { languages: play.languages, defaultLanguage: play.defaultLanguage, enabled: imageTypes })),
  ];
  try {
    const scenes = await readScenes(appDir);
    const byLang: Record<Lang, CaptionFile> = {};
    for (const lang of play.languages) byLang[lang] = await readCaptions(appDir, lang);
    issues.push(...checkCaptions(scenes, byLang, play.languages));
  } catch (e) {
    // No scenes.yml: the app has not set up screenshots, nothing to check.
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      issues.push({ level: 'error', code: 'scenes-invalid', field: 'captions', message: messageOf(e) });
    }
  }

  const live = await readLiveCached(
    app.id,
    async () => readLiveState(await d.playClient(play.packageName), ['internal', 'production'], imagesSetUp ? { images: imageTypes } : {}),
    { refresh, now: d.now },
  );
  const diff = live.state ? diffPlay(live.state, { listings, images: repoImages }) : null;

  const production = live.state?.tracks.production;
  const tracks: AppView['tracks'] = {};
  const prod = summarise(production);
  if (prod) tracks.production = prod;
  const internal = summarise(live.state?.tracks.internal);
  if (internal) tracks.internal = internal;

  const releases = await listReleases(d.hubDir, app.id);
  const pending = releases.filter((r) => r.status === 'pending').at(-1);
  const last = releases.filter((r) => r.status === 'published').at(-1);
  const view: AppView = {
    id: app.id,
    name: app.name,
    defaultLanguage: play.defaultLanguage,
    languages: play.languages,
    imagesSetUp,
    live: { fetchedAt: live.fetchedAt, ...(live.error !== undefined ? { error: live.error } : {}), state: live.state },
    repo: {
      listings,
      images: Object.fromEntries(
        Object.entries(repoImages).map(([lang, byType]) => [
          lang,
          Object.fromEntries(
            Object.entries(byType).map(([t, list]) => [
              t,
              (list ?? []).map((i) => ({ file: relative(d.hubDir, i.path).split('\\').join('/'), sha256: i.sha256 })),
            ]),
          ),
        ]),
      ),
    },
    diff,
    issues,
    tracks,
  };
  if (pending) view.pendingRelease = { version: pending.version, buildNumber: pending.buildNumber };
  if (last) {
    const liveRelease = production?.find((r) => r.versionCodes.includes(last.buildNumber));
    view.latestPublished = {
      version: last.version,
      rolloutStep: last.rollout.currentIndex,
      rolloutPct: last.rollout.steps[last.rollout.currentIndex] ?? 0,
      status: liveRelease?.status ?? last.status,
    };
  }
  return view;
}

/** An app id that is not in the hub; the server maps it to 404. */
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

/** Stand-in for an app whose files cannot be read: the error is in `issues` (code app-unreadable). */
async function unreadable(d: CliDeps, id: string, e: unknown): Promise<AppView> {
  const name = await loadApp(d.hubDir, id).then((a) => a.name, () => id);
  return {
    id, name, defaultLanguage: '', languages: [], imagesSetUp: false,
    live: { fetchedAt: null, state: null },
    repo: { listings: {}, images: {} },
    diff: null,
    issues: [{ level: 'error', code: 'app-unreadable', field: 'app', message: messageOf(e) }],
    tracks: {},
  };
}

export async function getDashboardData(d: CliDeps, o: { refresh?: boolean; appId?: string }): Promise<DashboardData> {
  const all = await listApps(d.hubDir);
  if (o.appId !== undefined && !all.includes(o.appId)) throw new NotFoundError(`Unknown app: ${o.appId}`);
  const apps: AppView[] = [];
  for (const id of o.appId ? [o.appId] : all) {
    try {
      apps.push(await buildApp(d, id, o.refresh ?? false));
    } catch (e) {
      apps.push(await unreadable(d, id, e));
    }
  }
  return { generatedAt: d.now(), apps };
}
