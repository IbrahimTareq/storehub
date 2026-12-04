import { z } from 'zod';

const repoRef = z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'must be owner/name');
const lang = z.string().min(1);
const track = z.string().min(1);
const releaseNotes = z.record(z.string(), z.string());

export const HubConfig = z.object({
  hubRepo: repoRef,
  ai: z
    .object({
      provider: z.literal('anthropic').default('anthropic'),
      models: z
        .object({
          draft: z.string().default('claude-sonnet-5-5'),
          classify: z.string().default('claude-haiku-5-5'),
        })
        .prefault({}),
    })
    .prefault({}),
});
export type HubConfig = z.infer<typeof HubConfig>;

const Rollout = z.object({
  steps: z
    .array(z.number().int().min(1).max(100))
    .min(1)
    .default([10, 50, 100])
    .refine((s) => s.every((v, i) => i === 0 || v > s[i - 1]!), 'steps must be strictly increasing')
    .refine((s) => s[s.length - 1] === 100, 'the last step must be 100'),
});

const PlayStore = z
  .object({
    packageName: z.string().min(1),
    defaultLanguage: lang,
    languages: z.array(lang).min(1),
    promotionPath: z
      .array(track)
      .default(['internal', 'production'])
      .refine((p) => p[0] === 'internal', 'promotionPath must start with internal')
      .refine((p) => p[p.length - 1] === 'production', 'promotionPath must end with production'),
    rollout: Rollout.prefault({}),
    changesNotSentForReview: z.boolean().default(false),
  })
  .refine((p) => p.languages.includes(p.defaultLanguage), {
    message: 'languages must include defaultLanguage',
    path: ['languages'],
  });

const Visuals = z.object({
  play: z
    .object({
      screenshots: z
        .object({ device: z.string().min(1).default('pixel-10-pro'), previewVideo: z.boolean().default(false) })
        .prefault({}),
      featureGraphic: z.object({ enabled: z.boolean().default(true) }).prefault({}),
      icon: z.object({ source: z.string().min(1).default('app') }).prefault({}),
    })
    .prefault({}),
});

export const AppConfig = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  repo: repoRef,
  easOwner: z.string().min(1),
  gate: z
    .literal('pr', {
      error: (iss) => (iss.input === 'auto' ? 'gate: auto is not supported yet' : "gate must be 'pr'"),
    })
    .default('pr'),
  stores: z.object({ play: PlayStore }),
  visuals: Visuals.prefault({}),
});
export type AppConfig = z.infer<typeof AppConfig>;

const BuildEvent = z.object({
  app: z.string(),
  platform: z.enum(['android', 'ios']),
  version: z.string(),
  buildNumber: z.string(),
  commitSha: z.string(),
});

export const LedgerBuild = BuildEvent.extend({
  tracks: z.array(z.object({ track, at: z.string() })),
  testerNotes: releaseNotes.optional(),
  receivedAt: z.string(),
});
export type LedgerBuild = z.infer<typeof LedgerBuild>;

export const Ledger = z.object({ builds: z.array(LedgerBuild) });
export type Ledger = z.infer<typeof Ledger>;

export const ReleaseFile = z.object({
  version: z.string(),
  buildNumber: z.string(),
  commitSha: z.string(),
  status: z.enum(['pending', 'published']),
  rollout: z.object({ steps: z.array(z.number()), currentIndex: z.number().int().min(0) }),
  createdAt: z.string(),
  publishedAt: z.string().optional(),
});
export type ReleaseFile = z.infer<typeof ReleaseFile>;
