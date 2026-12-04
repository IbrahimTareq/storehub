# storehub: store visuals and dashboard — design

*Date: 2026-12-02. Status: draft for sign-off. Builds on `2026-11-23-storehub-design.md`. The parent spec covers the hub, the lanes and guardrails, and this document doesn't repeat them.*

---

## 1. Intent

Phase 1 automates the **text** of a Google Play release: release notes and listing copy. The rest of the store page is still done by hand:

- screenshots
- the feature graphic
- the icon on the listing

There is also no single place to *see* an app's store presence, or what is about to change. You read YAML and PR diffs.

This step adds two things, in this order:

1. **Store visuals.** Screenshots, an optional preview video, the Play feature graphic and the Play icon. They are produced from **real app screens** and the **shared brand kit**, then reviewed in a PR and published to Play in the same all-or-nothing change as the text.
2. **A local dashboard.** `storehub ui` opens in the browser. It shows every app and, for each one, what is live on Play next to what the hub repo proposes: text, images and release state. You can edit text there and turn the edits into a PR.

Both serve the same goal as the parent spec: setting up and maintaining each app takes far less time, stays on brand, and is managed from one place. Everything public still goes through a reviewed PR.

---

## 2. Goals, non-goals, anti-goals

### Goals
1. **A brand kit in the hub** (`brand/`): colours, fonts, logo, a Goldie theme and a feature-graphic template. Each app can override any of it.
2. **`storehub screenshots <app>`.** This runs Goldie locally against a release build:
   - Goldie produces framed Play phone screenshots with headlines, plus an optional preview video.
   - The outputs are copied into the hub.
   - Headlines come from per-language caption files that the AI drafts from the brand voice and you review.
3. **`storehub graphics <app>`.** This renders the 1024×500 feature graphic from an HTML template filled with brand tokens and copy. It also produces the 512×512 Play icon from the app's own icon.
4. **Image checks.** Checks cover size, format, alpha, count and file size. The store reference is extended with sourced, dated, tested image rules.
5. **Image publishing.** Changed images per language and image type go into the **same single Play edit** as the listing and track changes. Nothing changes when the images match what's live.
6. **PR previews with no hosting.** Rendered images are committed, so GitHub's own image diff shows before and after in the PR, including on a phone. The PR comment also lists which images change.
7. **`storehub ui`.** The local dashboard:
   - an "all apps" view
   - an app view with Play live next to proposed, per language: text with character counts, screenshots, feature graphic, icon, track state and rollout, pending release, check results
   - text editing that writes files in the hub working tree
   - a "Create PR" button
   - an "Open screenshot studio" button that launches Goldie's studio

### Non-goals (this step)
- App Store visuals, iPad or tablet screenshots, and Play tablet, TV or Wear assets.
- Language add and remove management. Captions follow the languages in `app.yml`, and adding a language is still a later phase.
- Running captures in CI. Captures run on your Mac.
- A hosted dashboard. It may come later, so the design keeps that path open (§4.4).
- Icon *design*, adaptive and monochrome launcher variants, and the setup kit, which belong to a later phase.

### Anti-goals
- **AI-generated images.** Images come from real screens and brand templates. AI writes caption text only.
- **The dashboard publishing anything.** It edits files and opens PRs. Merging is still the only path to the store.
- **The dashboard exposing secrets to the browser.** Store keys stay in the server process, and the server listens on `127.0.0.1` only.
- **Re-uploading unchanged images.** That would churn the listing and slow reviews.
- **Half-applied image changes.** Images ride inside the single edit, which either fully applies or not at all.

---

## 3. Constraints and facts

Verified 2026-12-02 unless marked otherwise.

**Goldie** (`software-mansion-labs/goldie`, MIT, v0.5.0, about 2.6k stars, last pushed 2026-10-06; argent is Apache-2.0)
- Config is a TypeScript file (`goldie.config.ts`). `GOLDIE_CONFIG` points Goldie at a config in another directory.
- Relevant keys:
  - `appRoot`, `flowsDir` (default `.argent/flows`), `android.{appPath, applicationId}`
  - `devices` (Play phone key `pixel-10-pro`), `locales`
  - `theme.{background, headlineColor, subheadColor, fontFamily, fontFiles, template, layout, screenOnly, decorations}`
  - `store.{…}`, which is cosmetic and studio only
- Commands:
  - `goldie doctor`
  - `goldie all` (capture, frame, preview video, verify)
  - `goldie studio`
- Outputs go to `out/screenshots/<device>/<locale>/` and `out/previews/<device>/<locale>/`.
- Play phone screenshots come out at **1080×1920** from a Pixel 10 Pro or Pixel 9 Pro emulator profile. Goldie checks store rules itself.
- Goldie needs a **release** build. Debug builds paint warning banners into the captures. Flows break when the UI changes, and Goldie's agent skill can repair or record them.
- The bundled iPhone bezels are CC BY 4.0. Android tiles use a bundled Pixel 10 Pro bezel. Only Android is in scope here.
- Requires Node ≥ 20 and ffmpeg.

**Your Mac.** `ffmpeg`, `adb`, `avdmanager` and the Android emulator are installed. **No AVD is configured yet.** A one-time Pixel 10 Pro or Pixel 9 Pro AVD has to be created. muazzin has no local release APK, so one has to be produced (§5.2).

**Play API.** `edits.images` supports `list`, `upload`, `delete` and `deleteall` per language and `imageType`. `list` returns each image's `sha256`. The image types used here are `phoneScreenshots`, `featureGraphic` and `icon`.
- *Unverified (U2 in the parent spec): the exact `imageType` enum and whether `list` returns `sha256` or only `sha1`. The builder confirms both before relying on them.*

**Play image rules** (from the parent spec, sourced from Google's Help Center 9859152 and 9866151):
- Icon: 512×512, 32-bit PNG with alpha, ≤ 1024 KB.
- Feature graphic: 1024×500, JPEG or 24-bit PNG, **no alpha**.
- Phone screenshots: 2–8 of them, PNG or JPEG, ≤ 8 MB each, each side 320–3840 px, longest side ≤ 2.3× the shortest.

**Phase 1 code** these parts plug into:
- `PlayClient` (`src/play/client.ts`): details, listings and tracks today.
- `PublishPlan` and `applyPlan` (`src/play/publish.ts`): the single edit.
- `readLiveState` and `diffPlay` (`src/play/state.ts`, `src/diff/diff.ts`).
- The store reference (`src/specs/play.ts`) and checks (`src/check/check.ts`).
- The CLI commands and `buildDeps` (`src/cli/`), the hub template (`templates/hub/`), and the AI drafting layer (`src/ai/`).

---

## 4. Approaches considered

| Decision | Options considered | Chosen | Why |
|---|---|---|---|
| Screenshot engine | Build our own (Maestro + framing); Stora-style AI explorer; **Goldie** | **Goldie, behind an adapter** | Already decided in the parent spec. It captures from real screens, frames, writes headlines, makes preview videos, checks, and has a studio. |
| Where captures run | CI (macOS or Linux runner); **your Mac** | **Your Mac** | Needs an emulator plus a release build. Screenshots change rarely. CI is a later option. |
| Feature graphic renderer | Playwright (headless Chromium) on an HTML template; satori + resvg (no browser); Goldie | **Playwright** *(my call)* | Full CSS and correct Arabic and RTL shaping. satori's RTL support is weak, and Goldie has no feature-graphic layout. |
| PR preview of images | Hosted static preview; Actions artifact; **committed images + GitHub's image diff + PR comment** | **Committed images** | Zero hosting, private by default, works on a phone. |
| Dashboard location | **Local** (`storehub ui`); hosted with login | **Local**, chosen by you; hosted may come later | Nothing to host or secure. Git stays the single source of truth. |
| Dashboard tech | SPA with a build step (React/Vite); **server-rendered HTML from a Node server, no client framework** | **Server-rendered** *(my call)* | No front-end build in the CLI package, small and fast, and easy to host later. |

### 4.4 Keeping "hosted later" cheap *(my call)*
The dashboard is split into three parts:
1. **`getDashboardData(hubDir, deps)`**, which returns plain JSON: apps, live state, proposed state and issues.
2. **Pure render functions** from that JSON to HTML.
3. **A thin local HTTP server.**

A hosted version later would reuse parts 1 and 2 and add authentication and storage. Editing goes through one `applyEdits(hubDir, edits)` function, so it is reusable too.

---

## 5. Design

### 5.1 Hub additions

```
brand/
  brand.md                    # exists (voice, never say)
  tokens.yml                  # NEW: colours, fonts, logo — see below
  fonts/                      # NEW: font files referenced by tokens.yml
  logo.svg | logo.png         # NEW (optional)
  goldie.yml                  # NEW: Goldie theme mapping (template, layout, frame/screenOnly, background, decorations)
  templates/feature-graphic.html   # NEW: default template (copied by init)
apps/<id>/
  app.yml                     # gains a `visuals:` block — see below
  brand.override.md           # exists
  tokens.override.yml         # NEW (optional) — shallow-merged over brand/tokens.yml
  goldie.override.yml         # NEW (optional)
  screenshots/
    flows/                    # argent flows (Goldie flowsDir points here)
    captions/<lang>.yml       # NEW: one entry per scene: { id, headline, subhead? }
    scenes.yml                # NEW: ordered scenes: { id, flow, note }  (note = what the screen shows, for caption drafting)
  graphics/play/<lang>/
    phoneScreenshots/01.png …  # committed outputs, published as-is
    featureGraphic.png
    icon.png                  # usually only under the default language; others fall back (Play behaviour)
  graphics/feature-graphic.yml # NEW: { headline per lang, subhead per lang, template? }
```

**`tokens.yml`** (validated with zod):
```yaml
colors: { primary: "#0F5132", background: "#F6F3EA", text: "#1B1B1B", accent: "#C9A227" }
fonts:
  heading: { family: "Zain", files: { 700: "fonts/Zain-Bold.ttf" } }
  body:    { family: "Zain", files: { 400: "fonts/Zain-Regular.ttf" } }
logo: logo.svg
```

**`app.yml` `visuals` block:**
```yaml
visuals:
  play:
    screenshots: { device: pixel-10-pro, scenes: scenes.yml, previewVideo: false }
    featureGraphic: { enabled: true }
    icon: { source: app }        # app = take expo.icon from the app repo's app.json
```

### 5.2 `storehub screenshots <app> --apk <path> [--app-repo <path>]`
1. Validate inputs:
   - the APK exists and is a release build (no `debuggable` flag, checked with `aapt dump badging` or `apkanalyzer` if available, else a warning)
   - `scenes.yml` exists
   - captions exist for every language in `stores.play.languages` and pass checks
2. **Generate** a Goldie config in a temp working dir (`~/.cache/storehub/<app>/goldie/goldie.config.ts`), never hand-edited:
   - `appRoot` is the app repo and `flowsDir` is the hub's `apps/<id>/screenshots/flows`
   - `android.appPath` is the APK and `applicationId` is the Play package
   - `devices` is `[pixel-10-pro]` and `locales` is the Play languages
   - `theme` comes from brand tokens, `goldie.yml` and the app overrides; fonts become absolute `fontFiles` paths
   - captions map to Goldie's per-scene headline and subhead copy
3. Run `goldie doctor`, then `goldie all`, through the CLI runner (pinned `npx goldie@0.5.x`). Stop on failure and show Goldie's output.
4. Copy `out/screenshots/pixel-10-pro/<lang>/*.png` to `graphics/play/<lang>/phoneScreenshots/NN.png`, in scene order. Copy the preview video, if enabled, to `graphics/play/<lang>/preview.mp4`. **Play's preview video slot takes a YouTube URL**, so the video is *not* uploaded. Its path is reported for you to post, and a `listing/play/<lang>/video.txt` URL can be added by hand later.
5. Run image checks and print a summary. **No git commit and no publish.** You commit or open a PR, or use the dashboard's "Create PR".

**Getting a release APK** *(my call)*. The command doesn't build. The README documents two ways:
- `eas build --local -p android --profile preview`, where the preview profile builds an APK
- downloading the latest preview APK from EAS

`--apk` is required.

**`storehub screenshots <app> --draft-captions`** drafts `captions/<lang>.yml` with the AI layer, without capturing:
- inputs: `brand.md` and the override, the scene notes, the store limits and the existing captions
- Goldie's headline length guidance is respected, with a hard limit of 40 characters for the headline and 60 for the subhead *(my call; it goes in the store reference as a storehub style rule, not a Play rule)*
- it writes files for review and never overwrites a caption marked `locked: true`

**`storehub screenshots <app> --studio`** generates the config and runs `goldie studio` for hands-on design. Changes Goldie saves to `goldie.design.json` in the working dir are copied back into `apps/<id>/goldie.override.yml` (the keys Goldie exposes) on exit. *If Goldie's design file can't be mapped cleanly, the builder copies it verbatim to `apps/<id>/goldie.design.json` and passes it to later runs.*

### 5.3 `storehub graphics <app>`
1. **Feature graphic.**
   - Fill `brand/templates/feature-graphic.html`, or the app's own template, with the tokens, the logo, the per-language headline and subhead from `graphics/feature-graphic.yml`, and `dir="rtl"` for RTL languages.
   - Render it at exactly 1024×500 with Playwright, as a PNG with **alpha removed** (flattened onto the background colour), to `graphics/play/<lang>/featureGraphic.png`.
   - Fonts are loaded from the brand files (`@font-face` with `file://`).
2. **Icon.**
   - Read `expo.icon` from the app repo's `app.json`. The path comes from `--app-repo`, or from `~/.config/storehub/paths.yml`, which maps app IDs to local paths and is never committed.
   - Resize to 512×512 PNG with sharp and write `graphics/play/<default-lang>/icon.png`.
   - Refuse if the source is under 512 px.
3. Run image checks.

### 5.4 Image checks and the store reference
- Extend `src/specs/play.ts` with an `images` reference, giving each value a source and verification date:
  - icon, feature graphic and phone screenshot rules (§3)
  - storehub's caption length style rule
- Add `checkPlayImages(appDir, languages): Promise<Issue[]>`, which reads dimensions, format, alpha and file size with sharp. Error codes:
  - `image-size`
  - `image-format`
  - `image-alpha`
  - `image-count`
  - `image-file-size`
  - `image-missing`, for the default language only, when it lacks an image type the app enabled (§5.9)
- Wire it into `storehub check`, the PR check, and `publish` (blocking before any edit).

### 5.5 Publishing images (extends phase 1 publish)
- `PlayClient` gains:
  - `listImages(edit, lang, type): Promise<{ id, sha256, url }[]>`
  - `uploadImage(edit, lang, type, bytes, contentType)`
  - `deleteAllImages(edit, lang, type)`

  The upload goes to `upload/androidpublisher/v3/...` as a media upload.
- `readLiveState` can optionally include images: per language and type, `sha256` plus a URL.
- `diffPlay` gains `imageChanges: { lang, type, live: sha256[], repo: sha256[] }[]`. A type counts as changed when the ordered list of sha256 hashes differs.
- `PublishPlan` gains `images: { lang, type, files: string[] }[]`. `applyPlan` runs `deleteAllImages`, then uploads each file in order, **inside the same edit** as listings and tracks, then validates and commits. The atomicity rules from phase 1 apply unchanged.
- **Never delete a live image type the repo doesn't have.** No local folder for a type means "leave it alone", the same rule as for languages.
- The dry-run PR check runs the same plan and deletes the edit, so Play validates the images before merge.

### 5.6 PR previews
- Images are committed, so GitHub's "Files changed" shows image diffs natively, including on mobile.
- `renderDiffMarkdown` gains an "Images" section: one line per changed language and type, with counts (for example `en-US phoneScreenshots: 4 → 5 (2 changed)`), plus a `<details>` table of thumbnails. The thumbnails link to the PR branch's blob URLs with `?raw=true`, which render for signed-in repo viewers.

### 5.7 Dashboard (`storehub ui [--port 4848] [--no-open]`)

**Server.** Node `http`, bound to `127.0.0.1`, with no external framework *(my call)*. Routes:
- `GET /` shows all apps.
- `GET /apps/:id?lang=` shows the app view.
- `GET /files/*` serves hub images, restricted to the `apps/*/graphics/**` paths.
- `GET /live-image/:app/:lang/:type/:i` proxies Play image URLs (cached), so no Play URL or token reaches the browser.
- `POST /apps/:id/edits` writes text edits to files.
- `POST /apps/:id/pr` creates a branch with the changed files and opens a PR.
- `POST /apps/:id/studio` launches the studio.
- `POST /refresh` re-reads live state.

Every POST is protected by a per-session CSRF token embedded in the page, and Origin is checked against `127.0.0.1`.

**Data.**
- `getDashboardData` reads the hub files and checks, plus live state from Play (listings, details, images, internal and production tracks).
- Live state is cached at `~/.cache/storehub/live/<app>.json` with a timestamp. The page shows "Live data from <time> · Refresh".
- If there are no credentials or the network is down, the page still renders from the repo and shows the cached or absent live state clearly.

**All apps view:**
```
storehub                                         Live data 10:42 · Refresh
──────────────────────────────────────────────────────────────────────────
Muazzin        Play  production 1.1.0 (12) at 50%  ·  internal 1.2.0 (14)
               2 pending changes · 0 errors · 1 warning      [Open]
```

**App view, one language at a time:**
```
Muazzin · en-US ▾                     [Open screenshot studio] [Create PR]
──────────────────────────────────────────────────────────────────────────
                 LIVE ON PLAY                 PROPOSED (repo)
Title            Muazzin            7/30      Muazzin             7/30
Short desc       Prayer times …    64/80      Prayer times & …   72/80  ✎ changed
Full desc        [expand]        812/4000     [edit]           840/4000 ✎ changed
Icon             [img]                        [img]  same
Feature graphic  [img]                        [img]  ✎ changed
Screenshots      [1][2][3][4]                 [1][2][3][4][5]  ✎ 2 changed, 1 added
Release          production 1.1.0 (12) 50% · next step 100% (rollout next)
                 internal 1.2.0 (14) · tester notes ✓ · pending release: none
Checks           ⚠ short description: "free" is promotional (warning)
```

**Editing.**
- The text fields (title, short description, full description) are editable for the selected language. Live character counts use the same `countChars` and limits.
- Saving writes the files and re-runs the checks.
- "Create PR" commits the changed files with local git and opens the PR through `gh`, as described in §5.9. The PR body is the same rendered diff. It needs `gh` to be signed in, so it is disabled with a hint when it isn't.
- Images are not edited in the dashboard. They change through `storehub screenshots`, `storehub graphics` or the studio.

**Look.** Clean, dense, light-on-dark-text tables with a brand accent colour from `tokens.yml`, and no JavaScript framework; a small inline script handles editing and counts. Layout and type are the builder's call, within the sketch above.

### 5.8 Init and docs
- `storehub init` writes:
  - `brand/tokens.yml`, from the answers plus defaults
  - `brand/goldie.yml`, with defaults
  - the default `brand/templates/feature-graphic.html`
- `storehub add` writes a `visuals` block with defaults, plus empty `scenes.yml` and `captions/<lang>.yml` stubs.
- The hub README gains:
  - one-time capture setup (create the AVD, get a release APK)
  - the screenshots, graphics and ui commands
  - "posting the preview video"

---

### 5.9 Settled after the builder check *(my calls)*

**"Create PR" uses local git, not the API.** It handles text and images the same way.
1. Refuse unless the hub checkout is on `main`. Run `git fetch` and refuse if local `main` is behind `origin/main`, with the message `Your hub is behind origin; pull first.`
2. The changed set is `git status --porcelain` limited to `apps/<id>/{listing,graphics,screenshots,brand.override.md,tokens.override.yml,goldie.override.yml,goldie.design.json}` and `brand/`. **Never `state/` or `releases/`.**
3. Create branch `storehub/edit-<app>-<timestamp>`, commit only those paths, push the branch, and open the PR through the runner (`gh pr create`) with the rendered diff as the body.
4. Switch back to `main`. The edits now live on the branch, and local `main` is clean.

The phase 1 `createBranchWithFiles` API path stays for bot-made PRs (releases, version bumps).

**Caption files are the source of truth.**
- When the studio closes, Goldie's `copy` edits are written back into `captions/<lang>.yml`. A scene marked `locked: true` is skipped, with a warning naming it.
- Scene `order` is written back to `scenes.yml`.
- Per-scene layouts and theme go to `goldie.override.yml`. Anything that can't be mapped goes to `goldie.design.json`.
- Every run regenerates Goldie's design input from these files, so nothing in Goldie's working directory silently overrides the repo.

**Every language uses the default language's app screens.**
- Goldie captures once, in the first locale, on Android. storehub puts the default Play language first, and every language reuses those captures with its own headlines.
- muazzin's interface is English only today, so this is correct for now.
- Capturing each language's interface separately is a later feature, needed once an app is translated.

**Languages fall back to the default language's images.**
- The **default language must have every image type the app enables**: icon, feature graphic and 2–8 phone screenshots.
- **Other languages are optional per image type.** A type that is absent locally falls back to the default on Play and is left untouched. A type that is present must pass every check.
- `image-missing` therefore applies only to the default language.
- `graphics` and `screenshots` produce outputs for every Play language by default, since headlines differ per language. `--lang` limits a run to one language.

## 6. Guardrails (in addition to the parent spec)
1. Captures, graphics and the dashboard **only write files**. Publishing is still merge → `publish`.
2. **Image checks block** `publish` and the PR check.
3. **Unchanged images are not uploaded.** Image types or languages the repo doesn't have are never deleted.
4. **The dashboard binds to localhost** and uses CSRF tokens. Secrets and Play URLs never reach the browser.
5. **Captions marked `locked: true` are never redrafted.**

---

## 7. Build order (two plans)

| # | Part | Contents | Done when |
|---|---|---|---|
| A | **Visuals** | Brand tokens and overrides, image store reference and checks, Play image client and diff and publish, `graphics` (feature graphic + icon), `screenshots` (Goldie adapter, caption drafting, studio), PR image section, init/add/README updates | Running `screenshots` and `graphics` for muazzin, then committing, gives a PR showing image diffs. The dry run validates on Play, and merging publishes text and images in one edit. |
| B | **Dashboard** | `getDashboardData`, render functions, local server, editing, Create PR, studio launch, live cache | `storehub ui` shows muazzin live next to proposed with images. A text edit becomes a PR from the dashboard. |

A comes before B, because the dashboard shows what A produces.

---

## 8. Decided vs left to the builder

**Decided with you:**
- Visuals and the dashboard come next, ahead of the setup kit.
- The dashboard is local, with hosted maybe later.
- Goldie is the screenshot engine (parent spec).

**My calls (you can override):**
- Playwright for the feature graphic.
- Committed images with GitHub's image diff as the PR preview.
- A server-rendered dashboard with no front-end framework.
- The data / render / server split for hosting later.
- `--apk` required, so storehub doesn't build APKs.
- The preview video is produced but not uploaded (Play takes YouTube URLs).
- Caption limits of 40 and 60 characters.
- Local app paths live in `~/.config/storehub/paths.yml`.
- The Play icon comes from `expo.icon`.
- Captions and images are reviewed via PR, and the dashboard only edits text.

**Left to the builder:**
- Exact zod schemas for `tokens.yml`, `goldie.yml` and `scenes.yml`.
- How Goldie's per-scene copy is expressed in its config. Read Goldie's `src/config.ts` and map to it.
- The Goldie studio round-trip mechanics (§5.2).
- The dashboard's visual styling within §5.7.
- Image hashing details, including confirming U2.
- The release-APK check method.

---

## 8b. Later: autopilot (noted, not in this scope)
A later phase adds an agent on top of these commands:
- it decides when to release
- it reviews PRs for risk
- it captures screenshots in CI when the UI changes (Play captures work on Linux)
- it writes captions from the screens
- it advances or halts rollouts from vitals
- it learns your voice from your PR edits

Each action gets its own autonomy level in `storehub.yml`: watch, propose, act after a delay, or act. Nothing in this design should block that. In particular, every action stays a CLI command with machine-readable output, and image capture keeps a non-interactive mode.

## 9. Open risks
- **Goldie is young** (v0.5, one main author). It sits behind an adapter that generates its config, so a breaking change is contained to one module.
- **Flows break when screens change.** Mitigated by Goldie's repair skill and by the parent spec's weekly watch (a later phase).
- **Emulator capture can be slow or flaky.** It's a local, occasional step, and failures show Goldie's output.
- **`edits.images` details are unverified (U2).** The builder verifies them before relying on them, and the dry run surfaces mismatches before merge.
