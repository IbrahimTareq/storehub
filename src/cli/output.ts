import type { Issue } from '../types.js';
import type { CliDeps } from './deps.js';

/** A refusal the user can act on: exit code 1, message only. */
export class CliRefusal extends Error {}

export interface Ctx { d: CliDeps; json: boolean }

/** Prints `data` as JSON with --json, otherwise the human text. */
export function emit(ctx: Ctx, data: unknown, human: string | string[]): void {
  if (ctx.json) {
    ctx.d.stdout(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  const text = Array.isArray(human) ? human.join('\n') : human;
  ctx.d.stdout(text.endsWith('\n') ? text : `${text}\n`);
}

export function printError(ctx: Ctx, message: string): void {
  if (ctx.json) ctx.d.stdout(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
  else ctx.d.stderr(`${message}\n`);
}

export const formatIssue = (i: Issue): string =>
  `  ${i.level === 'error' ? '✗' : '!'} ${i.lang ? `${i.lang} ` : ''}${i.field}: ${i.message} (${i.code})`;

export function issueCounts(issues: Issue[]): string {
  const errors = issues.filter((i) => i.level === 'error').length;
  const warnings = issues.length - errors;
  return `${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`;
}
