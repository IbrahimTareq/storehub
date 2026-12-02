import { rolloutHalt, rolloutNext, rolloutResume } from '../../lanes/rollout.js';
import { laneDeps } from '../deps.js';
import { withStateCommit } from '../git.js';
import { CliRefusal, emit, type Ctx } from '../output.js';

const ACTIONS = { next: rolloutNext, halt: rolloutHalt, resume: rolloutResume } as const;

export async function rollout(ctx: Ctx, appId: string, action: string): Promise<number> {
  if (!Object.hasOwn(ACTIONS, action)) throw new CliRefusal(`Unknown rollout action ${JSON.stringify(action)}; use next, halt or resume`);
  const deps = await laneDeps(ctx.d, appId);
  const r = await withStateCommit(ctx.d, [appId], `chore(${appId}): rollout ${action}`, () =>
    ACTIONS[action as keyof typeof ACTIONS](deps, appId));
  emit(ctx, { app: appId, ...r }, `${appId} production rollout: ${Math.round(r.fraction * 100)}% (${r.status}).`);
  return 0;
}
