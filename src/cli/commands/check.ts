import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { enabledImageTypes } from '../../brand/kit.js';
import { checkPlayContent, hasErrors } from '../../check/check.js';
import { checkPlayImages } from '../../check/images.js';
import { listApps, listReleases, loadApp } from '../../config/load.js';
import { readBrand } from '../../content/brand.js';
import { readPlayListings } from '../../content/listing.js';
import { readNotes } from '../../content/notes.js';
import type { Issue } from '../../types.js';
import { checkCaptions, readCaptions, Scenes } from '../../visuals/captions.js';
import { emit, formatIssue, issueCounts, type Ctx } from '../output.js';

/** Caption checks apply once scenes.yml has scenes; a missing or empty file is a hub that has not adopted screenshots. */
async function captionIssues(appDir: string, languages: string[]): Promise<Issue[]> {
  let raw: unknown;
  try {
    raw = parse(await readFile(join(appDir, 'screenshots', 'scenes.yml'), 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const list = (raw as { scenes?: unknown } | null)?.scenes;
  if (list === undefined || (Array.isArray(list) && list.length === 0)) return [];
  const scenes = Scenes.safeParse(raw);
  if (!scenes.success) {
    return [{ level: 'error', code: 'scenes-invalid', field: 'scenes', message: `screenshots/scenes.yml is invalid: ${scenes.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` }];
  }
  const byLang = Object.fromEntries(await Promise.all(languages.map(async (l) => [l, await readCaptions(appDir, l)] as const)));
  return checkCaptions(scenes.data, byLang, languages);
}

/** Checks each app's listings and, when a release is pending, its notes. No store access. */
export async function check(ctx: Ctx, appId?: string): Promise<number> {
  const { hubDir } = ctx.d;
  const results: { app: string; issues: Issue[] }[] = [];
  for (const id of appId ? [appId] : await listApps(hubDir)) {
    const app = await loadApp(hubDir, id);
    const appDir = join(hubDir, 'apps', app.id);
    const pending = (await listReleases(hubDir, app.id)).find((r) => r.status === 'pending');
    const notes = pending ? await readNotes(appDir, pending.version) : undefined;
    const issues = checkPlayContent({
      listings: await readPlayListings(appDir),
      requiredLanguages: app.stores.play.languages,
      brand: await readBrand(hubDir, appDir),
      ...(notes ? { notes } : {}),
    });
    issues.push(
      ...(await checkPlayImages(appDir, { languages: app.stores.play.languages, defaultLanguage: app.stores.play.defaultLanguage, enabled: enabledImageTypes(app) })),
      ...(await captionIssues(appDir, app.stores.play.languages)),
    );
    results.push({ app: app.id, issues });
  }
  const ok = !results.some((r) => hasErrors(r.issues));
  emit(ctx, { ok, apps: results }, results.length === 0 ? 'No apps in the hub.' : results.flatMap((r) =>
    r.issues.length === 0 ? [`✓ ${r.app}: all checks pass`] : [`${hasErrors(r.issues) ? '✗' : '✓'} ${r.app}: ${issueCounts(r.issues)}`, ...r.issues.map(formatIssue)]));
  return ok ? 0 : 1;
}
