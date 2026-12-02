import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { insertNotifyJob, regionDiff } from '../../src/cli/notify-job.js';

const TEMPLATE = 'storehub_notify:\n  needs: [android_build, android_submit]\n  steps:\n    - run: echo ${{ needs.android_build.outputs.build_id }}\n';

describe('insertNotifyJob', () => {
  it('prefers the android-platform submit job, renames the job references and handles a last job without a newline', () => {
    const wf = [
      'jobs:',
      '    ios_submit:',
      '        type: submit',
      '        params: { platform: ios, profile: production }',
      '    build_a:',
      '        type: build',
      '    submit_a:',
      '        needs: [build_a]',
      '        type: submit',
      '        params:',
      '            platform: android',
      '            build_id: ${{ needs.build_a.outputs.build_id }}',
    ].join('\n');
    const r = insertNotifyJob(wf, TEMPLATE);
    expect(r.kind).toBe('inserted');
    if (r.kind !== 'inserted') return;
    expect(r).toMatchObject({ submitJob: 'submit_a', buildJob: 'build_a' });
    const jobs = (parse(r.text) as { jobs: Record<string, { needs?: string[]; steps?: { run: string }[] }> }).jobs;
    expect(Object.keys(jobs)).toEqual(['ios_submit', 'build_a', 'submit_a', 'storehub_notify']);
    expect(jobs.storehub_notify!.needs).toEqual(['build_a', 'submit_a']);
    expect(jobs.storehub_notify!.steps![0]!.run).toBe('echo ${{ needs.build_a.outputs.build_id }}');
    expect(r.text.startsWith(wf)).toBe(true);
  });

  it('reports none without a matching submit job, and already when the job is there', () => {
    expect(insertNotifyJob('jobs:\n  b:\n    type: build\n', TEMPLATE)).toEqual({ kind: 'none' });
    expect(insertNotifyJob('not: [valid', TEMPLATE)).toEqual({ kind: 'none' });
    expect(insertNotifyJob('jobs:\n  storehub_notify:\n    steps: []\n', TEMPLATE)).toEqual({ kind: 'already' });
  });
});

describe('regionDiff', () => {
  it('shows inserted lines with context', () => {
    expect(regionDiff('f.yml', 'a\nb\nc', 'a\nb\nx\ny\nc')).toBe(
      ['--- a/f.yml', '+++ b/f.yml', '@@ -1,3 +1,5 @@', ' a', ' b', '+x', '+y', ' c'].join('\n'),
    );
  });
});
