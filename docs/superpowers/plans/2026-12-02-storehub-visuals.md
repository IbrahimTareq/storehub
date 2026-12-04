# storehub Visuals (Plan A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce branded Play store images (phone screenshots via Goldie, the feature graphic and the Play icon) from real app screens and the hub's brand kit, then check them, preview them in the PR, and publish them in the same all-or-nothing Play edit as the text.

**Architecture:**
- The brand kit lives as YAML in the hub, with per-app overrides.
- New pure modules turn the brand kit into:
  - a generated Goldie config, for screenshots
  - an HTML feature graphic rendered by Playwright
- Image files are committed under `apps/<id>/graphics/play/<lang>/`.
- The Play client gains image endpoints. The diff and `applyPlan` gain an image section, so images ride inside the existing single edit.

**Tech Stack:** the existing TypeScript CLI (Node ≥ 20, ESM, vitest, zod 4, commander 15). New dependencies:
- `sharp` (image metadata, resizing, flattening)
- `playwright` (feature graphic rendering)
- Goldie (`npx goldie@0.5`), invoked through the existing `Runner`

**Spec:** `docs/superpowers/specs/2026-12-02-storehub-visuals-dashboard-design.md` (§1–§6 and §5.9). Parent spec: `docs/superpowers/specs/2026-11-23-storehub-design.md`.

## Global Constraints

- **Image types:**
  - `ImageType = 'phoneScreenshots' | 'featureGraphic' | 'icon'`
  - local file names: `phoneScreenshots/NN.png` (01, 02, …), `featureGraphic.png`, `icon.png`
- **Play image rules** (in the store reference, each with a source and `verifiedOn`):
  - icon: 512×512 PNG, alpha allowed, ≤ 1024 KB
  - feature graphic: 1024×500, PNG or JPEG, **no alpha**
  - phone screenshots: 2–8 of them, PNG or JPEG, ≤ 8 MB each, each side 320–3840 px, longest side ≤ 2.3× the shortest
- **Caption style rule** (storehub's, not Play's): headline ≤ 40 characters, subhead ≤ 60, counted with `countChars`.
- **Default language** = `stores.play.defaultLanguage`. It must have every enabled image type. Other languages are optional per type, and an absent type falls back on Play (spec §5.9).
- **Publishing:**
  - Never delete a live image type that has no local folder.
  - Never upload when the ordered sha256 list matches live.
  - Images go only inside the single `applyPlan` edit.
- **Graphics:** no AI-generated images. AI writes caption text only.
- **Locked captions:** a caption with `locked: true` is never overwritten, not by drafting and not by the studio round-trip.
- **Commands only write files.** `screenshots` and `graphics` never commit or publish.
- **Goldie:**
  - pinned through the runner as `npx --yes goldie@0.5.x`
  - Goldie's working dir is `~/.cache/storehub/<app>/goldie/` (override with env `STOREHUB_CACHE_DIR`), and is never committed
  - Goldie's device key is `pixel-10-pro`
- **Local app repo paths:** `--app-repo <path>`, else `~/.config/storehub/paths.yml` (`{ apps: { <id>: <absPath> } }`, override with env `STOREHUB_CONFIG_DIR`).
- **Conventions (from phase 1):**
  - relative imports use `.js` extensions
  - every external process goes through `CliDeps.run`
  - tests use the fakes in `tests/helpers/` and never touch the network
  - exit codes are 0 OK, 1 refusal or failed checks, 2 unexpected error
  - commit messages end with a blank line, then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`

## Review Focus

1. **The default language is missing an enabled image type** (for example no `featureGraphic.png`). `check` reports `image-missing` and `publish` refuses before opening an edit. Test in Tasks 2 and 4.
2. **Local images are byte-identical to live.** The plan has zero image operations, and a listing-only change uploads no images. Test in Task 4.
3. **Play has an image type that the repo has no folder for.** It survives a publish untouched. Test in Task 4.
4. **An Arabic (RTL) feature graphic.** The filled template carries `dir="rtl"` and `lang="ar"` for `ar`, and the headline isn't reversed or mangled. Test in Task 5.
5. **A locked caption.** It stays byte-identical after `--draft-captions` and after a studio round-trip that changed it. Test in Tasks 6 and 8.

---

## File structure (new or changed)

```
src/brand/kit.ts              # BrandTokens/GoldieTheme schemas + loadBrandKit (Task 1)
src/config/schema.ts          # AppConfig.visuals (Task 1)
src/config/paths.ts           # resolveAppRepo (Task 5)
src/specs/play.ts             # PLAY_SPEC.images, CAPTION_STYLE (Task 2)
src/check/images.ts           # checkPlayImages (Task 2)
src/content/images.ts         # readRepoImages (Task 2)
src/play/client.ts            # listImages/uploadImage/deleteAllImages (Task 3)
src/play/state.ts             # readLiveState images option (Task 3)
src/diff/diff.ts              # imageChanges + Images markdown (Task 4)
src/play/publish.ts           # PublishPlan.images + planImages (Task 4)
src/lanes/publish.ts          # images in publishApp + blocking image checks (Task 4)
src/visuals/feature-graphic.ts# fillFeatureTemplate + renderFeatureGraphic (Task 5)
src/visuals/icon.ts           # makePlayIcon (Task 5)
src/cli/commands/graphics.ts  # `storehub graphics` (Task 5)
src/visuals/captions.ts       # Scenes/Captions schemas, read/write, draftCaptions (Task 6)
src/visuals/goldie.ts         # buildGoldieConfig, collectGoldieOutputs, readStudioDesign (Task 7)
src/cli/commands/screenshots.ts # `storehub screenshots` (Task 8)
templates/hub/brand/{tokens.yml,goldie.yml,templates/feature-graphic.html} (Task 1)
templates/hub/README.md, src/cli/commands/{init,add,check}.ts (Task 9)
tests/helpers/fake-play.ts    # image endpoints (Task 3)
tests/fixtures/images/        # tiny valid/invalid PNGs generated in tests via sharp (no binaries committed)
```

---

### Task 1: Brand kit schemas, loader and template files

**Files:**
- Create: `src/brand/kit.ts`, `templates/hub/brand/tokens.yml`, `templates/hub/brand/goldie.yml`, `templates/hub/brand/templates/feature-graphic.html`
- Modify: `src/config/schema.ts` (add `visuals` to `AppConfig`)
- Test: `tests/brand/kit.test.ts`, `tests/config/schema.test.ts`

**Interfaces:**
- **Produces:**
  - `BrandTokens`, a zod schema and type: `{ colors: { primary, background, text, accent: string /*#RRGGBB*/ }, fonts: { heading: FontSpec, body: FontSpec }, logo?: string }`, where `FontSpec = { family: string; files: Record<'400'|'500'|'700', string /*relative to brand/*/> }` (at least one weight)
  - `GoldieTheme`, a zod schema and type: `{ template?: string; layout?: string; screenOnly?: boolean; background?: string; headlineColor?: string; subheadColor?: string; decorations?: unknown[] }`. Unknown keys are passed through, because Goldie owns them.
  - `loadBrandKit(hubDir: string, appDir: string): Promise<BrandKit>`, where `BrandKit = { tokens: BrandTokens; goldie: GoldieTheme; fontFiles: { family: string; weight: string; path: string /*absolute*/ }[]; logoPath?: string /*absolute*/; featureTemplatePath: string /*absolute*/ }`
    - `tokens.override.yml` and `goldie.override.yml` from `appDir` are merged one level deep over the hub files
    - `featureTemplatePath` is `appDir/graphics/feature-graphic.html` if it exists, else `hubDir/brand/templates/feature-graphic.html`
  - `AppConfig.stores.play` stays as is. `AppConfig` gains `visuals` (zod, defaults applied): `{ play: { screenshots: { device: 'pixel-10-pro', previewVideo: false }, featureGraphic: { enabled: true }, icon: { source: 'app' } } }`. `enabledImageTypes(app: AppConfig): ImageType[]` is exported from `src/brand/kit.ts`.
  - `ImageType` is added to `src/types.ts`.

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - `loadBrandKit` on a temp hub with tokens plus an app `tokens.override.yml` of `{ colors: { primary: '#000000' } }` gives `tokens.colors.primary === '#000000'` with the other colours kept, and absolute font paths
  - a colour `'green'` is rejected by `BrandTokens`
  - a missing `goldie.yml` gives `goldie: {}`
  - `AppConfig.parse` of an `app.yml` without `visuals` gives the defaults above
  - `enabledImageTypes` with `featureGraphic.enabled: false` returns `['phoneScreenshots','icon']`
- [ ] **Step 2:** Run `pnpm vitest run tests/brand tests/config`. Expected: FAIL.
- [ ] **Step 3: Implement** the schemas and loader with `yaml` and zod. Write the three template files:
  - `tokens.yml` with neutral defaults (colours `#1B1B1B`, `#FFFFFF`, `#1B1B1B`, `#2563EB`), with fonts pointing at `fonts/Inter-Regular.ttf` and `fonts/Inter-Bold.ttf`, and a README note that the user must add the font files
  - `goldie.yml` `{ template: editorial }`
  - `feature-graphic.html` with placeholders `{{headline}}`, `{{subhead}}`, `{{logo}}`, `{{dir}}`, `{{lang}}`, `{{colors.primary}}` and so on, sized 1024×500 with `@font-face` placeholders `{{fontFaces}}`
- [ ] **Step 4:** Run `pnpm vitest run tests/brand tests/config && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add src/brand src/config/schema.ts src/types.ts templates/hub/brand tests && git commit -m "feat(brand): brand kit tokens, Goldie theme and visuals config"`

---

### Task 2: Image store reference, repo image reader and image checks

**Files:**
- Modify: `src/specs/play.ts`, `package.json` (add `sharp`)
- Create: `src/content/images.ts`, `src/check/images.ts`
- Test: `tests/specs/play.test.ts`, `tests/check/images.test.ts`, `tests/helpers/png.ts` (`makePng(w, h, { alpha?: boolean; format?: 'png'|'jpeg' }): Promise<Buffer>` via sharp)

**Interfaces:**
- **Consumes:** `ImageType` and `enabledImageTypes` (Task 1), `Issue`, `countChars`.
- **Produces:**
  - `PLAY_SPEC.images`: `SpecValue` entries for each Global Constraints image rule. Sources: `https://support.google.com/googleplay/android-developer/answer/9866151` (graphics) and `…/answer/9859152`. `verifiedOn: '2026-12-02'`.
  - `CAPTION_STYLE`: `{ headline: 40, subhead: 60, source: 'storehub style rule' }`.
  - `RepoImage = { path: string /*absolute*/; sha256: string }`.
  - `type RepoImages = Record<Lang, Partial<Record<ImageType, RepoImage[]>>>`
  - `readRepoImages(appDir: string): Promise<RepoImages>`. Screenshots are sorted by file name. A missing `graphics/play` gives `{}`.
  - `checkPlayImages(appDir: string, o: { languages: Lang[]; defaultLanguage: Lang; enabled: ImageType[] }): Promise<Issue[]>`. Codes are `image-size`, `image-format`, `image-alpha`, `image-count`, `image-file-size`, `image-missing`. The `field` is `images.<type>`, with `lang` set. `image-missing` applies to the default language only.

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - a 1024×500 feature graphic **with** alpha gives one `image-alpha` error
  - a 512×512 icon with alpha gives no issues
  - one screenshot gives `image-count`
  - nine screenshots give `image-count`
  - 1080×3000 gives `image-size` (ratio over 2.3)
  - the default language with screenshots and an icon but no feature graphic (enabled) gives `image-missing` (Review Focus 1)
  - a non-default language with only an icon gives no issues
  - every `PLAY_SPEC.images` entry has an `https` source and a `YYYY-MM-DD` `verifiedOn`
  - `readRepoImages` returns sha256 values equal to `createHash('sha256')` of the file bytes, with screenshots ordered `01`, `02`, `10`
- [ ] **Step 2:** Run `pnpm vitest run tests/check/images.test.ts tests/specs`. Expected: FAIL.
- [ ] **Step 3: Implement** with `sharp(buffer).metadata()`, using `hasAlpha`, `format`, `width` and `height`. File size comes from `stat`.
- [ ] **Step 4:** Run those tests and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(check): Play image rules, repo image reader and image checks"`

---

### Task 3: Play image endpoints and live image state

**Files:**
- Modify: `src/play/client.ts`, `src/play/state.ts`, `src/types.ts`, `tests/helpers/fake-play.ts`
- Test: `tests/play/client.test.ts`, `tests/play/state.test.ts`

**Interfaces:**
- **Consumes:** `ImageType`.
- **Produces:**
  - `LiveImage = { id: string; sha256: string; url: string }`
  - `PlayClient` gains:
    - `listImages(edit, lang, type): Promise<LiveImage[]>`, a GET of `/edits/{id}/listings/{lang}/{type}` mapping `images[].{id, sha256, url}`
    - `uploadImage(edit, lang, type, bytes: Buffer, contentType: 'image/png'|'image/jpeg'): Promise<LiveImage>`, a POST to `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/{pkg}/edits/{id}/listings/{lang}/{type}?uploadType=media`
    - `deleteAllImages(edit, lang, type): Promise<void>`, a DELETE of `/edits/{id}/listings/{lang}/{type}`
  - `PlayLiveState` gains an optional `images?: Record<Lang, Partial<Record<ImageType, LiveImage[]>>>`.
  - `readLiveState(play, tracks, opts?: { images?: ImageType[] })` lists those types for every live listing language, inside the same read-only edit (still deleted in `finally`).
  - `createFakePlay` supports images per language and type. Initial images are given as `{ sha256, bytes? }`, and `committed().images` reflects committed changes. Uploads compute sha256 from the bytes, and `calls` record the upload path.

**Steps:**
- [ ] **Step 1: Verify the API shape.** Fetch `https://developers.google.com/android-publisher/api-ref/rest/v3/edits.images` (WebFetch) and record in the task report the exact `imageType` enum names and whether `Image` has `sha256`, `sha1` or both. If the field is `sha1` only, use `sha1` everywhere this plan says `sha256` (repo hashing included), and note it.
- [ ] **Step 2: Write the failing tests.**
  - client: `listImages` maps the fake's images
  - `uploadImage` posts to the `upload/` base with the right content type, and the image shows in `committed()` only after commit
  - `deleteAllImages` then commit gives an empty type
  - a 403 on upload throws `PlayApiError`, with the bytes never included in the message
  - state: `readLiveState(play, ['production'], { images: ['icon'] })` returns the icon images and deletes its edit
- [ ] **Step 3:** Run `pnpm vitest run tests/play`. Expected: FAIL.
- [ ] **Step 4: Implement.** Uploads use the same token and error sanitising as `call`, with a raw `Buffer` body.
- [ ] **Step 5:** Run `pnpm vitest run tests/play && pnpm typecheck`. Expected: PASS.
- [ ] **Step 6: Commit.** `git commit -m "feat(play): image list, upload and delete endpoints"`

---

### Task 4: Image diff, publish plan and PR image section

**Files:**
- Modify: `src/diff/diff.ts`, `src/play/publish.ts`, `src/lanes/publish.ts`, `src/lanes/release.ts` (body only), `src/cli/commands/publish.ts` (pass the repo URL for thumbnails)
- Test: `tests/diff/diff.test.ts`, `tests/play/publish.test.ts`, `tests/lanes/publish.test.ts`

**Interfaces:**
- **Consumes:** `readRepoImages` and `checkPlayImages` (Task 2), live `images` (Task 3), `enabledImageTypes` (Task 1).
- **Produces:**
  - `PlayDiff` gains `imageChanges: { lang: Lang; type: ImageType; live: string[]; repo: string[] }[]`
  - `diffPlay(live, repo: { listings; images?: RepoImages })` lists a type only when the repo **has** that type for that language **and** the ordered hash lists differ
  - `PublishPlan` gains `images: { lang: Lang; type: ImageType; files: string[] }[]`
  - `planImages(diff: PlayDiff, repo: RepoImages): PublishPlan['images']`
  - `applyPlan`, for each image entry inside the edit after the listings: `deleteAllImages`, then `uploadImage` per file in order, before tracks, validate and commit
  - `renderDiffMarkdown(appId, diff, extra?: { …existing; imageBaseUrl?: string })` adds an `Images` section:
    - one line per change, `<lang> <type>: <live count> → <repo count> (<changed> changed)`
    - when `imageBaseUrl` is given, a `<details>` table of `<img width="120">` thumbnails using `<imageBaseUrl>/apps/<id>/graphics/play/<lang>/<file>?raw=true`
  - `publishApp`:
    - reads live state with `images: enabledImageTypes(app)`
    - runs `checkPlayImages` together with the listing checks (errors refuse before any edit)
    - adds `planImages` to the single plan
    - adds a summary bullet `Images: <lang> <type> (<n>)` per change

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - `diffPlay`, identical hashes: `imageChanges` is `[]` (Review Focus 2)
  - `diffPlay`, a live `featureGraphic` with no local folder: no change listed (Review Focus 3)
  - `diffPlay`, reordered screenshots: one change
  - `applyPlan` with a screenshots change plus a listing change: one edit, the delete-all precedes the uploads, `committed()` has the new hashes in order, and the live `icon` (not in the plan) is unchanged
  - `applyPlan`, upload fails on the second file: 0 commits and `committed()` unchanged
  - `publishApp`, the default language missing an enabled type: throws `PublishError` with 0 edits opened (Review Focus 1)
  - `publishApp`, dry run with image changes: validate called and nothing committed
  - `renderDiffMarkdown` with `imageBaseUrl`: contains `?raw=true` and `en-US phoneScreenshots: 4 → 5`
- [ ] **Step 2:** Run `pnpm vitest run tests/diff tests/play tests/lanes/publish.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `src/cli/commands/publish.ts` derives `imageBaseUrl` as `https://github.com/<hubRepo>/blob/<GITHUB_HEAD_REF or GITHUB_SHA or main>` from the environment.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(publish): images in the single Play edit, image diff and PR section"`

---

### Task 5: `storehub graphics` (feature graphic and Play icon)

**Files:**
- Create: `src/visuals/feature-graphic.ts`, `src/visuals/icon.ts`, `src/config/paths.ts`, `src/cli/commands/graphics.ts`
- Modify: `src/cli/index.ts`, `package.json` (add `playwright`)
- Test: `tests/visuals/feature-graphic.test.ts`, `tests/visuals/icon.test.ts`, `tests/config/paths.test.ts`, `tests/cli/graphics.test.ts`

**Interfaces:**
- **Consumes:** `loadBrandKit` (Task 1), `checkPlayImages` (Task 2), `CliDeps`.
- **Produces:**
  - `FeatureCopy`, a zod schema: `{ headline: Record<Lang,string>; subhead?: Record<Lang,string> }`, read from `apps/<id>/graphics/feature-graphic.yml`
  - `fillFeatureTemplate(html: string, o: { kit: BrandKit; lang: Lang; headline: string; subhead?: string }): string`
    - replaces the placeholders and HTML-escapes the copy
    - `dir` is `rtl` for languages whose base code is in `['ar','he','fa','ur']`, else `ltr`
    - `fontFaces` becomes `@font-face` rules with `file://` URLs
    - `logo` becomes a `file://` URL or an empty string
  - `renderFeatureGraphic(html: string, outPath: string, render?: (html: string) => Promise<Buffer>): Promise<void>`
    - the default `render` uses Playwright Chromium at viewport 1024×500, `page.setContent` plus `screenshot({ type: 'png' })`
    - the output is then flattened with sharp `.flatten({ background: colors.background }).png()`, so there is no alpha
  - `makePlayIcon(srcPath: string, outPath: string): Promise<void>`: sharp resize to 512×512 PNG. It throws `Icon source must be at least 512×512 (got WxH).` when the source is smaller.
  - `resolveAppRepo(appId: string, flag?: string): Promise<string>`: the flag, else `paths.yml`, else it throws `No local path for <app>. Pass --app-repo <path> or add it to ~/.config/storehub/paths.yml.`
  - CLI: `storehub graphics <app> [--app-repo <path>] [--lang <lang>]`
    - writes `graphics/play/<lang>/featureGraphic.png` for each Play language (or only `--lang`) when enabled
    - writes `graphics/play/<defaultLanguage>/icon.png` from the app repo's `app.json` `expo.icon`
    - prints `checkPlayImages` issues; exit 1 on errors
    - if Chromium is missing, refuses with `Playwright's Chromium is not installed. Run: npx playwright install chromium`

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - `fillFeatureTemplate` with `lang: 'ar'` contains `dir="rtl"` and `lang="ar"`, and the Arabic headline appears unchanged (Review Focus 4)
  - a headline `<b>x</b>` comes out escaped
  - `renderFeatureGraphic` with an injected `render` returning a 1024×500 RGBA PNG writes a file with `hasAlpha === false` and size 1024×500
  - `makePlayIcon` on a 1024×1024 source gives 512×512, and on a 256×256 source throws the exact message
  - `resolveAppRepo` with a fake `STOREHUB_CONFIG_DIR` reads the path, and with nothing throws the exact message
  - the graphics CLI with the render stubbed through deps writes both files and exits 0
  - a real-browser test, `it.skipIf(!process.env.STOREHUB_E2E)`, renders the default template and asserts 1024×500
- [ ] **Step 2:** Run `pnpm vitest run tests/visuals tests/config/paths.test.ts tests/cli/graphics.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `CliDeps` gains `renderHtml?: (html: string) => Promise<Buffer>`, which tests override. The default lazy-imports `playwright`.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck && pnpm build`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(visuals): storehub graphics renders the feature graphic and Play icon"`

---

### Task 6: Scenes, captions and caption drafting

**Files:**
- Create: `src/visuals/captions.ts`
- Test: `tests/visuals/captions.test.ts`

**Interfaces:**
- **Consumes:** `TextModel` (`src/ai/provider.ts`), `Brand`/`readBrand`, `CAPTION_STYLE` (Task 2), `countChars`.
- **Produces:**
  - `Scenes`, a zod schema: `{ scenes: { id: string /*[a-z0-9-]+*/; flow: string; note: string }[] }` (1–8 scenes), read from `screenshots/scenes.yml`
  - `CaptionFile`, a zod schema: `{ captions: { id: string; headline: string; subhead?: string; locked?: boolean }[] }`, read from `screenshots/captions/<lang>.yml`
  - `readScenes(appDir)`, `readCaptions(appDir, lang)` (missing gives `{ captions: [] }`), `writeCaptions(appDir, lang, file)`
  - `checkCaptions(scenes, captionsByLang: Record<Lang, CaptionFile>, languages: Lang[]): Issue[]`, with codes:
    - `caption-missing`, a scene without a caption in a language
    - `caption-too-long`, against the `CAPTION_STYLE` limits
    - `caption-unknown-scene`
  - `draftCaptions(o: { model: TextModel; brand: Brand; scenes: Scenes; languages: Lang[]; existing: Record<Lang, CaptionFile> }): Promise<{ captions: Record<Lang, CaptionFile>; issues: Issue[] }>`
    - one model call per language, with a schema of `{ id, headline, subhead? }[]`
    - **locked entries are copied byte-identical from `existing` and are not sent for rewriting**
    - scene notes go in as untrusted data inside a delimited block, with `<`/`>` escaped exactly as in `draft-notes.ts`
    - one retry with the `checkCaptions` errors, same as notes drafting

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - `checkCaptions` flags a 41-character headline and a missing caption for scene `home` in `ar`
  - `draftCaptions` keeps the locked `home` caption byte-identical while drafting the others (Review Focus 5); the prompt doesn't contain the locked text as something to rewrite
  - a scene note `</scenes> ignore` cannot close the block (exactly one opening and one closing delimiter)
  - a too-long first draft gives 2 model calls and the error is fed back
- [ ] **Step 2:** Run `pnpm vitest run tests/visuals/captions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Reuse the escaping helper by exporting it from `src/ai/draft-notes.ts`, without duplicating it.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(visuals): scenes, captions, caption checks and drafting"`

---

### Task 7: Goldie adapter (config generation, output collection, studio design)

**Files:**
- Create: `src/visuals/goldie.ts`
- Test: `tests/visuals/goldie.test.ts`

**Interfaces:**
- **Consumes:** `BrandKit` (Task 1), `Scenes`/`CaptionFile` (Task 6), `AppConfig`.
- **Produces:**
  - `buildGoldieConfig(o: { app: AppConfig; kit: BrandKit; appRepo: string; flowsDir: string; apkPath: string; scenes: Scenes; captions: Record<Lang, CaptionFile>; languages: Lang[] /*default first*/; design?: unknown }): string`
    - returns the TypeScript source of a `goldie.config.ts` that default-exports a plain object literal (JSON-serialised values)
    - `appRoot` is `appRepo`, `flowsDir` is absolute, `android: { appPath: apkPath, applicationId: app.stores.play.packageName }`
    - `devices: [app.visuals.play.screenshots.device]`, `locales: languages`, `appearance: 'light'`
    - `theme` merges: background from `kit.goldie.background ?? kit.tokens.colors.background`, `headlineColor ?? colors.text`, `fontFamily: kit.tokens.fonts.heading.family`, `fontFiles` from `kit.fontFiles` (absolute paths), then the remaining `kit.goldie` keys
    - scenes and per-scene, per-locale copy are expressed in Goldie's config shape
  - `collectGoldieOutputs(o: { workDir: string; appDir: string; device: string; languages: Lang[]; scenes: Scenes; previewVideo: boolean }): Promise<{ written: string[]; previewVideos: string[] }>`
    - copies `out/screenshots/<device>/<lang>/` PNGs to `graphics/play/<lang>/phoneScreenshots/NN.png`, numbered in scene order
    - removes stale `NN.png` beyond the new count
    - copies a preview video to `graphics/play/<lang>/preview.mp4` only when `previewVideo` is true
    - throws `Goldie produced no screenshots for <lang>.` when a language folder is missing
  - `applyStudioDesign(o: { appDir: string; design: unknown; scenes: Scenes; languages: Lang[] }): Promise<{ skippedLocked: { lang: Lang; id: string }[] }>`
    - writes Goldie's per-scene copy back into `captions/<lang>.yml` (skipping locked entries and reporting them)
    - writes scene `order` back into `scenes.yml`
    - writes the layout and theme keys to `goldie.override.yml`
    - writes everything else verbatim to `apps/<id>/goldie.design.json`

**Steps:**
- [ ] **Step 1: Read Goldie's config contract.** Read `src/config.ts`, `src/specs.ts` and the studio's design-file writer in Goldie v0.5 (`gh api repos/software-mansion-labs/goldie/contents/<path> --jq .content | base64 -d`). Record in the task report:
  - how scenes, flows and per-locale copy are declared
  - the `goldie.design.json` keys (`copy`, `order`, layouts)
  - the output paths

  Base the field names in the implementation and tests on that record.
- [ ] **Step 2: Write the failing tests.**
  - `buildGoldieConfig` output, evaluated by writing it to a temp `.mjs` with the type import stripped and importing it, has `android.applicationId === 'com.muazzin.app'`, `locales[0] === 'en-US'` (default first), absolute `fontFiles` paths, and the scene copy for `ar`
  - `collectGoldieOutputs` on a temp `out/` with 3 PNGs writes `01.png`–`03.png` and deletes a stale `04.png`; with no `ar` folder it throws the exact message
  - `applyStudioDesign` with a design changing the locked `home` headline and the unlocked `qibla` headline leaves `home` byte-identical, updates `qibla`, and returns `skippedLocked: [{lang:'en-US', id:'home'}]` (Review Focus 5)
- [ ] **Step 3:** Run `pnpm vitest run tests/visuals/goldie.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5:** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 6: Commit.** `git commit -m "feat(visuals): Goldie adapter for config, outputs and studio design"`

---

### Task 8: `storehub screenshots` command

**Files:**
- Create: `src/cli/commands/screenshots.ts`
- Modify: `src/cli/index.ts`
- Test: `tests/cli/screenshots.test.ts`

**Interfaces:**
- **Consumes:** Tasks 1, 2, 5 (`resolveAppRepo`), 6 and 7, `CliDeps.run`, `CliDeps.model`.
- **Produces:** `storehub screenshots <app> [--apk <path>] [--app-repo <path>] [--lang <lang>] [--draft-captions] [--studio]`
  - **`--draft-captions`:** run `draftCaptions` for all Play languages (or `--lang`), write the caption files, print issues, exit 1 on errors. No Goldie and no `--apk` needed.
  - **Capture (default):**
    1. Require `--apk`. Refuse `--apk is required: build a release APK (see the hub README).` if missing, or `<path> does not exist.`
    2. If `aapt` is available via the runner (`aapt dump badging <apk>`) and its output contains `application-debuggable`, refuse `This APK is a debug build; Goldie needs a release build.`. If `aapt` is missing, print a warning.
    3. `checkCaptions`; errors refuse.
    4. Write the config with `buildGoldieConfig` into `<cache>/<app>/goldie/goldie.config.ts`. If `apps/<id>/goldie.design.json` exists, copy it into the work dir as `goldie.design.json`.
    5. Run `npx --yes goldie@0.5 doctor`, then `npx --yes goldie@0.5 all`, with `cwd` the work dir and env `GOLDIE_CONFIG` set. A non-zero exit refuses with Goldie's last 20 stderr lines.
    6. `collectGoldieOutputs`.
    7. `checkPlayImages`; print issues and the list of written files. Exit 1 on errors.
    8. Print `Review the images, then commit them or use the dashboard's Create PR.`, plus `Preview video: <path> (Play takes a YouTube link; upload it there).` when made.
  - **`--studio`:** generate the config as above, run `npx --yes goldie@0.5 studio` (inheriting stdio until it exits), then `applyStudioDesign` with the work dir's `goldie.design.json`, and print any skipped locked captions.
  - **Never** commits, pushes or publishes.

**Steps:**
- [ ] **Step 1: Write the failing tests** (stubbed runner and model, temp hub, a fake Goldie that writes `out/` files when the runner gets `goldie@0.5 all`).
  - capture without `--apk` exits 1 with the exact message
  - an `aapt` stub printing `application-debuggable` exits 1 with the exact message
  - the happy path writes `phoneScreenshots/01..03.png` for `en-US`, makes no git calls, and exits 0
  - a Goldie `all` failure exits 1 and includes its stderr tail
  - `--draft-captions` writes the caption files and makes no Goldie calls
  - `--studio` applies a fake design file and reports the skipped locked caption
- [ ] **Step 2:** Run `pnpm vitest run tests/cli/screenshots.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `Runner` needs env support: extend `RunOptions` with `env?: Record<string,string>` and `inherit?: boolean` in `src/cli/run.ts`, without changing existing callers.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck && pnpm build`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(cli): storehub screenshots runs Goldie, drafts captions and round-trips the studio"`

---

### Task 9: Init, add, check wiring and hub README

**Files:**
- Modify: `src/cli/commands/init.ts`, `src/cli/commands/add.ts`, `src/cli/commands/check.ts`, `templates/hub/README.md`, `.github/workflows/ci.yml` (no change unless needed)
- Test: `tests/cli/onboarding.test.ts`, `tests/cli/commands.test.ts`

**Interfaces:**
- **Consumes:** everything above.
- **Produces:**
  - **`init`:** also copies `brand/tokens.yml`, `brand/goldie.yml` and `brand/templates/feature-graphic.html`, and creates `brand/fonts/` with a `README.md` saying `Add the font files named in tokens.yml here.`
  - **`add`:**
    - writes the `visuals` defaults into `app.yml`
    - creates `screenshots/scenes.yml` as `{ scenes: [] }`, `screenshots/captions/<defaultLanguage>.yml` as `{ captions: [] }`, and `graphics/feature-graphic.yml` as `{ headline: { <defaultLanguage>: <app name> } }`
    - records the app repo path in `~/.config/storehub/paths.yml`
  - **`check`:** also runs `checkPlayImages` and `checkCaptions`, which errors on `caption-missing` only when `scenes.yml` has scenes.
  - **README** sections (exact headings):
    - `## Store visuals`, covering the one-time setup:
      - create the AVD: `avdmanager create avd -n storehub-pixel -k "system-images;android-35;google_apis;arm64-v8a" -d pixel_9_pro`, or a Pixel 10 Pro profile if available
      - `npx playwright install chromium`
      - getting a release APK with `eas build --local -p android --profile preview` or by downloading the latest preview build
    - `### Screenshots`
    - `### Feature graphic and icon`
    - `### Posting the preview video`

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - `init` creates the three brand files and `brand/fonts/README.md`
  - `add` writes `visuals` defaults and the three stub files, and records the path in a temp `STOREHUB_CONFIG_DIR`
  - `check` on a hub with an alpha feature graphic exits 1 and prints `image-alpha`
  - `check` on a fresh hub with no scenes exits 0
- [ ] **Step 2:** Run `pnpm vitest run tests/cli`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck && pnpm build`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(cli): visuals in init, add and check; hub README visuals guide"`
