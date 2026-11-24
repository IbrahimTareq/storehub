import { describe, expect, it } from 'vitest';
import { parseCommit, userFacingCommits } from '../../src/git/commits.js';

describe('parseCommit', () => {
  it('parses type, scope, breaking marker and subject', () => {
    const p = parseCommit({ sha: 'a', message: 'feat(cast)!: reconnect to speaker\n\nbody' });
    expect(p).toMatchObject({
      type: 'feat',
      scope: 'cast',
      breaking: true,
      subject: 'reconnect to speaker',
      userFacing: true,
    });
  });

  it('treats feat and fix without scope as user-facing', () => {
    expect(parseCommit({ sha: 'a', message: 'fix: crash' })).toMatchObject({ scope: null, breaking: false, userFacing: true });
  });

  it('drops chore commits', () => {
    expect(parseCommit({ sha: 'a', message: 'chore: bump deps' }).userFacing).toBe(false);
  });

  it('honours a user-facing: true body line', () => {
    expect(parseCommit({ sha: 'a', message: 'refactor: x\n\nuser-facing: true' }).userFacing).toBe(true);
  });

  it('parses non-conventional messages as type null', () => {
    const p = parseCommit({ sha: 'a', message: "Merge branch 'x'" });
    expect(p.type).toBeNull();
    expect(p.userFacing).toBe(false);
    expect(p.subject).toBe("Merge branch 'x'");
  });
});

describe('userFacingCommits', () => {
  it('keeps only user-facing commits', () => {
    const out = userFacingCommits([
      { sha: '1', message: 'feat: a' },
      { sha: '2', message: 'chore: b' },
      { sha: '3', message: 'fix: c' },
    ]);
    expect(out.map((c) => c.sha)).toEqual(['1', '3']);
  });
});
