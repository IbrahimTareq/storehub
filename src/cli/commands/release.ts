import { hasErrors } from '../../check/check.js';
import { prepareRelease } from '../../lanes/release.js';
import { laneDeps } from '../deps.js';
import { emit, formatIssue, issueCounts, type Ctx } from '../output.js';

export async function release(ctx: Ctx, appId: string, o: { build?: string; dryRun?: boolean }): Promise<number> {
  const deps = await laneDeps(ctx.d, appId);
  const r = await prepareRelease(deps, { appId, ...(o.build !== undefined ? { buildNumber: o.build } : {}), dryRun: Boolean(o.dryRun) });
  emit(ctx, r, o.dryRun
    ? r.body
    : [
        `Opened ${r.prUrl} releasing ${appId} ${r.version} (build ${r.buildNumber}).`,
        ...(r.issues.length ? [`Checks: ${issueCounts(r.issues)}`, ...r.issues.map(formatIssue)] : []),
      ]);
  return hasErrors(r.issues) ? 1 : 0;
}
