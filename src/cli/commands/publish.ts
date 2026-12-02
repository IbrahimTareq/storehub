import { listApps } from '../../config/load.js';
import { publishApp, type PublishHubResult } from '../../lanes/publish.js';
import { laneDeps } from '../deps.js';
import { withStateCommit } from '../git.js';
import { CliRefusal, emit, type Ctx } from '../output.js';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * One app with --app (a refusal exits 1), otherwise every app in turn (failures are collected). Not on
 * a dry-run, the state and release files that changed are committed with [skip ci] and pushed.
 */
export async function publish(ctx: Ctx, o: { app?: string; dryRun?: boolean; pr?: string }): Promise<number> {
  const { d } = ctx;
  if (o.pr !== undefined && !/^[1-9]\d*$/.test(o.pr)) throw new CliRefusal(`--pr must be a PR number, got ${JSON.stringify(o.pr)}`);
  const dryRun = Boolean(o.dryRun);
  const opts = { dryRun, ...(o.pr !== undefined ? { prNumber: Number(o.pr) } : {}) };
  const apps = o.app ? [o.app] : await listApps(d.hubDir);

  const work = async (): Promise<PublishHubResult[]> => {
    if (o.app) {
      const r = await publishApp(await laneDeps(d, o.app), { appId: o.app, ...opts });
      return [{ appId: o.app, ok: !r.error, summary: r.summary, committed: r.committed, ...(r.error ? { error: r.error } : {}) }];
    }
    const results: PublishHubResult[] = [];
    for (const appId of apps) {
      try {
        const r = await publishApp(await laneDeps(d, appId), { appId, ...opts });
        results.push({ appId, ok: !r.error, summary: r.summary, committed: r.committed, ...(r.error ? { error: r.error } : {}) });
      } catch (e) {
        results.push({ appId, ok: false, summary: `Publish failed for ${appId}: ${message(e)}`, committed: false, error: message(e) });
      }
    }
    return results;
  };
  const results = dryRun ? await work() : await withStateCommit(d, apps, `chore(${apps.join(',')}): record publish`, work);
  const ok = results.every((r) => r.ok);
  emit(ctx, { ok, dryRun, results }, results.length ? results.map((r) => r.summary) : 'No apps in the hub.');
  return ok ? 0 : 1;
}
