import { describe, expect, it } from 'vitest';
import { diffPlay, renderDiffMarkdown } from '../../src/diff/diff.js';
import type { RepoImages } from '../../src/content/images.js';
import type { LiveImage, PlayLiveState, PlayListings } from '../../src/types.js';

const listings: PlayListings = {
  'en-US': { title: 'T', shortDescription: 'S', fullDescription: 'F' },
};
const live: PlayLiveState = { details: { defaultLanguage: 'en-US' }, listings, tracks: {} };

describe('diffPlay', () => {
  it('is empty for an identical repo', () => {
    expect(diffPlay(live, { listings: structuredClone(listings) })).toEqual({
      listingChanges: [], newLanguages: [], liveOnlyLanguages: [], imageChanges: [],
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

const img = (sha: string): LiveImage => ({ id: `id-${sha}`, sha256: sha, url: `https://play/${sha}` });
const rimg = (sha: string, path = `/hub/${sha}.png`) => ({ path, sha256: sha });
const withImages = (images: NonNullable<PlayLiveState['images']>): PlayLiveState => ({ ...live, images });

describe('diffPlay images', () => {
  const liveImgs = withImages({ 'en-US': { phoneScreenshots: ['a', 'b'].map(img), icon: [img('i')] } });

  it('lists no change when the ordered hashes match', () => {
    const repo: RepoImages = { 'en-US': { phoneScreenshots: [rimg('a'), rimg('b')], icon: [rimg('i')] } };
    expect(diffPlay(liveImgs, { listings, images: repo }).imageChanges).toEqual([]);
  });

  it('leaves a live type with no local folder alone', () => {
    const l = withImages({ 'en-US': { featureGraphic: [img('f')], icon: [img('i')] } });
    const repo: RepoImages = { 'en-US': { icon: [rimg('i')] } };
    expect(diffPlay(l, { listings, images: repo }).imageChanges).toEqual([]);
  });

  it('lists reordered screenshots as one change', () => {
    const repo: RepoImages = { 'en-US': { phoneScreenshots: [rimg('b'), rimg('a')], icon: [rimg('i')] } };
    expect(diffPlay(liveImgs, { listings, images: repo }).imageChanges).toEqual([
      { lang: 'en-US', type: 'phoneScreenshots', live: ['a', 'b'], repo: ['b', 'a'] },
    ]);
  });

  it('lists a type with no live images, and nothing without repo images', () => {
    const repo: RepoImages = { 'en-US': { featureGraphic: [rimg('f')] } };
    expect(diffPlay(live, { listings, images: repo }).imageChanges).toEqual([
      { lang: 'en-US', type: 'featureGraphic', live: [], repo: ['f'] },
    ]);
    expect(diffPlay(liveImgs, { listings }).imageChanges).toEqual([]);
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

  const shots = withImages({ 'en-US': { phoneScreenshots: ['a', 'b', 'c', 'd'].map(img) } });
  const repoShots: RepoImages = { 'en-US': { phoneScreenshots: ['a', 'x', 'c', 'd', 'e'].map((h) => rimg(h)) } };

  it('renders an Images section with counts and thumbnails from imageBaseUrl', () => {
    const md = renderDiffMarkdown('muazzin', diffPlay(shots, { listings, images: repoShots }), {
      imageBaseUrl: 'https://github.com/o/hub/blob/feat',
    });
    expect(md).toContain('### Images');
    expect(md).toContain('en-US phoneScreenshots: 4 → 5 (2 changed)');
    expect(md).toContain('?raw=true');
    expect(md).toContain('<img width="120" src="https://github.com/o/hub/blob/feat/apps/muazzin/graphics/play/en-US/phoneScreenshots/05.png?raw=true"');
    expect(md).toContain('<details>');
  });

  it('renders counts without thumbnails when no imageBaseUrl is given, and no section without changes', () => {
    const md = renderDiffMarkdown('muazzin', diffPlay(shots, { listings, images: repoShots }));
    expect(md).toContain('en-US phoneScreenshots: 4 → 5 (2 changed)');
    expect(md).not.toContain('<img');
    expect(renderDiffMarkdown('muazzin', diffPlay(live, { listings }))).not.toContain('### Images');
  });
});
