import { isMap, isScalar, isSeq, parse, parseDocument, type Pair, type YAMLMap } from 'yaml';

export const NOTIFY_JOB = 'storehub_notify';

export type InsertResult =
  | { kind: 'inserted'; text: string; submitJob: string; buildJob: string }
  | { kind: 'already' }
  | { kind: 'none' };

const get = (m: unknown, key: string): unknown => (isMap(m) ? (m as YAMLMap).get(key, true) : undefined);
const val = (m: unknown, key: string): unknown => {
  const n = get(m, key);
  return isScalar(n) ? n.value : n;
};

/** The job that submits Android production builds: `type: submit` with `platform: android` or `profile: production`. */
function findSubmit(jobs: YAMLMap): Pair | undefined {
  const submits = jobs.items.filter((p) => val(p.value, 'type') === 'submit');
  return (
    submits.find((p) => val(get(p.value, 'params'), 'platform') === 'android') ??
    submits.find((p) => val(get(p.value, 'params'), 'profile') === 'production')
  );
}

function buildJobOf(submit: Pair): string | undefined {
  const buildId = val(get(submit.value, 'params'), 'build_id');
  const m = typeof buildId === 'string' ? /needs\.([\w-]+)\.outputs\.build_id/.exec(buildId) : null;
  if (m) return m[1];
  const needs = get(submit.value, 'needs');
  const first = isSeq(needs) ? needs.items[0] : needs;
  return isScalar(first) ? String(first.value) : undefined;
}

/**
 * Inserts the notify job (template text, job at column 0) right after the Android submit job, as text,
 * so every other byte of the workflow (comments included) is unchanged.
 */
export function insertNotifyJob(workflow: string, template: string): InsertResult {
  const doc = parseDocument(workflow);
  if (doc.errors.length > 0) return { kind: 'none' };
  const jobs = doc.get('jobs', true);
  if (!isMap(jobs)) return { kind: 'none' };
  if (jobs.has(NOTIFY_JOB) || workflow.includes('storehub-build')) return { kind: 'already' };
  const submit = findSubmit(jobs);
  const buildJob = submit ? buildJobOf(submit) : undefined;
  if (!submit || !buildJob || !isScalar(submit.key) || !submit.key.range || !(submit.value as YAMLMap).range) {
    return { kind: 'none' };
  }
  const submitJob = String(submit.key.value);

  const keyStart = submit.key.range[0];
  const indent = ' '.repeat(keyStart - (workflow.lastIndexOf('\n', keyStart - 1) + 1));
  const valueEnd = (submit.value as YAMLMap).range![1];
  let last = valueEnd - 1;
  while (last > keyStart && /\s/.test(workflow[last]!)) last--;
  const nl = workflow.indexOf('\n', last);
  const at = nl === -1 ? workflow.length : nl;

  const job = template
    .replace(/\bandroid_submit\b/g, submitJob)
    .replace(/\bandroid_build\b/g, buildJob)
    .trimEnd()
    .split('\n')
    .map((l) => (l.trim() === '' ? '' : indent + l))
    .join('\n');
  const text = `${workflow.slice(0, at)}\n\n${job}${workflow.slice(at)}`;

  const check = parse(text) as { jobs?: Record<string, unknown> };
  if (!check?.jobs?.[NOTIFY_JOB]) throw new Error('Inserting the notify job produced an invalid workflow');
  return { kind: 'inserted', text, submitJob, buildJob };
}

/** A unified diff of a change confined to one region (enough for an insertion). */
export function regionDiff(path: string, before: string, after: string, context = 3): string {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const from = Math.max(0, start - context);
  const toA = Math.min(a.length, endA + context);
  const toB = Math.min(b.length, endB + context);
  return [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${from + 1},${toA - from} +${from + 1},${toB - from} @@`,
    ...a.slice(from, start).map((l) => ` ${l}`),
    ...a.slice(start, endA).map((l) => `-${l}`),
    ...b.slice(start, endB).map((l) => `+${l}`),
    ...a.slice(endA, toA).map((l) => ` ${l}`),
  ].join('\n');
}
