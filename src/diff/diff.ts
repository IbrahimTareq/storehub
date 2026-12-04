import type { RepoImages } from '../content/images.js';
import type { ImageType, Issue, Lang, PlayListing, PlayLiveState, PlayListings, ReleaseNotes } from '../types.js';

export interface PlayDiff {
  listingChanges: { lang: Lang; field: keyof PlayListing; live: string | null; repo: string }[];
  newLanguages: Lang[];
  liveOnlyLanguages: Lang[];
  /** Ordered sha256 lists, live and repo, for each type the repo has and that differs. */
  imageChanges: { lang: Lang; type: ImageType; live: string[]; repo: string[] }[];
}

const IMAGE_TYPES: ImageType[] = ['phoneScreenshots', 'featureGraphic', 'icon'];

const FIELDS: (keyof PlayListing)[] = ['title', 'shortDescription', 'fullDescription'];
const LABELS: Record<keyof PlayListing, string> = {
  title: 'title', shortDescription: 'short description', fullDescription: 'full description',
};
const LONG = 300;

export function diffPlay(live: PlayLiveState, repo: { listings: PlayListings; images?: RepoImages }): PlayDiff {
  const d: PlayDiff = { listingChanges: [], newLanguages: [], liveOnlyLanguages: [], imageChanges: [] };
  for (const [lang, r] of Object.entries(repo.listings)) {
    const l = live.listings[lang];
    if (!l) d.newLanguages.push(lang);
    for (const field of FIELDS) {
      const before = l ? l[field] : null;
      if (before !== r[field]) d.listingChanges.push({ lang, field, live: before, repo: r[field] });
    }
  }
  for (const lang of Object.keys(live.listings)) {
    if (!repo.listings[lang]) d.liveOnlyLanguages.push(lang);
  }
  // A type the repo doesn't have is left alone, whatever is live.
  for (const [lang, byType] of Object.entries(repo.images ?? {})) {
    for (const type of IMAGE_TYPES) {
      const want = (byType[type] ?? []).map((i) => i.sha256);
      if (want.length === 0) continue;
      const have = (live.images?.[lang]?.[type] ?? []).map((i) => i.sha256);
      if (have.length !== want.length || have.some((h, i) => h !== want[i])) {
        d.imageChanges.push({ lang, type, live: have, repo: want });
      }
    }
  }
  return d;
}

/** The hub's file name for the i-th repo image of a type, relative to `graphics/play/<lang>/`. */
const imageFile = (type: ImageType, i: number) =>
  type === 'phoneScreenshots' ? `phoneScreenshots/${String(i + 1).padStart(2, '0')}.png` : `${type}.png`;

function renderImages(appId: string, d: PlayDiff, imageBaseUrl?: string): string[] {
  if (d.imageChanges.length === 0) return [];
  const out = ['### Images', ''];
  for (const c of d.imageChanges) {
    const changed = Array.from({ length: Math.max(c.live.length, c.repo.length) }, (_, i) => c.live[i] !== c.repo[i]).filter(Boolean).length;
    out.push(`- ${c.lang} ${c.type}: ${c.live.length} → ${c.repo.length} (${changed} changed)`);
  }
  out.push('');
  if (imageBaseUrl) {
    const base = imageBaseUrl.replace(/\/+$/, '');
    out.push('<details><summary>Image previews</summary>', '', '| Image | Repo |', '| --- | --- |');
    for (const c of d.imageChanges) {
      const imgs = c.repo.map((_, i) => {
        const url = `${base}/apps/${appId}/graphics/play/${c.lang}/${imageFile(c.type, i)}?raw=true`;
        return `<img width="120" src="${url}">`;
      });
      out.push(`| ${c.lang} ${c.type} | ${imgs.join(' ')} |`);
    }
    out.push('', '</details>', '');
  }
  return out;
}

/** Only the Images section; empty when nothing changes. */
export const renderImagesMarkdown = (appId: string, d: PlayDiff, imageBaseUrl?: string): string =>
  renderImages(appId, d, imageBaseUrl).join('\n').trimEnd();

const cell = (s: string | null): string => {
  if (s === null) return '_(none)_';
  const esc = s.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  return s.length > LONG ? `<details><summary>${s.length} characters</summary>${esc}</details>` : esc;
};

export function renderDiffMarkdown(
  appId: string,
  d: PlayDiff,
  extra?: { notes?: { version: string; notes: ReleaseNotes }; issues?: Issue[]; imageBaseUrl?: string },
): string {
  const out: string[] = [`## Play listing changes for ${appId}`, ''];
  const byLang = new Map<Lang, PlayDiff['listingChanges']>();
  for (const c of d.listingChanges) byLang.set(c.lang, [...(byLang.get(c.lang) ?? []), c]);
  if (byLang.size === 0) out.push('No listing changes.', '');
  for (const [lang, changes] of byLang) {
    out.push(`### ${lang}${d.newLanguages.includes(lang) ? ' (new language)' : ''}`, '');
    out.push('| Field | Before | After |', '| --- | --- | --- |');
    for (const c of changes) out.push(`| ${LABELS[c.field]} | ${cell(c.live)} | ${cell(c.repo)} |`);
    out.push('');
  }
  if (d.liveOnlyLanguages.length > 0) {
    out.push(`Live on Play but not in the repo: ${d.liveOnlyLanguages.join(', ')}`, '');
  }
  out.push(...renderImages(appId, d, extra?.imageBaseUrl));
  if (extra?.notes) {
    out.push(`### Release notes ${extra.notes.version}`, '');
    for (const [lang, text] of Object.entries(extra.notes.notes)) {
      out.push(`- ${lang}: ${text.replace(/\r?\n/g, '<br>')}`);
    }
    out.push('');
  }
  const issues = extra?.issues ?? [];
  for (const [level, heading] of [['error', 'Errors'], ['warning', 'Warnings']] as const) {
    const items = issues.filter((i) => i.level === level);
    if (items.length === 0) continue;
    out.push(`### ${heading}`, '');
    for (const i of items) out.push(`- ${i.lang ? `${i.lang} ` : ''}${i.field}: ${i.message} (${i.code})`);
    out.push('');
  }
  return out.join('\n').trimEnd() + '\n';
}
