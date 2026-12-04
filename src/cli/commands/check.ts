import { join } from 'node:path';
import { enabledImageTypes } from '../../brand/kit.js';
import { checkPlayContent, hasErrors } from '../../check/check.js';
import { checkPlayImages } from '../../check/images.js';
import { listApps, listReleases, loadApp } from '../../config/load.js';
import { readBrand } from '../../content/brand.js';
import { readPlayListings } from '../../content/listing.js';
import { readNotes } from '../../content/notes.js';
import type { Issue } from '../../types.js';
import { captionIssuesForApp } from '../../visuals/captions.js';
import { emit, formatIssue, issueCounts, type Ctx } from '../output.js';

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
      ...(await captionIssuesForApp(appDir, app.stores.play.languages)),
    );
    results.push({ app: app.id, issues });
  }
  const ok = !results.some((r) => hasErrors(r.issues));
  emit(ctx, { ok, apps: results }, results.length === 0 ? 'No apps in the hub.' : results.flatMap((r) =>
    r.issues.length === 0 ? [`✓ ${r.app}: all checks pass`] : [`${hasErrors(r.issues) ? '✗' : '✓'} ${r.app}: ${issueCounts(r.issues)}`, ...r.issues.map(formatIssue)]));
  return ok ? 0 : 1;
}
