import { describe, expect, it } from 'vitest';
import { diffPlay, renderDiffMarkdown } from '../../src/diff/diff.js';
import type { PlayLiveState, PlayListings } from '../../src/types.js';

const listings: PlayListings = {
  'en-US': { title: 'T', shortDescription: 'S', fullDescription: 'F' },
};
const live: PlayLiveState = { details: { defaultLanguage: 'en-US' }, listings, tracks: {} };

describe('diffPlay', () => {
  it('is empty for an identical repo', () => {
    expect(diffPlay(live, { listings: structuredClone(listings) })).toEqual({
      listingChanges: [], newLanguages: [], liveOnlyLanguages: [],
    });
  });

  it('lists exactly the changed field', () => {
    const repo = { 'en-US': { ...listings['en-US']!, shortDescription: 'S2' } };
    const d = diffPlay(live, { listings: repo });
    expect(d.listingChanges).toEqual([{ lang: 'en-US', field: 'shortDescription', live: 'S', repo: 'S2' }]);
  });

  it('reports live-only languages', () => {
    const l = { ...listings, 'fr-FR': { title: 'a', shortDescription: 'b', fullDescription: 'c' } };
    const d = diffPlay({ ...live, listings: l }, { listings });
    expect(d.liveOnlyLanguages).toEqual(['fr-FR']);
    expect(d.listingChanges).toEqual([]);
  });

  it('reports new languages with every field and live null', () => {
    const repo = { ...listings, de: { title: 'x', shortDescription: 'y', fullDescription: 'z' } };
    const d = diffPlay(live, { listings: repo });
    expect(d.newLanguages).toEqual(['de']);
    expect(d.listingChanges).toHaveLength(3);
    expect(d.listingChanges.every((c) => c.lang === 'de' && c.live === null)).toBe(true);
  });
});

describe('renderDiffMarkdown', () => {
  const repo = { 'en-US': { ...listings['en-US']!, shortDescription: 'Brand new text' } };
  const d = diffPlay(live, { listings: repo });

  it('renders a before/after table row with the new text', () => {
    const md = renderDiffMarkdown('app', d);
    expect(md).toContain('| short description |');
    expect(md).toContain('Brand new text');
    expect(md).toContain('Before');
    expect(md).toContain('After');
  });

  it('escapes pipes and newlines in cells', () => {
    const r = { 'en-US': { ...listings['en-US']!, title: 'a|b\nc' } };
    const md = renderDiffMarkdown('app', diffPlay(live, { listings: r }));
    expect(md).toContain('a\\|b<br>c');
  });

  it('puts fields over 300 chars in a details block', () => {
    const long = 'x'.repeat(301);
    const r = { 'en-US': { ...listings['en-US']!, fullDescription: long } };
    const md = renderDiffMarkdown('app', diffPlay(live, { listings: r }));
    expect(md).toContain('<details>');
    expect(md).toContain(long);
  });

  it('renders notes and issues grouped by level, omitting empty groups', () => {
    const md = renderDiffMarkdown('app', d, {
      notes: { version: '1.2.0', notes: { 'en-US': 'Fixed bugs', ar: 'x' } },
      issues: [{ level: 'warning', code: 'w', field: 'title', message: 'careful' }],
    });
    expect(md).toContain('Release notes 1.2.0');
    expect(md).toContain('en-US');
    expect(md).toContain('Fixed bugs');
    expect(md).toContain('Warnings');
    expect(md).toContain('careful');
    expect(md).not.toContain('Errors');
  });

  it('says so when there are no changes', () => {
    expect(renderDiffMarkdown('app', diffPlay(live, { listings }))).toContain('No listing changes.');
  });

  it('marks new languages and lists live-only languages', () => {
    const repo = { de: { title: 'x', shortDescription: 'y', fullDescription: 'z' } };
    const md = renderDiffMarkdown('app', diffPlay(live, { listings: repo }));
    expect(md).toContain('### de (new language)');
    expect(md).toContain('Live on Play but not in the repo: en-US');
  });

  it('renders an Errors section', () => {
    const md = renderDiffMarkdown('app', d, { issues: [{ level: 'error', code: 'e', field: 'title', message: 'bad' }] });
    expect(md).toContain('### Errors');
    expect(md).not.toContain('Warnings');
  });

  it('uses details only above 300 characters', () => {
    const at = (n: number) => renderDiffMarkdown('app', diffPlay(live, {
      listings: { 'en-US': { ...listings['en-US']!, fullDescription: 'y'.repeat(n) } },
    }));
    expect(at(300)).not.toContain('<details>');
    expect(at(301)).toContain('<details>');
  });
});
