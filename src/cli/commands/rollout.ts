import { rolloutHalt, rolloutNext, rolloutResume } from '../../lanes/rollout.js';
import { laneDeps } from '../deps.js';
import { CliRefusal, emit, type Ctx } from '../output.js';

const ACTIONS = { next: rolloutNext, halt: rolloutHalt, resume: rolloutResume } as const;

export async function rollout(ctx: Ctx, appId: string, action: string): Promise<number> {
  if (!Object.hasOwn(ACTIONS, action)) throw new CliRefusal(`Unknown rollout action ${JSON.stringify(action)}; use next, halt or resume`);
  const r = await ACTIONS[action as keyof typeof ACTIONS](await laneDeps(ctx.d, appId), appId);
  emit(ctx, { app: appId, ...r }, [
    `${appId} production rollout: ${Math.round(r.fraction * 100)}% (${r.status}).`,
    `Commit apps/${appId}/releases to record the step.`,
  ]);
  return 0;
}
