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

const GRAPHICS_SOURCE = 'https://support.google.com/googleplay/android-developer/answer/9866151';

export interface ImageRules {
  iconSize: SpecValue<{ width: number; height: number }>;
  iconMaxKb: SpecValue<number>;
  iconFormats: SpecValue<string[]>;
  featureGraphicSize: SpecValue<{ width: number; height: number }>;
  featureGraphicFormats: SpecValue<string[]>;
  featureGraphicAlpha: SpecValue<boolean>;
  screenshotCount: SpecValue<{ min: number; max: number }>;
  screenshotFormats: SpecValue<string[]>;
  screenshotMaxMb: SpecValue<number>;
  screenshotSide: SpecValue<{ min: number; max: number }>;
  /** Longest side divided by shortest side. */
  screenshotMaxRatio: SpecValue<number>;
}

/** storehub's own caption style (not a Play rule); counted with `countChars`. */
export const CAPTION_STYLE = { headline: 40, subhead: 60, source: 'storehub style rule' } as const;

export const PLAY_SPEC: {
  limits: Record<LimitField, SpecValue<number>>;
  bannedClaims: SpecValue<BannedClaims>;
  images: ImageRules;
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
  images: {
    iconSize: { value: { width: 512, height: 512 }, source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    iconMaxKb: { value: 1024, source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    iconFormats: { value: ['png'], source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    featureGraphicSize: { value: { width: 1024, height: 500 }, source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    featureGraphicFormats: { value: ['png', 'jpeg'], source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    featureGraphicAlpha: { value: false, source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    screenshotCount: { value: { min: 2, max: 8 }, source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    screenshotFormats: { value: ['png', 'jpeg'], source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    screenshotMaxMb: { value: 8, source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    screenshotSide: { value: { min: 320, max: 3840 }, source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
    screenshotMaxRatio: { value: 2.3, source: GRAPHICS_SOURCE, verifiedOn: '2026-12-02' },
  },
};
