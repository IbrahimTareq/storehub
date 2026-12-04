# storehub Dashboard (Plan B) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `storehub ui` opens a local dashboard. It shows every app's live Google Play state next to the hub's proposed state (text, images and release state). You can edit listing text there and turn your edits into a PR.

**Architecture:** three layers, kept separate so a hosted version later reuses the first two (spec §4.4):
1. `getDashboardData`, which returns plain JSON from the hub plus cached live state
2. pure render functions, from that JSON to HTML
3. a thin Node `http` server bound to `127.0.0.1`

Edits go through one `applyEdits` function. "Create PR" uses local git plus `gh`, as in spec §5.9.

**Tech Stack:** the existing CLI (Node ≥ 20, TypeScript ESM, vitest). Node's built-in `http` and `crypto`. **No new runtime dependencies and no front-end framework.** A small inline script handles character counts and editing.

**Spec:** `docs/superpowers/specs/2026-12-02-storehub-visuals-dashboard-design.md` (§5.7, §5.9, §4.4). **Requires Plan A to be merged**, because it shows Plan A's images and uses `readLiveState`'s images option and `readRepoImages`.

## Global Constraints

- **Server:** bound to `127.0.0.1` only. Default port `4848`; `--port` overrides it, and `--no-open` skips opening the browser.
- **POST protection:** every POST needs a matching `x-storehub-csrf` header, a random 32-byte hex token embedded in each page. Origin or Referer must be `http://127.0.0.1:<port>` or `http://localhost:<port>`, otherwise 403.
- **No secrets in the browser.** Play image URLs and tokens never reach it, and live images are proxied through `/live-image/...`.
- **File routes** serve only paths matching `apps/<id>/graphics/**` with extensions `.png`, `.jpg`, `.jpeg` (and `.mp4`). Anything else, or anything resolving outside the hub, gets 404.
- **HTML escaping:** all text rendered into HTML goes through one `escapeHtml`, and nothing is inserted unescaped.
- **Live cache:** `~/.cache/storehub/live/<app>.json` (cache root from env `STOREHUB_CACHE_DIR`), as `{ fetchedAt: ISO, state: PlayLiveState }`. A refresh happens only on explicit request, or when there is no cache. A failed live read keeps the old cache and shows a notice.
- **Editing** covers text only: `title`, `shortDescription`, `fullDescription` per language. Character counting uses `countChars` and `PLAY_SPEC.limits`.
- **Create PR** (spec §5.9) refuses when:
  - the hub is not on `main`: `Your hub is not on main.`
  - local `main` is behind `origin/main` after fetch: `Your hub is behind origin; pull first.`
  - there is nothing to commit: `No changes to propose.`
  - `gh` is not signed in: `Sign in with gh auth login first.`

  It commits only `apps/<id>/{listing,graphics,screenshots,brand.override.md,tokens.override.yml,goldie.override.yml,goldie.design.json}` and `brand/` (never `state/` or `releases/`), on branch `storehub/edit-<app>-<YYYYMMDD-HHmmss>`, then pushes, runs `gh pr create`, and checks out `main` again.
- **Conventions:** as in phase 1 and Plan A (runner for all processes, fakes in tests, no network, `.js` imports, exit codes, commit trailer).

## Review Focus

1. **Listing text containing `<script>`, `"` or `&`.** It renders escaped in every view, including inside `<textarea>` and attributes. Test in Task 2.
2. **A request for `/files/../storehub.yml` or `/files/apps/muazzin/state/ledger.yml`.** Returns 404. Test in Task 3.
3. **A POST from another origin, or without the CSRF token.** Returns 403 and no file changes. Test in Task 3.
4. **No Play credentials, or the network is down.** The page still renders from the repo, and live columns say `Live data unavailable: <reason>`. Test in Task 1.
5. **Create PR while the hub is behind origin, or has unrelated uncommitted changes in `state/`.** Refuses or excludes them, and never commits `state/` or `releases/`. Test in Task 4.

---

## File structure

```
src/ui/data.ts      # getDashboardData, readLiveCached (Task 1)
src/ui/render.ts    # escapeHtml, renderAppsPage, renderAppPage (Task 2)
src/ui/server.ts    # createUiServer (Task 3)
src/ui/edits.ts     # applyEdits, createEditPr (Task 4)
src/cli/commands/ui.ts  # `storehub ui` (Task 5)
tests/ui/*.test.ts
```

---

### Task 1: Dashboard data layer and live cache

**Files:**
- Create: `src/ui/data.ts`
- Test: `tests/ui/data.test.ts`

**Interfaces:**
- **Consumes:**
  - `listApps`, `loadApp`, `readLedger`, `listReleases` (`src/config/load.ts`)
  - `readPlayListings`, `readRepoImages` (Plan A), `readLiveState(play, tracks, { images })`
  - `diffPlay`, `checkPlayContent`, `checkPlayImages`, `checkCaptions`, `enabledImageTypes`, `readBrand`, `CliDeps.playClient`
- **Produces:**
  - `readLiveCached(appId: string, load: () => Promise<PlayLiveState>, o: { refresh: boolean; now: () => string }): Promise<{ state: PlayLiveState | null; fetchedAt: string | null; error?: string }>`
  - `getDashboardData(d: CliDeps, o: { refresh?: boolean; appId?: string }): Promise<DashboardData>`, where:
    ```ts
    interface DashboardData {
      generatedAt: string;
      apps: AppView[];
    }
    interface AppView {
      id: string; name: string; defaultLanguage: Lang; languages: Lang[];
      live: { fetchedAt: string | null; error?: string; state: PlayLiveState | null };
      repo: { listings: PlayListings; images: RepoImagesView };
      diff: PlayDiff | null;              // null when live is unavailable
      issues: Issue[];
      tracks: { production?: TrackSummary; internal?: TrackSummary };
      pendingRelease?: { version: string; buildNumber: string };
      latestPublished?: { version: string; rolloutStep: number; rolloutPct: number; status: string };
    }
    type RepoImagesView = Record<Lang, Partial<Record<ImageType, { file: string /*hub-relative*/; sha256: string }[]>>>;
    interface TrackSummary { versionCodes: string[]; status: ReleaseStatus; userFraction?: number; name?: string }
    ```
  - Live reads use tracks `['internal','production']` and `images: enabledImageTypes(app)`. A thrown error becomes `live.error` (sanitised message only), and the cached state is used if present.

**Steps:**
- [ ] **Step 1: Write the failing tests** (fake Play, temp hub, temp `STOREHUB_CACHE_DIR`).
  - the first call fetches and writes the cache; a second call with `refresh:false` makes 0 Play calls
  - `refresh:true` fetches again
  - a `playClient` that throws `Missing play-key` gives `live.error` containing `Missing play-key`, `diff: null`, and repo listings still present (Review Focus 4)
  - production at 0.5 with a published release at step 1 of `[10,50,100]` gives `latestPublished.rolloutPct === 50`
  - `issues` includes an `image-alpha` error from a bad feature graphic
- [ ] **Step 2:** Run `pnpm vitest run tests/ui/data.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `pnpm vitest run tests/ui && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(ui): dashboard data layer with live cache"`

---

### Task 2: Render functions

**Files:**
- Create: `src/ui/render.ts`
- Test: `tests/ui/render.test.ts`

**Interfaces:**
- **Consumes:** `DashboardData`/`AppView` (Task 1), `countChars`, `PLAY_SPEC.limits`.
- **Produces:**
  - `escapeHtml(s: string): string` escapes `& < > " '`
  - `renderAppsPage(data: DashboardData, o: { csrf: string; accent: string }): string`
  - `renderAppPage(app: AppView, o: { csrf: string; accent: string; lang: Lang }): string`
  - The layout follows spec §5.7:
    - a header with the language select, `Refresh`, `Open screenshot studio` and `Create PR` buttons, and `Live data <time>` or the live error
    - three stat tiles: Production, Internal, Pending changes
    - a Live/Proposed grid with rows Title, Short desc, Full desc, Icon, Feature graphic, Screenshots, Release, Checks
  - Proposed text fields are `<textarea name="<field>">` showing `count/limit`. A field over its limit gets class `over`, and a changed field gets a `changed` marker.
  - Images use `<img src="/files/<hub-relative>">` for proposed and `/live-image/<app>/<lang>/<type>/<i>` for live.
  - The CSRF token goes in `<meta name="csrf" content="…">`. A small inline script updates the counts on input and posts edits with the header.
  - Accent colour comes from brand tokens, `colors.accent`.

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - a title `<script>alert(1)</script> & "x"` renders as escaped text in both the Live and Proposed cells and inside the textarea, and the raw `<script>alert(1)` never appears (Review Focus 1)
  - `renderAppPage` contains `7/30` for title `Muazzin`
  - an 81-character short description gets class `over`
  - a live error renders `Live data unavailable: Missing play-key`
  - the CSRF meta equals the passed token
  - the apps page lists every app with a link `/apps/<id>`
- [ ] **Step 2:** Run `pnpm vitest run tests/ui/render.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with template literals. Every interpolation goes through `escapeHtml` or is a number.
- [ ] **Step 4:** Run `pnpm vitest run tests/ui && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(ui): server-rendered dashboard pages"`

---

### Task 3: Local HTTP server

**Files:**
- Create: `src/ui/server.ts`
- Test: `tests/ui/server.test.ts`

**Interfaces:**
- **Consumes:** Tasks 1–2, `PlayClient.listImages` (Plan A) for the image proxy.
- **Produces:** `createUiServer(d: CliDeps, o: { port: number; onEdit: EditHandler; onPr: PrHandler; onStudio: StudioHandler }): Promise<{ url: string; close(): Promise<void>; csrf: string }>`
  - listens on `127.0.0.1`
  - **Routes** (exact):
    - `GET /`
    - `GET /apps/:id?lang=`
    - `GET /files/*`
    - `GET /live-image/:app/:lang/:type/:i` (looks up the cached live image URL server-side, fetches it with the Play token, streams the bytes, caches them in `<cache>/live-images/`)
    - `POST /apps/:id/edits` (JSON `{ lang, fields: Partial<PlayListing> }` → `onEdit`)
    - `POST /apps/:id/pr` → `onPr`
    - `POST /apps/:id/studio` → `onStudio`
    - `POST /refresh`
  - POST bodies are capped at 256 KB. Responses are JSON `{ ok: boolean; message: string }`.
  - Handlers are injected so tests can stub them. Task 4 provides the real ones.

**Steps:**
- [ ] **Step 1: Write the failing tests** (real server on port 0, global `fetch`).
  - `GET /` gives 200 HTML with app names
  - `GET /files/apps/muazzin/graphics/play/en-US/icon.png` gives 200 `image/png`
  - `GET /files/../storehub.yml` and `/files/apps/muazzin/state/ledger.yml` give 404 (Review Focus 2)
  - `POST /apps/muazzin/edits` without CSRF gives 403; with CSRF but `Origin: http://evil.test` gives 403; in both, `onEdit` is not called (Review Focus 3)
  - with a valid CSRF and origin, `onEdit` is called with the parsed body
  - a 300 KB body gives 413
  - the `url` host is `127.0.0.1`
- [ ] **Step 2:** Run `pnpm vitest run tests/ui/server.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Resolve file paths with `path.resolve` and check the prefix plus the allowed pattern. Compare CSRF tokens with `timingSafeEqual`.
- [ ] **Step 4:** Run `pnpm vitest run tests/ui && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(ui): local dashboard server with CSRF, origin and path guards"`

---

### Task 4: Edits and Create PR

**Files:**
- Create: `src/ui/edits.ts`
- Test: `tests/ui/edits.test.ts`

**Interfaces:**
- **Consumes:** `readPlayListings`/`writePlayListings`, `checkPlayContent`, `readBrand`, `renderDiffMarkdown` (with `imageBaseUrl`), `CliDeps.run`, `mustRun`.
- **Produces:**
  - `applyEdits(hubDir: string, appId: string, lang: Lang, fields: Partial<PlayListing>): Promise<{ issues: Issue[] }>`
    - writes only the given fields, and only if `lang` is in the app's Play languages (else throws `<lang> is not one of <app>'s languages.`)
    - returns the checks for that app
  - `createEditPr(d: CliDeps, appId: string, now: () => Date): Promise<{ url: string; branch: string; files: string[] }>`, following spec §5.9 and the Global Constraints, with the exact refusal messages above. Steps:
    1. `git rev-parse --abbrev-ref HEAD`
    2. `git fetch origin`
    3. `git rev-list --count HEAD..origin/main`
    4. `git status --porcelain -- <allowed paths>`
    5. `gh auth status`
    6. `git checkout -b <branch>`
    7. `git add -- <paths from status>`
    8. `git commit -m "chore(<app>): edit store listing"`
    9. `git push -u origin <branch>`
    10. `gh pr create --base main --head <branch> --title "Edit <name> store listing" --body-file -` (body piped via `input`, the rendered diff)
    11. `git checkout main`
  - If step 7, 8, 9 or 10 fails: `git checkout main`, then rethrow with the step named.

**Steps:**
- [ ] **Step 1: Write the failing tests** (temp hub, stubbed runner recording calls).
  - `applyEdits` changes only `shortDescription` and leaves `title` untouched
  - an unknown lang throws the exact message
  - `createEditPr`:
    - behind origin (`rev-list` returns `2`) refuses `Your hub is behind origin; pull first.` and makes no checkout (Review Focus 5)
    - porcelain output containing `apps/muazzin/state/ledger.yml` and `apps/muazzin/listing/play/en-US/title.txt` gives a `git add` that includes only the listing path, because the status query is limited to allowed paths and the result is filtered again (Review Focus 5)
    - no changes refuses `No changes to propose.`
    - the happy path returns the PR URL parsed from `gh` stdout, and the last runner call is `git checkout main`
    - a push failure ends with `git checkout main` and an error naming `push`
- [ ] **Step 2:** Run `pnpm vitest run tests/ui/edits.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run `pnpm vitest run tests/ui && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "feat(ui): text edits and Create PR via local git"`

---

### Task 5: `storehub ui` command, studio launch and README

**Files:**
- Create: `src/cli/commands/ui.ts`
- Modify: `src/cli/index.ts`, `templates/hub/README.md`
- Test: `tests/cli/ui.test.ts`

**Interfaces:**
- **Consumes:** Tasks 1–4, and Plan A's `screenshots --studio` code path (export its studio routine as `runStudio(d, appId, o)` from `src/cli/commands/screenshots.ts` if it isn't already exported).
- **Produces:** `storehub ui [--port 4848] [--no-open]`
  - starts `createUiServer` with handlers:
    - `onEdit` → `applyEdits`
    - `onPr` → `createEditPr`
    - `onStudio` → `runStudio` (needs a stored `--apk` path: the request body `{ apk }`, else refuse `Pass the release APK path to open the studio.`)
  - prints `storehub dashboard: <url>  (Ctrl+C to stop)`
  - opens the browser with `open <url>` (macOS), `xdg-open` (Linux) or `start` (Windows) through the runner, unless `--no-open`
  - stays running until SIGINT, then closes the server
  - README gains `## Dashboard`, covering what it shows, that it's local-only, the live cache and Refresh, editing, and Create PR rules

**Steps:**
- [ ] **Step 1: Write the failing tests.**
  - the command with `--no-open` and port 0 prints the dashboard URL and makes no `open` call; `GET` on it returns HTML; sending the abort signal closes it
  - without `--no-open` the runner gets `open http://127.0.0.1:<port>` on darwin (the platform is injected)
  - `onStudio` without an apk returns `{ ok:false, message:'Pass the release APK path to open the studio.' }`
- [ ] **Step 2:** Run `pnpm vitest run tests/cli/ui.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The command accepts an injectable `signal` so tests can stop it.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck && pnpm build`, then `node dist/cli.js ui --help`. Expected: PASS, and the help lists `--port` and `--no-open`.
- [ ] **Step 5: Commit.** `git commit -m "feat(cli): storehub ui local dashboard"`
