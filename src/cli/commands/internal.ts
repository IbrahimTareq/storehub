import { LedgerBuild } from '../../config/schema.js';
import { handleBuild } from '../../lanes/internal.js';
import { laneDeps } from '../deps.js';
import { withStateCommit } from '../git.js';
import { emit, type Ctx } from '../output.js';

const BuildEvent = LedgerBuild.pick({ app: true, platform: true, version: true, buildNumber: true, commitSha: true });

export async function internal(ctx: Ctx, payload: string): Promise<number> {
  let raw: unknown;
  try {
    raw = JSON.parse(payload);
  } catch {
    throw new Error('--payload is not valid JSON');
  }
  const parsed = BuildEvent.safeParse(raw);
  if (!parsed.success) throw new Error(`--payload is not a build event: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  const e = parsed.data;
  const deps = await laneDeps(ctx.d, e.app);
  const r = await withStateCommit(ctx.d, [e.app], `chore(${e.app}): record build ${e.buildNumber}`, () => handleBuild(deps, e));
  emit(ctx, { app: e.app, buildNumber: e.buildNumber, ...r }, [
    r.status === 'duplicate'
      ? `Build ${e.buildNumber} of ${e.app} was already recorded.`
      : r.notOnInternal
        ? `Recorded build ${e.buildNumber} of ${e.app} ${e.version}, but it was not found on the internal track; no tester notes were attached.`
        : `Recorded build ${e.buildNumber} of ${e.app} ${e.version}${r.usedFallback ? ' with the neutral tester notes' : ''}.`,
    ...(r.issueUrl ? [`Opened ${r.issueUrl}`] : []),
  ]);
  // The ledger is already committed; exit 1 so the workflow run shows red.
  return r.notOnInternal ? 1 : 0;
}
