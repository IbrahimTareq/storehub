import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { CliDeps } from './deps.js';
import { CliRefusal } from './output.js';
import { mustRun } from './run.js';

const exists = (p: string) => access(p).then(() => true, () => false);

/**
 * Commits the apps' bot-maintained state (ledger and release files) in the hub and pushes, only when
 * something changed. The message gets ` [skip ci]` so the commit triggers no workflow.
 */
export async function commitState(d: CliDeps, appIds: string[], message: string): Promise<boolean> {
  const paths: string[] = [];
  for (const id of appIds) {
    for (const sub of ['state', 'releases']) {
      const rel = `apps/${id}/${sub}`;
      if (await exists(join(d.hubDir, rel))) paths.push(rel);
    }
  }
  if (paths.length === 0) return false;
  const cwd = d.hubDir;
  await mustRun(d.run, 'git', ['add', '--', ...paths], { cwd });
  const staged = await d.run('git', ['diff', '--cached', '--quiet'], { cwd });
  if (staged.code === 0) return false;
  await mustRun(d.run, 'git', ['commit', '-m', `${message} [skip ci]`], { cwd });
  // The checkout may be stale (another run pushed meanwhile): rebase, push, and retry once.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const pulled = await d.run('git', ['pull', '--rebase'], { cwd });
    if (pulled.code !== 0) await d.run('git', ['rebase', '--abort'], { cwd });
    else if ((await d.run('git', ['push'], { cwd })).code === 0) return true;
  }
  throw new CliRefusal(
    `State changes for ${appIds.join(', ')} could not be pushed; the store change WAS applied. Run storehub publish again to record it.`,
  );
}

/** Runs `work`, then commits whatever state it left, even when it failed part-way (a failed push then exits 1). */
export async function withStateCommit<T>(d: CliDeps, appIds: string[], message: string, work: () => Promise<T>): Promise<T> {
  let result: T;
  try {
    result = await work();
  } catch (e) {
    try {
      await commitState(d, appIds, message);
    } catch {
      // The original failure matters more than a failed commit of partial state.
    }
    throw e;
  }
  await commitState(d, appIds, message);
  return result;
}
