import { describe, expect, it } from 'vitest';
import { nextVersion } from '../../src/version/version.js';
import type { ParsedCommit } from '../../src/git/commits.js';

function c(type: string | null, over: Partial<ParsedCommit> = {}): ParsedCommit {
  return { sha: 'a', message: `${type}: x`, type, scope: null, subject: 'x', breaking: false, userFacing: true, ...over } as ParsedCommit;
}

describe('nextVersion', () => {
  it('bumps minor for a user-facing feat', () => {
    expect(nextVersion('1.0.0', [c('feat')])).toBe('1.1.0');
    expect(nextVersion('1.2.3', [c('feat')])).toBe('1.3.0');
  });
  it('bumps patch for a fix', () => {
    expect(nextVersion('1.0.0', [c('fix')])).toBe('1.0.1');
    expect(nextVersion('1.2.3', [c('fix')])).toBe('1.2.4');
  });
  it('bumps patch for no commits', () => {
    expect(nextVersion('1.0.0', [])).toBe('1.0.1');
  });
  it('ignores a feat that is not user-facing', () => {
    expect(nextVersion('1.0.0', [c('feat', { userFacing: false })])).toBe('1.0.1');
  });
  it('treats a breaking user-facing change as minor (no major bumps in phase 1)', () => {
    expect(nextVersion('1.0.0', [c('fix', { breaking: true })])).toBe('1.1.0');
    expect(nextVersion('1.0.0', [c('fix', { breaking: true, userFacing: false })])).toBe('1.0.1');
    expect(nextVersion('1.0.0', [c('feat', { breaking: true })])).toBe('1.1.0');
  });
  it('throws on a version that is not x.y.z', () => {
    for (const v of ['1.0', '1.0.0.0', 'v1.0.0', '1.0.x', '', '1.0.0-beta']) {
      expect(() => nextVersion(v, [])).toThrow(`Version ${v} is not x.y.z`);
    }
  });
});
