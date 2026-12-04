export type Lang = string;
export type TrackName = 'internal' | 'alpha' | 'beta' | 'production' | (string & {});
export interface PlayListing { title: string; shortDescription: string; fullDescription: string }
export type PlayListings = Record<Lang, PlayListing>;
export interface PlayDetails { defaultLanguage: Lang; contactEmail?: string; contactWebsite?: string; contactPhone?: string }
export type ReleaseNotes = Record<Lang, string>;
export type ReleaseStatus = 'draft' | 'inProgress' | 'halted' | 'completed';
export interface TrackRelease { versionCodes: string[]; status: ReleaseStatus; userFraction?: number; releaseNotes: ReleaseNotes; name?: string }
export interface LiveImage { id: string; sha256: string; url: string }
export interface PlayLiveState {
  details: PlayDetails; listings: PlayListings; tracks: Partial<Record<TrackName, TrackRelease[]>>;
  images?: Record<Lang, Partial<Record<ImageType, LiveImage[]>>>;
}
export interface Issue { level: 'error' | 'warning'; code: string; field: string; lang?: Lang; message: string }
export interface BuildEvent { app: string; platform: 'android' | 'ios'; version: string; buildNumber: string; commitSha: string }
export type ImageType = 'phoneScreenshots' | 'featureGraphic' | 'icon';
