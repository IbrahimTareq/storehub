# storehub Phase 1 (Core, Google Play, muazzin) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship muazzin to production on Google Play by merging one pull request in a central hub repo. The release notes in that PR are drafted by AI and checked before merging. No store console visit is needed.

**Architecture:**
- A TypeScript command-line tool (`storehub`) holds all the logic: config, content files, checks, AI drafting, the Play edits client, the ledger and the release lanes.
- A private hub repo, created from a template, holds content and state as plain files, plus four GitHub Actions workflows that call the tool:
  - internal lane
  - release
  - PR check
  - publish
- muazzin's EAS workflow gains one job that notifies the hub about each submitted build.

**Tech Stack:**
- Node ≥ 20, TypeScript (ESM), pnpm, vitest, tsup
- commander, zod, yaml
- `ai` with `@ai-sdk/anthropic` (provider-neutral AI)
- `google-auth-library` (Play service-account auth)
- `@octokit/rest`, `@napi-rs/keyring` (local secrets)

**Spec:** `docs/superpowers/specs/2026-11-23-storehub-design.md`. Task 1 copies it into the storehub repo; read it alongside this plan. This plan covers **section 9, phase 1 only**. Phases 2–7 get their own plans.

## Global Constraints

**Package and repos**
- npm package name: `storehub-cli`, with binary name `storehub`. The name `storehub` is already taken on npm.
- Tool repo: `~/Code/personal/storehub`, public on GitHub, **not promoted**.
- Hub repo: created by `storehub init`, **always private**.
- GitHub owner for everything: `bisicos`, if a GitHub account or org by that name exists. Otherwise ask before Task 16. muazzin's EAS owner is `bisicos` (uncommitted `app.json` change in muazzin; leave it to the user).

**Store limits** (Play, from spec §3; every value lives in the store reference, Task 3, never hard-coded elsewhere)
- title 30, short description 80, full description 4000, release notes 500 per language
- Characters are counted conservatively as UTF-16 code units (`str.length`). An emoji counts as 2.

**Publishing**
- Exactly **one Play edit per publish**, then validate, then commit. Any failure deletes the edit, so nothing is half-applied.
- Dry-run means open, apply, validate, delete. **It never commits.**
- **Never delete a live language** in phase 1. A language that is live but not in the repo is left alone, and a warning is reported.
- Production only receives builds that are recorded in the ledger as having been on the internal track (spec §8.3).
- Promotion path comes from `app.yml`, default `[internal, production]`. muazzin is on an organisation account, so there is no closed track.
- Never publish two releases under the same version (spec F2).

**Content layout**
- Text uses the fastlane-compatible layout: `listing/play/<lang>/{title,short_description,full_description}.txt`.
- Production notes: `notes/<version>/<lang>.txt`.

**AI**
- Default drafting model `claude-sonnet-5-5`, classification model `claude-haiku-5-5`. Both configurable in `storehub.yml`.
- One retry with the check errors passed back. If it still fails, the content is marked failing; it is never silently shipped.
- Commit messages are untrusted input. AI output is only text that goes through checks.
- Neutral fallback tester notes, exact copy: `Bug fixes and improvements.`

**Bot commits**
- Bot commits by the tool end with ` [skip ci]`.
- Secrets never appear in logs or committed files.

**User-facing commit types**
- `feat` and `fix` count. A commit is also user-facing when its body contains the line `user-facing: true`.
- Everything else is dropped.

**Version bump** (F2)
- Any user-facing `feat` gives a minor bump, otherwise a patch bump.
- The bump is a PR on the app repo after each production publish.

## Review Focus
1. **Nothing user-facing in the commit range** (only `chore`/`ci` commits). Notes must fall back to the neutral copy, not empty text or invented features. Test in Task 7.
2. **A language is live but missing from the repo**, or the repo lists a language the store doesn't have yet. Publish must not remove the live one, and must add the new one only through the edit. Test in Task 10.
3. **Arabic and emoji text near a limit.** Counting must match the conservative rule, and Arabic must not be truncated or mangled when files are read or written. Test in Tasks 3 and 4.
4. **The same build is dispatched twice** (EAS re-run). The internal lane must be idempotent: one ledger entry, notes not redrafted. Test in Task 12.
5. **Releasing a version that's already published, or a build that never reached internal.** The release must refuse with a clear message. Test in Task 13.

---

## File structure (storehub repo)

```
storehub/
  package.json  tsconfig.json  tsup.config.ts  vitest.config.ts  .github/workflows/ci.yml
  docs/superpowers/{specs,plans}/          # spec + this plan, copied in Task 1
  src/
    types.ts                 # shared domain types (Task 2)
    config/schema.ts         # zod schemas: HubConfig, AppConfig, Ledger, ReleaseFile (Task 2)
    config/load.ts           # load/save YAML for hub, app, ledger, release files (Task 2)
    specs/play.ts            # Play store reference with source+verifiedOn (Task 3)
    specs/count.ts           # countChars (Task 3)
    content/listing.ts       # read/write fastlane-layout Play listings (Task 4)
    content/notes.ts         # read/write notes/<version>/<lang>.txt (Task 4)
    content/brand.ts         # parse brand.md (Task 4)
    check/check.ts           # runChecks → Issue[] (Task 5)
    git/commits.ts           # conventional-commit parsing + user-facing filter (Task 6)
    github/client.ts         # GitHubClient interface + Octokit impl (Task 6)
    ai/provider.ts           # TextModel interface + AI SDK impl (Task 7)
    ai/draft-notes.ts        # draftNotes with retry (Task 7)
    play/client.ts           # PlayClient: auth + edits endpoints (Task 8)
    play/state.ts            # readLiveState from an edit (Task 9)
    diff/diff.ts             # diffPlay(live, repo) + markdown rendering (Task 9)
    play/publish.ts          # applyPlan (atomic) (Task 10)
    ledger/ledger.ts         # ledger operations (Task 11)
    version/version.ts       # nextVersion (Task 11)
    lanes/internal.ts        # handleBuild (Task 12)
    lanes/release.ts         # prepareRelease (Task 13)
    lanes/publish.ts         # publishHub (Task 14)
    lanes/rollout.ts         # rolloutNext / rolloutHalt (Task 15)
    secrets/secrets.ts       # resolve Play key / AI key / GitHub token (Task 16)
    detect/expo.ts           # detectExpoApp (Task 16)
    cli/index.ts             # commander wiring (Task 16)
    cli/commands/*.ts        # init, connect, add, pull, check, diff, internal, release, publish, rollout (Task 16)
  templates/hub/             # copied by `storehub init` (Task 16)
  templates/app/eas-notify-job.yml   # snippet `add` inserts into the app's EAS workflow (Task 16)
  tests/**                   # mirrors src/, plus tests/fixtures/hub/
```

---

### Task 1: Scaffold the storehub repo

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsup.config.ts`, `vitest.config.ts`, `.gitignore`, `LICENSE` (MIT), `README.md` (one paragraph plus "early, not ready for use"), `.github/workflows/ci.yml`, `src/index.ts`, `tests/smoke.test.ts`
- Copy: the spec and this plan from `~/Code/personal/muazzin/docs/superpowers/` into `docs/superpowers/`

**Interfaces:**
- Produces: `pnpm test`, `pnpm build` (tsup, ESM, `dist/cli.js` with the `storehub` bin), `pnpm typecheck`.

- [ ] **Step 1:** `mkdir ~/Code/personal/storehub && cd $_ && git init -b main && pnpm init`. Set `"name": "storehub-cli"`, `"type": "module"`, `"bin": {"storehub": "dist/cli.js"}`, `"engines": {"node": ">=20"}`. Add the dependencies listed in Tech Stack, plus dev dependencies `typescript vitest tsup @types/node`.
- [ ] **Step 2: Write the smoke test.** `tests/smoke.test.ts` asserts `import { VERSION } from '../src/index'` equals the `version` in package.json.
- [ ] **Step 3:** Run `pnpm vitest run`. Expected: FAIL (no `src/index.ts`).
- [ ] **Step 4:** Create `src/index.ts`, exporting `VERSION` read from package.json. Use tsconfig `strict: true`, `module: NodeNext`.
- [ ] **Step 5:** Run `pnpm vitest run && pnpm typecheck`. Expected: PASS.
- [ ] **Step 6: Add CI.** `ci.yml` runs on push and pull_request: pnpm install, typecheck, test, build, on Node 20 and 22.
- [ ] **Step 7: Commit.** `git add -A && git commit -m "chore: scaffold storehub-cli"`. Create the public repo with `gh repo create <owner>/storehub --public --source . --push` only after confirming the owner with the user (Global Constraints).

---

### Task 2: Domain types, config schemas and loaders

**Files:**
- Create: `src/types.ts`, `src/config/schema.ts`, `src/config/load.ts`
- Test: `tests/config/schema.test.ts`, `tests/config/load.test.ts`
- Fixture: `tests/fixtures/hub/` containing `storehub.yml`, `brand/brand.md`, `apps/muazzin/app.yml`, and `apps/muazzin/listing/play/en-US/*.txt`

**Interfaces (produced, used by every later task):**
```ts
// src/types.ts
export type Lang = string;                       // Play language code, e.g. "en-US", "ar"
export type TrackName = 'internal' | 'alpha' | 'beta' | 'production' | (string & {});
export interface PlayListing { title: string; shortDescription: string; fullDescription: string }
export type PlayListings = Record<Lang, PlayListing>;
export interface PlayDetails { defaultLanguage: Lang; contactEmail?: string; contactWebsite?: string; contactPhone?: string }
export type ReleaseNotes = Record<Lang, string>;
export type ReleaseStatus = 'draft' | 'inProgress' | 'halted' | 'completed';
export interface TrackRelease { versionCodes: string[]; status: ReleaseStatus; userFraction?: number; releaseNotes: ReleaseNotes; name?: string }
export interface PlayLiveState { details: PlayDetails; listings: PlayListings; tracks: Record<TrackName, TrackRelease[]> }
export interface Issue { level: 'error' | 'warning'; code: string; field: string; lang?: Lang; message: string }
export interface BuildEvent { app: string; platform: 'android' | 'ios'; version: string; buildNumber: string; commitSha: string }
```
`src/config/schema.ts` exports zod schemas and their inferred types:
- **`HubConfig`**:
  - `hubRepo` (`owner/name`)
  - `ai: { provider: 'anthropic', models: { draft, classify } }`, with defaults from Global Constraints
- **`AppConfig`**:
  - `id`, `name`, `repo` (`owner/name`), `easOwner`, `gate`. In phase 1, `gate` accepts only `'pr'` (the default). `'auto'` is rejected with the message `gate: auto is not supported yet`.
  - `stores.play`:
    - `packageName`, `defaultLanguage`, `languages: Lang[]` (min 1, must include `defaultLanguage`)
    - `promotionPath: TrackName[]` (default `['internal','production']`, must start with `internal` and end with `production`)
    - `rollout: { steps: number[] }`. Steps are percentages 1–100, strictly increasing, and the last is 100. Default `[10, 50, 100]`.
    - `changesNotSentForReview: boolean` (default `false`)
- **`Ledger`**: `{ builds: LedgerBuild[] }`. `LedgerBuild` is `BuildEvent` plus `tracks: { track: TrackName; at: string }[]`, `testerNotes?: ReleaseNotes` and `receivedAt: string`.
- **`ReleaseFile`**: `{ version, buildNumber, commitSha, status: 'pending' | 'published', rollout: { steps: number[]; currentIndex: number }, createdAt, publishedAt? }`

`src/config/load.ts`:
- `loadHub(dir: string): Promise<{ config: HubConfig; dir: string }>`
- `loadApp(hubDir: string, appId: string): Promise<AppConfig>`
- `listApps(hubDir: string): Promise<string[]>`
- `readLedger(hubDir, appId): Promise<Ledger>`, `writeLedger(hubDir, appId, l: Ledger): Promise<void>`. The file is `apps/<id>/state/ledger.yml`, and it is `{builds: []}` when missing.
- `readRelease(hubDir, appId, version): Promise<ReleaseFile | null>`, `writeRelease(...)`, `listReleases(hubDir, appId): Promise<ReleaseFile[]>`. The files are `apps/<id>/releases/<version>.yml`.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - `schema.test.ts`:
    - the fixture `app.yml` parses, and the defaults are applied
    - `rollout.steps: [50, 10]` is rejected
    - `promotionPath: ['production']` is rejected
    - `languages` without `defaultLanguage` is rejected
  - `load.test.ts`:
    - `listApps(fixture)` equals `['muazzin']`
    - `readLedger` on a missing file returns `{builds: []}`
    - a `writeRelease` then `readRelease` round trip is deep-equal
- [ ] **Step 2:** Run `pnpm vitest run tests/config`. Expected: FAIL.
- [ ] **Step 3:** Implement the schemas and loaders. Use the `yaml` package, preserving key order on write.
- [ ] **Step 4:** Run `pnpm vitest run tests/config`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(config): hub/app/ledger/release schemas and loaders"`

---

### Task 3: Play store reference and character counting

**Files:**
- Create: `src/specs/play.ts`, `src/specs/count.ts`
- Test: `tests/specs/play.test.ts`

**Interfaces:**
- `countChars(s: string): number`, which returns `s.length` (Global Constraints).
- Each entry of `PLAY_SPEC` is shaped `SpecValue<T> = { value: T; source: string; verifiedOn: string /* YYYY-MM-DD */ }`. The entries:

  | Field | Value | Source |
  |---|---|---|
  | `limits.title` | 30 | https://support.google.com/googleplay/android-developer/answer/9859152, verified 2026-11-23 |
  | `limits.shortDescription` | 80 | same |
  | `limits.fullDescription` | 4000 | same |
  | `limits.releaseNotes` | 500 | the Play API `edits.tracks` reference / Help Center, verified 2026-11-23 |
  | `bannedClaims` | case-insensitive phrases `['#1', 'number one', 'best', 'top', 'free', 'download now', 'install now', 'sale']` | Google Play metadata policy. Look up the Help Center URL and paste it in. |

- The banned claims apply as follows:
  - an **error** in `title` and `shortDescription`
  - a **warning** in `fullDescription` and release notes

Steps:
- [ ] **Step 1: Write the failing tests.**
  - `countChars('الفجر')` returns 5
  - `countChars('Athan 🔔')` returns 8
  - every `PLAY_SPEC` entry has a `source` starting `https://` and a `verifiedOn` matching `/^\d{4}-\d{2}-\d{2}$/`
  - `PLAY_SPEC.limits.title.value === 30`
- [ ] **Step 2:** Run `pnpm vitest run tests/specs`. Expected: FAIL.
- [ ] **Step 3:** Implement the reference. Before filling in the `bannedClaims` source, open the Play metadata policy page and copy its real URL.
- [ ] **Step 4:** Run `pnpm vitest run tests/specs`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(specs): Play store reference with sources"`

---

### Task 4: Content files (listings, notes, brand)

**Files:**
- Create: `src/content/listing.ts`, `src/content/notes.ts`, `src/content/brand.ts`
- Test: `tests/content/*.test.ts`

**Interfaces:**
- **Listings:**
  - `readPlayListings(appDir: string): Promise<PlayListings>` reads every `listing/play/<lang>/` folder. Values are trimmed of one trailing newline only.
  - `writePlayListings(appDir: string, l: PlayListings): Promise<void>` writes UTF-8 with one trailing newline.
- **Notes:**
  - `readNotes(appDir, version): Promise<ReleaseNotes>`, `writeNotes(appDir, version, notes): Promise<void>`
  - `listNoteVersions(appDir): Promise<string[]>`
- **Brand:**
  - `interface Brand { raw: string; neverSay: string[] }`
  - `readBrand(hubDir: string, appDir?: string): Promise<Brand>` reads `brand/brand.md` and, when present, `<appDir>/brand.override.md`. `raw` is the two texts joined. `neverSay` collects the bullet items under any `## Never say` heading in either file, lowercased.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - writing then reading an `ar` listing whose full description contains Arabic text and a trailing space keeps it byte-identical, apart from the single trailing newline
  - `readBrand` on the fixture plus an override with `## Never say\n- guaranteed\n- Miracle` gives `neverSay` containing `guaranteed` and `miracle`
- [ ] **Step 2:** Run `pnpm vitest run tests/content`. Expected: FAIL.
- [ ] **Step 3:** Implement with `node:fs/promises`. The language folder name is the language code.
- [ ] **Step 4:** Run `pnpm vitest run tests/content`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(content): Play listing, notes and brand files"`

---

### Task 5: Checks

**Files:**
- Create: `src/check/check.ts`
- Test: `tests/check/check.test.ts`

**Interfaces:**
- `checkPlayContent(input: { listings: PlayListings; notes?: ReleaseNotes; requiredLanguages: Lang[]; brand: Brand }): Issue[]`
- `hasErrors(issues: Issue[]): boolean`

**Issue codes** (exact):

| Code | Level | When |
|---|---|---|
| `too-long` | error | Any field or notes over its limit. The message includes the count and the limit. |
| `missing-language` | error | A language in `requiredLanguages` has no listing. Also raised against `notes` when notes are given. |
| `empty-field` | error | A field is empty after trimming. |
| `placeholder` | error | The text matches `/TODO\|TBD\|lorem ipsum\|\{\{.*?\}\}/i`. |
| `banned-claim` | error or warning | A banned claim appears, with the level per Task 3. Matched as whole words, case-insensitive. |
| `never-say` | error | A `brand.neverSay` phrase appears, in any field or notes. |

Steps:
- [ ] **Step 1: Write the failing tests.**
  - a title of 31 characters gives one `too-long` error on `title`
  - `"Best Athan app"` as the title gives a `banned-claim` error, while the same word in the full description gives a warning
  - `"bestow"` gives no `banned-claim` (whole-word match)
  - `requiredLanguages ['en-US','ar']` with only `en-US` gives `missing-language` for `ar`
  - notes of 501 characters give a `too-long` error
  - a clean fixture gives `[]`
- [ ] **Step 2:** Run `pnpm vitest run tests/check`. Expected: FAIL.
- [ ] **Step 3:** Implement. Escape regex characters in phrases.
- [ ] **Step 4:** Run `pnpm vitest run tests/check`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(check): Play content checks"`

---

### Task 6: Commits and the GitHub client

**Files:**
- Create: `src/git/commits.ts`, `src/github/client.ts`
- Test: `tests/git/commits.test.ts`, `tests/github/client.test.ts`

**Interfaces:**
- **Commits:**
  - `interface Commit { sha: string; message: string }`
  - `interface ParsedCommit extends Commit { type: string | null; scope: string | null; subject: string; breaking: boolean; userFacing: boolean }`
  - `parseCommit(c: Commit): ParsedCommit`, following the conventional-commit header `type(scope)!: subject`. `userFacing` follows Global Constraints.
  - `userFacingCommits(cs: Commit[]): ParsedCommit[]`
- **GitHub:**
  - `interface GitHubClient { compareCommits(repo: string, base: string | null, head: string): Promise<Commit[]>; openPullRequest(o: { repo: string; base: string; head: string; title: string; body: string }): Promise<{ number: number; url: string }>; commentOnPullRequest(repo: string, n: number, body: string): Promise<void>; openIssue(repo: string, title: string, body: string): Promise<{ url: string }>; createBranchWithFiles(o: { repo: string; base: string; branch: string; message: string; files: Record<string, string> }): Promise<void> }`
  - `compareCommits` with `base` null returns the last 50 commits up to `head`.
  - `createOctokitClient(token: string): GitHubClient`
  - `createFakeGitHubClient(seed?): GitHubClient & { calls: unknown[] }`, exported from `tests/helpers/fake-github.ts` for later tasks.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - `parseCommit({message: 'feat(cast)!: reconnect to speaker\n\nbody'})` gives type `feat`, scope `cast`, breaking `true`, userFacing `true`
  - `chore: bump deps` gives userFacing `false`
  - `refactor: x\n\nuser-facing: true` gives userFacing `true`
  - `Merge branch 'x'` gives type `null` and userFacing `false`
  - the Octokit client, given a mocked `fetch` (`request.fetch` option), calls `GET /repos/o/r/compare/a...b` and maps `commits[].sha` and `commit.message`
- [ ] **Step 2:** Run `pnpm vitest run tests/git tests/github`. Expected: FAIL.
- [ ] **Step 3:** Implement. `createBranchWithFiles` uses the git data API: get the base ref, create blobs, then a tree, a commit and a ref.
- [ ] **Step 4:** Run `pnpm vitest run tests/git tests/github`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat: commit parsing and GitHub client"`

---

### Task 7: AI provider and drafting notes

**Files:**
- Create: `src/ai/provider.ts`, `src/ai/draft-notes.ts`
- Test: `tests/ai/draft-notes.test.ts`, plus `tests/helpers/fake-model.ts`

**Interfaces:**
- **Provider:**
  - `interface TextModel { generateJson<T>(o: { system: string; prompt: string; schema: z.ZodType<T> }): Promise<T> }`
  - `createModel(cfg: HubConfig['ai'], task: 'draft' | 'classify', apiKey: string): TextModel` uses `generateObject` from `ai` with `@ai-sdk/anthropic`.
- **Drafting:**
  - `NEUTRAL_NOTE = 'Bug fixes and improvements.'`
  - `draftNotes(o: { model: TextModel; commits: Commit[]; languages: Lang[]; audience: 'testers' | 'public'; brand: Brand; previousNotes?: ReleaseNotes }): Promise<{ notes: ReleaseNotes; issues: Issue[]; usedFallback: boolean }>`
- **Behaviour:**
  1. Filter with `userFacingCommits`. If none, return `NEUTRAL_NOTE` for every language with `usedFallback: true`, **without calling the model**. Translations of the neutral note into other languages come in phase 3; for now every language gets the English text, plus a `warning` issue `untranslated-fallback`.
  2. Otherwise ask the model for `{ [lang]: string }`. The system prompt includes `brand.raw`, the limit `PLAY_SPEC.limits.releaseNotes.value`, and these instructions:
     - write natively in each language
     - only describe changes present in the commits
     - for testers, may mention technical detail; for the public, plain benefits
  3. Run `checkPlayContent` on the notes only. If there are errors, call the model **once more**, passing back the error messages. Then return whatever comes back, with its issues.

Steps:
- [ ] **Step 1: Write the failing tests** (using a fake model that records its calls).
  - only `chore`/`ci` commits give `notes['en-US'] === NEUTRAL_NOTE`, `usedFallback === true`, and 0 model calls
  - one `feat` commit with a model returning valid text gives 1 call and no issues
  - a model returning 600 characters, then 200, gives 2 calls, the second prompt contains `too-long`, and the final issues are `[]`
  - a model returning 600 characters twice gives 2 calls and a `too-long` error in the issues
  - commit messages appear in the prompt inside a delimited block labelled as untrusted data
- [ ] **Step 2:** Run `pnpm vitest run tests/ai`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `pnpm vitest run tests/ai`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(ai): provider-neutral model and notes drafting"`

---

### Task 8: Play client (auth and edits)

**Files:**
- Create: `src/play/client.ts`
- Test: `tests/play/client.test.ts`, plus `tests/helpers/fake-play.ts`, an in-memory Play API reused by Tasks 9, 10, 12, 14 and 15

**Interfaces:**
- `createPlayClient(o: { serviceAccountJson: string; packageName: string; fetch?: typeof fetch }): PlayClient`
- `interface PlayClient`:
  - `openEdit(): Promise<string>`
  - `deleteEdit(id: string): Promise<void>`
  - `validateEdit(id): Promise<void>`
  - `commitEdit(id, o: { changesNotSentForReview: boolean }): Promise<void>`
  - `getDetails(id): Promise<PlayDetails>`, `patchDetails(id, d: Partial<PlayDetails>): Promise<void>`
  - `listListings(id): Promise<PlayListings>`, `putListing(id, lang: Lang, l: PlayListing): Promise<void>`
  - `getTrack(id, track: TrackName): Promise<TrackRelease[]>`, `putTrack(id, track: TrackName, releases: TrackRelease[]): Promise<void>`
- **Endpoints:**
  - base `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/{packageName}`
  - `POST /edits`, `DELETE /edits/{id}`, `POST /edits/{id}:validate`, `POST /edits/{id}:commit?changesNotSentForReview=`
  - `GET|PATCH /edits/{id}/details`, `GET /edits/{id}/listings`, `PUT /edits/{id}/listings/{lang}`, `GET|PUT /edits/{id}/tracks/{track}`
- **Field mapping:** the API's `releaseNotes: [{language, text}]` maps to and from `ReleaseNotes`. The API's `title`, `shortDescription` and `fullDescription` map directly.
- **Auth:** `google-auth-library` `JWT` with the scope `https://www.googleapis.com/auth/androidpublisher`.
- **Errors:** throw `PlayApiError { status: number; endpoint: string; message: string }`. The message must never include the token or the key.
- `createFakePlay(initial: PlayLiveState): { fetch: typeof fetch; committed(): PlayLiveState; editsOpened: number; editsCommitted: number; editsDeleted: number }` implements the endpoints above in memory. An edit's changes become visible only on commit.

Steps:
- [ ] **Step 1: Write the failing tests** (against the fake).
  - opening an edit, `putListing('ar', …)`, then `deleteEdit` leaves `committed()` without `ar`
  - the same, but with commit, includes `ar`
  - `getTrack('internal')` maps release notes to and from `{lang: text}`
  - a 403 from the fake throws `PlayApiError` with `status 403`, and the message doesn't contain the string `private_key`
- [ ] **Step 2:** Run `pnpm vitest run tests/play/client.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement the client and the fake. Inject auth so tests skip it: `createPlayClient` accepts `getAccessToken?: () => Promise<string>` for tests.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(play): edits client and in-memory fake"`

---

### Task 9: Live state, pull and diff

**Files:**
- Create: `src/play/state.ts`, `src/diff/diff.ts`
- Test: `tests/play/state.test.ts`, `tests/diff/diff.test.ts`

**Interfaces:**
- `readLiveState(play: PlayClient, tracks: TrackName[]): Promise<PlayLiveState>` opens an edit, reads the details, listings and the given tracks, then **always deletes the edit** (in `finally`).
- `pullPlay(play, appDir, tracks): Promise<PlayLiveState>` calls `readLiveState`, then `writePlayListings(appDir, state.listings)`.
- `interface PlayDiff { listingChanges: { lang: Lang; field: keyof PlayListing; live: string | null; repo: string }[]; newLanguages: Lang[]; liveOnlyLanguages: Lang[] }`
- `diffPlay(live: PlayLiveState, repo: { listings: PlayListings }): PlayDiff`. Only fields whose text differs are listed. A language that's in the repo but not live is in `newLanguages`, with every field listed and `live: null`.
- `renderDiffMarkdown(appId: string, d: PlayDiff, extra?: { notes?: { version: string; notes: ReleaseNotes }; issues?: Issue[] }): string` renders a "Before" and "After" table per language and field, the notes, and the issues grouped by level. Fields longer than 300 characters are shown in a `<details>` block.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - `readLiveState` against the fake makes `editsDeleted === 1` and `editsCommitted === 0`, including when `getTrack` throws
  - `diffPlay` with an identical repo gives empty arrays
  - a changed `shortDescription` gives exactly one change
  - a live `fr-FR` that isn't in the repo gives `liveOnlyLanguages ['fr-FR']`
  - `renderDiffMarkdown` output contains `| short description |` and the new text
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat: live state, pull and diff"`

---

### Task 10: Atomic Play publish

**Files:**
- Create: `src/play/publish.ts`
- Test: `tests/play/publish.test.ts`

**Interfaces:**
- `interface PublishPlan`:
  - `listings: { lang: Lang; listing: PlayListing }[]`
  - `trackUpdates: { track: TrackName; releases: TrackRelease[] }[]`
  - `changesNotSentForReview: boolean`
- `applyPlan(play: PlayClient, plan: PublishPlan, o: { dryRun: boolean }): Promise<{ committed: boolean; editId: string }>`
- **Behaviour:**
  1. Open one edit.
  2. Put every listing, then put every track.
  3. Validate.
  4. If `dryRun`, delete the edit and return `committed: false`. Otherwise commit.
  5. **On any thrown error, delete the edit and rethrow.**
- `planFromDiff(diff: PlayDiff, repo: PlayListings): PublishPlan['listings']` includes changed and new languages. **It never includes `liveOnlyLanguages`**, and never produces a deletion.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - a plan with two languages and one track gives `editsOpened 1`, `editsCommitted 1`, and both visible in `committed()`
  - the fake failing on the second `putListing` gives `editsCommitted 0`, `editsDeleted 1`, and `committed()` unchanged (Review Focus 2)
  - `dryRun` gives `editsCommitted 0`, `editsDeleted 1`, and validate was called
  - `planFromDiff` with `liveOnlyLanguages ['fr-FR']` gives a plan without `fr-FR`, and the live `fr-FR` survives the commit
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(play): atomic publish with dry-run"`

---

### Task 11: Ledger and versions

**Files:**
- Create: `src/ledger/ledger.ts`, `src/version/version.ts`
- Test: `tests/ledger/ledger.test.ts`, `tests/version/version.test.ts`

**Interfaces:**
- **Ledger:**
  - `recordBuild(l: Ledger, e: BuildEvent, now: string): { ledger: Ledger; isNew: boolean }`. A build is identified by `platform + buildNumber`. A repeat returns the ledger unchanged with `isNew: false`.
  - `markTrack(l, buildNumber, track, now): Ledger`
  - `previousBuild(l, buildNumber): LedgerBuild | null`, the build received just before it
  - `lastOnTrack(l, track): LedgerBuild | null`
  - `latestUnreleased(l): LedgerBuild | null`, the newest build that is on `internal` and not on `production`
  - `findBuild(l, buildNumber): LedgerBuild | null`
- **Version:**
  - `nextVersion(current: string, commits: ParsedCommit[]): string`. A user-facing `feat` gives a minor bump (`1.2.3` to `1.3.0`), otherwise a patch bump (`1.2.4`). It throws on a version that isn't `x.y.z`.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - recording the same event twice gives one build, and `isNew false` the second time (Review Focus 4)
  - `latestUnreleased` skips builds marked `production`
  - `nextVersion('1.0.0', [feat])` returns `'1.1.0'`
  - `nextVersion('1.0.0', [fix])` returns `'1.0.1'`
  - `nextVersion('1.0.0', [])` returns `'1.0.1'`
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement as pure functions.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat: ledger operations and version bumping"`

---

### Task 12: Internal lane

**Files:**
- Create: `src/lanes/internal.ts`
- Test: `tests/lanes/internal.test.ts`

**Interfaces:**
- `interface LaneDeps { hubDir: string; hub: HubConfig; github: GitHubClient; model: TextModel; play: PlayClient; now: () => string }`
- `handleBuild(deps: LaneDeps, e: BuildEvent): Promise<{ status: 'recorded' | 'duplicate'; usedFallback: boolean; issueUrl?: string }>`
- **Behaviour:**
  1. Load the app and the ledger. Use `recordBuild`. If it's a duplicate, return `duplicate` and do nothing else.
  2. The commit range runs from the previous build's `commitSha`, or `null`, to `e.commitSha`, on `app.repo`. Fetch it with `compareCommits`.
  3. Call `draftNotes` with audience `testers` and the app's Play languages.
  4. If the notes have errors, use `NEUTRAL_NOTE` for every language and open an issue on `hub.hubRepo`, titled `storehub: tester notes for <app> <version> (<build>) failed checks`, with the issues in the body.
  5. Apply a plan with a single track update. Get the internal track, find the release whose `versionCodes` includes `e.buildNumber`, set its `releaseNotes`, and put the track back. **If no release with that build exists yet, retry the lookup up to 5 times, 30 s apart**, using an injectable `sleep`. After that, open an issue and stop without failing the ledger write.
  6. Run `markTrack(...,'internal')`, set `testerNotes` and write the ledger.
- `handleBuild` does **not** commit to git. The CLI wrapper (Task 16) commits `state/` with ` [skip ci]`.

Steps:
- [ ] **Step 1: Write the failing tests** (with the fakes: GitHub, model, Play with an internal release for build `42`).
  - the happy path: the ledger has build 42 on `internal` with tester notes, and the fake Play internal release 42 has the notes
  - dispatching again gives `duplicate`, 0 model calls and 0 edits opened (Review Focus 4)
  - only `chore` commits give `usedFallback true`, with the notes equal to `NEUTRAL_NOTE`
  - when the model keeps returning text that's too long, the notes are `NEUTRAL_NOTE` and an issue is opened
  - when build 42 isn't on the internal track, there are 5 lookups, an issue is opened, and the ledger is still written
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(lanes): internal lane"`

---

### Task 13: Release lane (prepare the PR)

**Files:**
- Create: `src/lanes/release.ts`
- Test: `tests/lanes/release.test.ts`

**Interfaces:**
- `prepareRelease(deps: LaneDeps, o: { appId: string; buildNumber?: string; dryRun?: boolean }): Promise<{ prUrl?: string; version: string; buildNumber: string; issues: Issue[]; body: string }>`
- **Behaviour:**
  1. Choose the build: `o.buildNumber` via `findBuild`, or `latestUnreleased`. Refuse with a `ReleaseError` if:
     - no build was found
     - the build was never on `internal` (message: `Build <n> never reached the internal track; production only takes tested builds.`)
     - a `ReleaseFile` for `build.version` already exists with `status: 'published'` (message: `Version <v> is already published. Merge the version-bump PR on <repo> and ship a new build first.`) (Review Focus 5)
  2. The commit range runs from the `commitSha` of `lastOnTrack(ledger, 'production')`, or `null`, to `build.commitSha`.
  3. Call `draftNotes` with audience `public` for every Play language.
  4. Read the repo listings and the live state, then compute `diffPlay` and `checkPlayContent` over the listings and notes.
  5. Build the files:
     - `apps/<id>/notes/<version>/<lang>.txt`
     - `apps/<id>/releases/<version>.yml`, with status `pending`, `rollout.steps` from the app config, `currentIndex 0`, and `createdAt`
  6. Build the PR body: `renderDiffMarkdown` with the notes and issues, a line `Promotes build <n> (<version>) along <promotionPath>, first rollout step <steps[0]>%.`, and a checklist line `- [ ] Notes reviewed in every language`.
  7. If not a dry run, `createBranchWithFiles` on `hub.hubRepo`, branch `release/<id>-<version>`, then `openPullRequest` titled `Release <name> <version>`.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - the happy path creates a branch with exactly the two file paths above, and a PR title of `Release Muazzin 1.1.0`
  - an already-published version throws a `ReleaseError` whose message matches the copy above
  - a build that's only on the ledger without `internal` throws
  - with `dryRun`, no GitHub calls are made but the body is returned
  - the body contains `first rollout step 10%`
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(lanes): release PR preparation"`

---

### Task 14: Publishing after merge

**Files:**
- Create: `src/lanes/publish.ts`
- Test: `tests/lanes/publish.test.ts`

**Interfaces:**
- `publishApp(deps: LaneDeps, o: { appId: string; dryRun: boolean; prNumber?: number }): Promise<{ committed: boolean; summary: string; bumpPrUrl?: string }>`
- `publishHub(deps, o: { dryRun: boolean }): Promise<...>` runs `publishApp` for each app in `listApps`, continues past a failure, and reports per app.
- **Behaviour:**
  1. Read the live state and the repo listings, then diff. Run checks on the repo listings. **If there are errors, abort before opening an edit.**
  2. Find pending releases (`listReleases` with status `pending`). There can be at most one per app; more than one is an error. For the pending one:
     - read its notes
     - build a production track update: a single release with `versionCodes [buildNumber]`, `userFraction = steps[0] / 100`, and status `completed` if `steps[0] === 100`, otherwise `inProgress`, with the notes
  3. Notes sync: when the latest **published** release's notes files differ from the live production notes, add a track update that rewrites the notes only, keeping `versionCodes`, `status` and `userFraction` exactly as they are live. This is how undo works for notes.
  4. Run `applyPlan` once, with the listings from `planFromDiff`, all the track updates, and `changesNotSentForReview` from the app config.
  5. On commit, if there was a pending release:
     - set it `published` with `publishedAt`
     - `markTrack(...,'production')`
     - write the files
     - open the version-bump PR on `app.repo`: branch `storehub/bump-<next>`, changing `app.json` `expo.version` to `nextVersion(build.version, commits in the release range)`, titled `chore: bump version to <next>`
  6. If `prNumber` is given, comment the summary on the hub PR. The summary lists each store response and the committed edit ID.
  7. With nothing to do, return `committed: false` and the summary `No changes for <app>.`
  8. Phase 1 supports only `promotionPath: ['internal', 'production']`. Any other path throws `Promotion path <path> is not supported yet` before an edit is opened. The schema still accepts longer paths, so phase 2 can add support without a migration.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - a pending release gives one edit committed, production has the version code at fraction 0.1 with status `inProgress` and the notes, the release file becomes `published`, the ledger has `production`, and one bump PR is opened on the app repo with `app.json` version `1.1.0`
  - listing-only changes give a commit with no track updates
  - check errors give 0 edits opened
  - a dry run gives 0 commits and no file changes
  - a reverted notes file (repo notes differ from live production notes) gives a track update with the same `versionCodes`, status and fraction, and the repo's notes
  - two pending releases throw
  - nothing to do gives `No changes for muazzin.` and 0 edits opened
  - `promotionPath ['internal','beta','production']` throws before any edit is opened
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Read `app.json` from the app repo with a new GitHub client method, `getFile(repo, path, ref?): Promise<{ content: string; sha: string }>`, and add it to the Task 6 interface and fake. Modify only `expo.version`, preserving the JSON formatting (two-space indent and a trailing newline).
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(lanes): publish after merge, notes sync, version bump PR"`

---

### Task 15: Rollout next and halt

**Files:**
- Create: `src/lanes/rollout.ts`
- Test: `tests/lanes/rollout.test.ts`

**Interfaces:**
- `rolloutNext(deps, appId): Promise<{ fraction: number; status: ReleaseStatus }>` finds the latest published `ReleaseFile` and increments `currentIndex`. It updates the production release for that build to `steps[i] / 100`, with status `completed` at 100. It writes the file. It refuses if:
  - the release is already at the last step
  - the live release is `halted` (message: `Rollout is halted; run storehub rollout <app> resume first.`)
- `rolloutHalt(deps, appId)` sets the live status to `halted`, keeping the fraction.
- `rolloutResume(deps, appId)` sets it back to `inProgress` at the current step.
- Each makes one `applyPlan` call with a single track update.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - with steps `[10,50,100]`: next gives 0.5 `inProgress`; next again gives 1 `completed`; a third next throws
  - halt gives `halted` with the fraction unchanged
  - next while halted throws with the copy above
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -am "feat(lanes): staged rollout controls"`

---

### Task 16: CLI, hub template, connect, add and the app notification step

**Files:**
- Create:
  - `src/cli/index.ts`, `src/cli/commands/{init,connect,add,pull,check,diff,internal,release,publish,rollout}.ts`
  - `src/secrets/secrets.ts`, `src/detect/expo.ts`
  - `templates/hub/{storehub.yml,brand/brand.md,.github/workflows/{internal-lane,release,pr-check,publish}.yml,README.md,.gitignore}`
  - `templates/app/eas-notify-job.yml`
- Test: `tests/cli/*.test.ts`, `tests/detect/expo.test.ts`

**Interfaces:**
- **Secrets:** `resolveSecret(name: 'play-key' | 'ai-key' | 'github-token'): Promise<string>` reads, in order:
  1. the environment variable: `STOREHUB_PLAY_KEY` (JSON contents) or `STOREHUB_PLAY_KEY_FILE` (path); `ANTHROPIC_API_KEY`; `GITHUB_TOKEN`
  2. the OS keychain (`@napi-rs/keyring`, service `storehub`)

  If neither has it, it throws a message naming the variable to set.
- **Expo detection:** `detectExpoApp(dir: string): Promise<{ name: string; slug: string; version: string; androidPackage?: string; iosBundleId?: string; owner?: string }>` reads `app.json` (`expo` key). It throws `Not an Expo app` when there's no `expo` key. Phase 1 doesn't support `app.config.ts`: it throws with the message `app.config.ts is not supported yet; add app.json`.
- **Commands.** Each prints human-readable output by default and JSON with `--json`. Exit codes are 0 for OK, 1 for failed checks or a refusal, and 2 for unexpected errors.

| Command | What it does |
|---|---|
| `storehub init <dir> [--repo owner/name]` | Copies `templates/hub`, asks for the brand basics on stdin (name, voice in 1–3 sentences, never-say list), writes `brand/brand.md`, runs `git init`, and **with `--repo` creates the private repo** with `gh repo create --private`. Touches no store. |
| `storehub connect play --app <id> --key <path>` | Stores the key in the keychain. Checks permissions with real calls: open an edit, read the details, listings and internal track, validate, delete. Prints ✓ or ✗ per check, with the failing endpoint and status. With `--set-github-secret` it runs `gh secret set STOREHUB_PLAY_KEY --repo <hubRepo>` from the file. |
| `storehub add <app-repo-path> [--repo owner/name]` | `detectExpoApp`, writes `apps/<slug>/app.yml` (languages from the live listings, default language from details), then `pullPlay` read-only. Inserts the notify job into the app's `.eas/workflows/*.yml` after the job whose `type: submit` has `platform: android` or a `profile: production`. **Prints the diff and opens a PR on the app repo; never pushes to main.** |
| `storehub pull <app>`, `check [<app>]`, `diff <app> [--markdown]` | Wrappers over Tasks 9 and 5. |
| `storehub internal --payload <json>` | `handleBuild`, then commits `apps/<id>/state/` with `chore(<id>): record build <n> [skip ci]` and pushes. |
| `storehub release <app> [--build n] [--dry-run]` | `prepareRelease`. |
| `storehub publish [--app id] [--dry-run] [--pr n]` | `publishHub` or `publishApp`. Commits the state and release files with ` [skip ci]` and pushes. |
| `storehub rollout <app> next\|halt\|resume` | Task 15. |

- **Hub workflows** (all on `ubuntu-latest`, Node 20, `npx storehub-cli@<pinned>`):
  - `internal-lane.yml`: `on: repository_dispatch: types: [storehub-build]`, then `storehub internal --payload '${{ toJson(github.event.client_payload) }}'`. Concurrency group `storehub-state`.
  - `release.yml`: `workflow_dispatch` with inputs `app` (required) and `build` (optional), then `storehub release`.
  - `pr-check.yml`: on pull_request touching `apps/**` or `brand/**`, runs `storehub check`, then `storehub publish --dry-run --pr ${{ github.event.number }}`. Fails the job on exit code 1.
  - `publish.yml`: on push to `main` touching `apps/**` or `brand/**`, runs `storehub publish --pr <merged PR number if any>`. Concurrency group `storehub-state`, no cancelling.
  - Secrets used: `STOREHUB_PLAY_KEY`, `ANTHROPIC_API_KEY`, and `STOREHUB_GITHUB_TOKEN`, a fine-grained token with contents and pull-requests write on the hub and app repos (the phase 1 default; a GitHub App comes later).
- **`templates/app/eas-notify-job.yml`:** a custom job, `needs: [android_build, android_submit]`, that:
  - runs `npx eas-cli build:view ${{ needs.android_build.outputs.build_id }} --json`
  - reads `appVersion`, `appBuildVersion` and `gitCommitHash`
  - POSTs `https://api.github.com/repos/<hubRepo>/dispatches` with `event_type: storehub-build` and the `BuildEvent` payload, authenticated with the EAS secret `STOREHUB_DISPATCH_TOKEN`

  **Verify** the job syntax (`steps:`, `eas/checkout`) and that `eas-cli` is available, using `npx eas-cli workflow:validate` in muazzin before committing the template.

Steps:
- [ ] **Step 1: Write the failing tests.**
  - `detectExpoApp` on a copy of muazzin's `app.json` returns `androidPackage 'com.muazzin.app'`, `version '1.0.0'` and `owner 'bisicos'`
  - `init` into a temp dir creates `storehub.yml`, `brand/brand.md` and the four workflows, makes no network calls and doesn't run `gh` (stub the `gh` runner and the prompts)
  - `add` against a fixture app repo and the fake Play writes `apps/muazzin/app.yml` with `packageName com.muazzin.app`, writes listing files from the fake's live state, and inserts the notify job after `android_submit` (the YAML is still valid; other jobs are unchanged)
  - `check` exits 1 on the fixture with a 31-character title
  - `--json` output parses as JSON
  - `resolveSecret('ai-key')` without the env var or keychain throws a message containing `ANTHROPIC_API_KEY`
- [ ] **Step 2:** Run `pnpm vitest run tests/cli tests/detect`. Expected: FAIL.
- [ ] **Step 3:** Implement the commands as thin wrappers. Dependency construction lives in one `buildDeps(hubDir)` in `src/cli/deps.ts`, so tests inject fakes.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck && pnpm build`. Expected: PASS. Then `node dist/cli.js --help` lists all the commands.
- [ ] **Step 5:** In muazzin, insert the notify job into a scratch copy of `.eas/workflows/deploy-production.yml` and run `npx eas-cli workflow:validate <scratch>`. Expected: valid. Fix the template if not.
- [ ] **Step 6: Commit and publish.**
  - `git commit -am "feat(cli): commands, hub template, notify job"`
  - `npm publish --access public` as `storehub-cli@0.1.0`, **only after the user confirms**, because publishing to npm is public

---

### Task 17: Onboard muazzin (operational; the phase 1 exit test)

This task is **run with the user**. Every step that touches a store, GitHub or npm needs their go-ahead.

- [ ] **Step 1: Check the prerequisite (spec §10).** Ask the user whether muazzin has a production release or has completed the Play Console first-launch forms (content rating, target audience, ads, app access, Data safety, category, free or paid). If not, they complete them in the console first. Phase 1 has no checklist tool for this.
- [ ] **Step 2:** Run `storehub init ~/Code/personal/store-hub --repo <owner>/store-hub`. Expected: a private repo with the template.
- [ ] **Step 3:** Run `storehub connect play --app muazzin --key <path to the Play service-account JSON> --set-github-secret`. Expected: all ✓.
  - If "edit listing" is ✗, the user grants the store listing permission in Play Console → Users & permissions (this may take up to 48 hours).
  - Set `ANTHROPIC_API_KEY` and `STOREHUB_GITHUB_TOKEN` with `gh secret set` on the hub.
- [ ] **Step 4:** Run `storehub add ~/Code/personal/muazzin`. Expected: the hub PR shows the live listing pulled in unchanged (`storehub diff muazzin` shows no changes), and the app-repo PR adds the notify job. Merge both after the user reviews. Set the EAS secret `STOREHUB_DISPATCH_TOKEN` (`eas env:create --scope project --visibility secret ...`).
- [ ] **Step 5: Internal lane check.** A native change to muazzin builds and submits. The hub ledger records the build, and the internal release in Play has the tester notes. Expected: `storehub internal` ran in the hub's Actions run, and Play Console shows the notes on internal.
- [ ] **Step 6: Release.** Run the hub's "Release" workflow for `muazzin`. Expected: a PR with notes, the diff, and the PR check passing (dry-run validated).
- [ ] **Step 7: Exit test.** The user reviews and merges. Expected:
  - production shows the build at 10% with the approved notes
  - the release file is `published`
  - a version-bump PR is open on muazzin
  - no console visit was needed
- [ ] **Step 8: Undo drill.** Revert the release PR's notes in a follow-up PR and merge it. Expected: the production notes go back to the earlier text, and the rollout is untouched.
