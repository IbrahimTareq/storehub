import { describe, expect, it } from 'vitest';
import { checkPlayContent, hasErrors } from '../../src/check/check.js';
import { PLAY_SPEC } from '../../src/specs/play.js';
import type { PlayListing, PlayListings } from '../../src/types.js';

const brand = { raw: '', neverSay: ['cheap'] };
const clean: PlayListing = {
  title: 'Muazzin: Prayer Times',
  shortDescription: 'Accurate prayer times and a gentle athan.',
  fullDescription: 'Muazzin gives you accurate prayer times wherever you are.',
};
const run = (listings: PlayListings, extra: Partial<Parameters<typeof checkPlayContent>[0]> = {}) =>
  checkPlayContent({ listings, requiredLanguages: Object.keys(listings), brand, ...extra });
const en = (over: Partial<PlayListing>): PlayListings => ({ 'en-US': { ...clean, ...over } });

describe('checkPlayContent', () => {
  it('returns [] for a clean fixture', () => {
    expect(run({ 'en-US': clean }, { notes: { 'en-US': 'Bug fixes.' } })).toEqual([]);
  });

  it('flags a title over the limit', () => {
    const limit = PLAY_SPEC.limits.title.value;
    const issues = run(en({ title: 'x'.repeat(limit + 1) }));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ level: 'error', code: 'too-long', field: 'title', lang: 'en-US' });
    expect(issues[0]!.message).toContain(String(limit + 1));
    expect(issues[0]!.message).toContain(String(limit));
  });

  it('accepts a title exactly at the limit', () => {
    expect(run(en({ title: 'x'.repeat(PLAY_SPEC.limits.title.value) }))).toEqual([]);
  });

  it('flags notes over the limit', () => {
    const limit = PLAY_SPEC.limits.releaseNotes.value;
    const issues = run({ 'en-US': clean }, { notes: { 'en-US': 'n'.repeat(limit + 1) } });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ level: 'error', code: 'too-long', field: 'releaseNotes', lang: 'en-US' });
  });

  it('flags a missing required language, also for notes', () => {
    const issues = run({ 'en-US': clean }, { requiredLanguages: ['en-US', 'ar'], notes: { 'en-US': 'Fixes.' } });
    expect(issues.filter((i) => i.code === 'missing-language').map((i) => [i.field, i.lang])).toEqual([
      ['listing', 'ar'],
      ['releaseNotes', 'ar'],
    ]);
    expect(hasErrors(issues)).toBe(true);
  });

  it('does not check notes languages when notes are not given', () => {
    const issues = run({ 'en-US': clean }, { requiredLanguages: ['en-US', 'ar'] });
    expect(issues.filter((i) => i.field === 'releaseNotes')).toEqual([]);
  });

  it('flags empty fields after trimming', () => {
    const issues = run(en({ shortDescription: '   ' }));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ level: 'error', code: 'empty-field', field: 'shortDescription' });
  });

  it.each(['TODO', 'tbd', 'Lorem Ipsum dolor', 'Hello {{name}}'])('flags placeholder %s', (text) => {
    const issues = run(en({ fullDescription: text }));
    expect(issues.map((i) => [i.code, i.field])).toEqual([['placeholder', 'fullDescription']]);
  });

  it.each(['Keep your todos', 'Follow us on Mastodon', 'TBDs and TODOs'])('does not flag %j as a placeholder', (text) => {
    expect(run(en({ fullDescription: text }))).toEqual([]);
  });

  it.each(['TODO: write this', 'Price: TBD.', '(todo)'])('flags %j as a placeholder', (text) => {
    expect(run(en({ fullDescription: text })).map((i) => i.code)).toEqual(['placeholder']);
  });

  it('counts an Arabic title in UTF-16 units: 30 passes, 31 fails', () => {
    const t30 = 'مؤذن مواقيت الصلاة والأذان كل '.slice(0, 30);
    expect(t30.length).toBe(30);
    expect(run({ ar: { ...clean, title: t30 } })).toEqual([]);
    const issues = run({ ar: { ...clean, title: `${t30}ة` } });
    expect(issues.map((i) => [i.code, i.field, i.lang])).toEqual([['too-long', 'title', 'ar']]);
  });

  it('counts an emoji as 2 in the short description: 80 units pass, 81 fail', () => {
    const base = 'Prayer times with a gentle athan 🕌 ';
    const s80 = base + 'x'.repeat(80 - base.length);
    expect(s80.length).toBe(80);
    expect([...s80].length).toBe(79);
    expect(run(en({ shortDescription: s80 }))).toEqual([]);
    const issues = run(en({ shortDescription: `${s80}x` }));
    expect(issues.map((i) => [i.code, i.field])).toEqual([['too-long', 'shortDescription']]);
  });

  it('banned claim in title is an error, in full description a warning', () => {
    const t = run(en({ title: 'Best Athan app' }));
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ level: 'error', code: 'banned-claim', field: 'title' });
    const f = run(en({ fullDescription: 'Best Athan app' }));
    expect(f[0]).toMatchObject({ level: 'warning', code: 'banned-claim', field: 'fullDescription' });
    expect(hasErrors(f)).toBe(false);
  });

  it('banned claim in shortDescription and notes is a warning', () => {
    const s = run(en({ shortDescription: 'Best Athan app' }));
    expect(s[0]).toMatchObject({ level: 'warning', code: 'banned-claim', field: 'shortDescription' });
    const n = run({ 'en-US': clean }, { notes: { 'en-US': 'Now free for everyone' } });
    expect(n[0]).toMatchObject({ level: 'warning', code: 'banned-claim', field: 'releaseNotes' });
  });

  it.each(['bestow', 'stop', 'laptop', 'wholesale', 'freedom'])('does not match %s as a whole word', (w) => {
    expect(run(en({ fullDescription: `We ${w} it` }))).toEqual([]);
  });

  it('matches phrases that start with non-word characters', () => {
    const issues = run(en({ title: '#1 Athan' }));
    expect(issues.map((i) => [i.code, i.level, i.field])).toEqual([['banned-claim', 'error', 'title']]);
  });

  it('matches multi-word phrases case-insensitively', () => {
    expect(run(en({ shortDescription: 'DOWNLOAD NOW today' }))[0]).toMatchObject({ code: 'banned-claim' });
  });

  it('flags never-say phrases in any field and in notes', () => {
    const issues = run(en({ fullDescription: 'A Cheap app' }), { notes: { 'en-US': 'cheap fix' } });
    expect(issues.map((i) => [i.code, i.level, i.field])).toEqual([
      ['never-say', 'error', 'fullDescription'],
      ['never-say', 'error', 'releaseNotes'],
    ]);
  });
});

describe('hasErrors', () => {
  it('is true only when an error is present', () => {
    expect(hasErrors([])).toBe(false);
    expect(hasErrors([{ level: 'warning', code: 'x', field: 'title', message: 'm' }])).toBe(false);
    expect(hasErrors([{ level: 'error', code: 'x', field: 'title', message: 'm' }])).toBe(true);
  });
});
