import { describe, expect, it } from 'vitest';
import { countChars } from '../../src/specs/count.js';
import { PLAY_SPEC } from '../../src/specs/play.js';

describe('countChars', () => {
  it('counts Arabic letters', () => expect(countChars('الفجر')).toBe(5));
  it('counts an emoji as 2 UTF-16 units', () => expect(countChars('Athan 🔔')).toBe(8));
});

describe('PLAY_SPEC', () => {
  const entries = [...Object.values(PLAY_SPEC.limits), PLAY_SPEC.bannedClaims];
  it('every entry has an https source and a dated verification', () => {
    for (const e of entries) {
      expect(e.source.startsWith('https://')).toBe(true);
      expect(e.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
  it('has the title limit', () => expect(PLAY_SPEC.limits.title.value).toBe(30));
  it('encodes banned-claim severity per field', () => {
    expect(PLAY_SPEC.bannedClaims.value.errorFields).toEqual(['title']);
    expect(PLAY_SPEC.bannedClaims.value.warningFields).toEqual(['shortDescription', 'fullDescription', 'releaseNotes']);
  });
});
