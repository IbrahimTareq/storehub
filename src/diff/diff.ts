import type { Issue, Lang, PlayListing, PlayLiveState, PlayListings, ReleaseNotes } from '../types.js';

export interface PlayDiff {
  listingChanges: { lang: Lang; field: keyof PlayListing; live: string | null; repo: string }[];
  newLanguages: Lang[];
  liveOnlyLanguages: Lang[];
}

const FIELDS: (keyof PlayListing)[] = ['title', 'shortDescription', 'fullDescription'];
const LABELS: Record<keyof PlayListing, string> = {
  title: 'title', shortDescription: 'short description', fullDescription: 'full description',
};
const LONG = 300;

export function diffPlay(live: PlayLiveState, repo: { listings: PlayListings }): PlayDiff {
  const d: PlayDiff = { listingChanges: [], newLanguages: [], liveOnlyLanguages: [] };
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
  return d;
}

const cell = (s: string | null): string => {
  if (s === null) return '_(none)_';
  const esc = s.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  return s.length > LONG ? `<details><summary>${s.length} characters</summary>${esc}</details>` : esc;
};

export function renderDiffMarkdown(
  appId: string,
  d: PlayDiff,
  extra?: { notes?: { version: string; notes: ReleaseNotes }; issues?: Issue[] },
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
