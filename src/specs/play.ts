/** A reference value with where it came from and when a human last verified it. */
export interface SpecValue<T> {
  value: T;
  source: string;
  /** YYYY-MM-DD */
  verifiedOn: string;
}

export type LimitField = 'title' | 'shortDescription' | 'fullDescription' | 'releaseNotes';

/**
 * Banned-claims severity (ruling R1): matching is case-insensitive.
 * A hit in an `errorFields` field is an error; a hit in a `warningFields` field is a warning.
 */
export interface BannedClaims {
  phrases: string[];
  errorFields: 'title'[];
  warningFields: ('shortDescription' | 'fullDescription' | 'releaseNotes')[];
}

const LISTING_SOURCE = 'https://support.google.com/googleplay/android-developer/answer/9859152';

export const PLAY_SPEC: {
  limits: Record<LimitField, SpecValue<number>>;
  bannedClaims: SpecValue<BannedClaims>;
} = {
  limits: {
    title: { value: 30, source: LISTING_SOURCE, verifiedOn: '2026-11-23' },
    shortDescription: { value: 80, source: LISTING_SOURCE, verifiedOn: '2026-11-23' },
    fullDescription: { value: 4000, source: LISTING_SOURCE, verifiedOn: '2026-11-23' },
    releaseNotes: {
      value: 500,
      source: 'https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks',
      verifiedOn: '2026-11-23',
    },
  },
  bannedClaims: {
    value: {
      phrases: ['#1', 'number one', 'best', 'top', 'free', 'download now', 'install now', 'sale'],
      errorFields: ['title'],
      warningFields: ['shortDescription', 'fullDescription', 'releaseNotes'],
    },
    // Play Console Help "Metadata" policy page (fetched 2026-11-24).
    source: 'https://support.google.com/googleplay/android-developer/answer/9898842',
    verifiedOn: '2026-11-24',
  },
};
