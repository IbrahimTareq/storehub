import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { CliDeps } from './deps.js';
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
  await mustRun(d.run, 'git', ['push'], { cwd });
  return true;
}

/** Runs `work`, then commits whatever state it left, even when it failed part-way. */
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
