import type { Brand } from '../content/brand.js';
import { countChars } from '../specs/count.js';
import { PLAY_SPEC, type LimitField } from '../specs/play.js';
import type { Issue, Lang, PlayListings, ReleaseNotes } from '../types.js';

// Whole words only (letters and digits in any script are word characters): "todos" and "mastodon" pass.
const PLACEHOLDER = /(?<![\p{L}\p{N}])(?:TODO|TBD|lorem ipsum)(?![\p{L}\p{N}])|\{\{.*?\}\}/iu;
const LISTING_FIELDS = ['title', 'shortDescription', 'fullDescription'] as const;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole-phrase, case-insensitive match; letters and digits (any script) count as word characters. */
function containsPhrase(text: string, phrase: string): boolean {
  const p = phrase.trim();
  if (!p) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(p)}(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

function checkText(field: LimitField, lang: Lang, text: string, brand: Brand): Issue[] {
  const issues: Issue[] = [];
  const at = { field, lang };
  if (text.trim() === '') {
    return [{ level: 'error', code: 'empty-field', ...at, message: `${field} is empty` }];
  }
  const limit = PLAY_SPEC.limits[field].value;
  const count = countChars(text);
  if (count > limit) {
    issues.push({ level: 'error', code: 'too-long', ...at, message: `${field} is ${count} characters, limit is ${limit}` });
  }
  if (PLACEHOLDER.test(text)) {
    issues.push({ level: 'error', code: 'placeholder', ...at, message: `${field} contains placeholder text` });
  }
  const claims = PLAY_SPEC.bannedClaims.value;
  const level = (claims.errorFields as string[]).includes(field)
    ? 'error'
    : (claims.warningFields as string[]).includes(field)
      ? 'warning'
      : undefined;
  if (level) {
    for (const phrase of claims.phrases) {
      if (containsPhrase(text, phrase)) {
        issues.push({ level, code: 'banned-claim', ...at, message: `${field} contains banned claim "${phrase}"` });
      }
    }
  }
  for (const phrase of brand.neverSay) {
    if (containsPhrase(text, phrase)) {
      issues.push({ level: 'error', code: 'never-say', ...at, message: `${field} contains "${phrase}", which the brand guide says never to use` });
    }
  }
  return issues;
}

export function checkReleaseNotes(notes: ReleaseNotes, requiredLanguages: Lang[], brand: Brand): Issue[] {
  const issues: Issue[] = [];
  for (const lang of requiredLanguages) {
    if (!Object.hasOwn(notes, lang)) {
      issues.push({ level: 'error', code: 'missing-language', field: 'releaseNotes', lang, message: `no release notes for required language ${lang}` });
    }
  }
  for (const [lang, text] of Object.entries(notes)) issues.push(...checkText('releaseNotes', lang, text, brand));
  return issues;
}

export function checkPlayContent(input: {
  listings: PlayListings;
  notes?: ReleaseNotes;
  requiredLanguages: Lang[];
  brand: Brand;
}): Issue[] {
  const { listings, notes, requiredLanguages, brand } = input;
  const issues: Issue[] = [];
  for (const lang of requiredLanguages) {
    if (!Object.hasOwn(listings, lang)) {
      issues.push({ level: 'error', code: 'missing-language', field: 'listing', lang, message: `no listing for required language ${lang}` });
    }
  }
  for (const [lang, listing] of Object.entries(listings)) {
    for (const field of LISTING_FIELDS) issues.push(...checkText(field, lang, listing[field], brand));
  }
  if (notes) issues.push(...checkReleaseNotes(notes, requiredLanguages, brand));
  return issues;
}

export function hasErrors(issues: Issue[]): boolean {
  return issues.some((i) => i.level === 'error');
}
