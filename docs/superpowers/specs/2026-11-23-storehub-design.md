# storehub: design

*Working name. Date: 2026-11-23. Status: draft for sign-off.*

This document starts in the muazzin repo because muazzin is the first app to use the tool. It moves into the storehub repo once that repo exists.

---

## 1. Intent

Ibrahim builds and runs several Expo apps: muazzin, masjidaa-app, qasd-app-mobile and storethisforme-app, with more to come. Setting each app up in the stores, and keeping each listing current, takes a lot of manual time today:

- listing text
- release notes
- icons and graphics
- screenshots
- languages
- the store questionnaires

Each app is done by hand, from scratch, and the apps drift apart in quality and branding.

storehub is **one opinionated, reusable system that takes an Expo app from "code merged" to "live and up to date in both stores"**. It automates every step the stores allow, uses AI to draft the content, and keeps a human in the loop exactly where something becomes public. Everything for all apps is managed **from one place** and **stays on brand** by default.

It is built for Ibrahim first and open-sourced once it has shipped his own apps.

### What success looks like
- Adding an existing app to storehub takes about 15 minutes, mostly answering questions about the app.
- A new app's unavoidable store-console work takes about an hour, guided by a checklist with every answer already drafted.
- After setup, a production release is one PR review. No store console visits are needed, except for the things only the console can do (section 6).
- A brand change, such as new colours or a new tone, rolls out to every app in one reviewed PR.
- A store rule change, a new store feature or an upcoming season (for example Ramadan) gets noticed for him, not by him.

---

## 2. Goals, non-goals, anti-goals

### Goals
1. **One central hub** holding every app's store content, the shared brand kit, credentials and automation.
2. **Two lanes:**
   - an **internal lane**, fully automatic, for testers
   - a **production lane**, where anything public goes through one PR review
3. **AI-drafted content:** release notes, listing copy, screenshot captions and translations, always written from the brand voice and the app's glossary.
4. **Checks before anything ships:**
   - fixed rules, which block a merge
   - an AI review, which only warns
5. **Visual assets:**
   - real-screen screenshots and preview videos (via Goldie)
   - the feature graphic, from templates
   - app icon variants, generated from one source file
6. **Language management:** add and remove languages, a glossary per language, out-of-date tracking, right-to-left text.
7. **A dashboard:** every app and both stores, live next to proposed, before anything goes live.
8. **A weekly watch:**
   - store rule changes
   - new store features
   - seasonal opportunities (an Islamic calendar for these apps)
   - competitors
   - drift between git and the stores
   - store feedback such as rejections
   - broken screenshot flows
9. **A new-app setup kit:** a guided checklist for steps only the console can do, drafted questionnaire answers, and privacy and support pages.
10. **Usable with Claude Code:** skills that drive the same command-line tool, so local work and CI behave identically.

### Non-goals
- Building, signing or OTA updates. EAS does these and keeps doing them.
- Apps not built with Expo and EAS (React Native without Expo, Flutter, native). The design shouldn't block these later, but it doesn't support them.
- Keyword research and other ASO analytics, beyond the optional competitor plug-in.
- Replying to reviews, and linking listing changes to conversion data. Both may come later.
- Hosting a multi-user web service with its own database.

### Anti-goals (would count as failure even if it technically works)
- **Anything public changes without a human seeing it first.** An app may opt out of the review step, except for removals (section 8).
- **AI-generated images in store graphics or icons.** Graphics come from real screens and brand templates.
- **A second source of truth.** Git in the hub is the truth. The dashboard and the stores are views of it, and drift is pulled back into git.
- **A half-applied publish.** A release either fully applies to a store or not at all.
- **Lock-in.** Content is plain files in an open layout (the fastlane-compatible folder structure), usable without storehub.
- **A first run that changes something.** Onboarding is read-only until the user publishes on purpose.

---

## 3. Constraints and facts the design rests on

Verified against official docs on 2026-11-23 unless marked otherwise.

**Expo and EAS**
- EAS Metadata (`store.config.json`) supports the **App Store only**. It covers localized text, What's New, categories, the age-rating questionnaire, review details and release settings. It does **not** cover screenshots, previews, the icon or App Privacy.
- EAS Submit for Android sets only:
  - the track
  - the release status
  - the rollout
  - `changesNotSentForReview`

  It has no notes, listing text or images.
- `eas submit` can create an app's first Play release on the internal track. The app record must already exist in Play Console.
- EAS Workflows jobs can run shell steps. File-type environment variables are exposed as file paths.
- The existing apps already use `appVersionSource: remote` with `autoIncrement`. That means **build numbers aren't known until the build runs.**

**Google Play Developer API**
- Has no way to create an app.
- **Edits are transactional:** open an edit, change several things, then commit or validate it.
- Covered:
  - Data safety (a CSV upload)
  - contact details
  - listings and images
  - track releases, including release notes, staged rollout, halting and country targeting
  - in-app products
- Console only:
  - content rating
  - target audience
  - the ads declaration
  - app access
  - government, financial and health declarations
  - category and tags
  - free or paid
  - promotional content
  - custom store listings
  - store listing experiments
- Personal accounts created after 13 November 2023 need a closed test with at least 12 testers for 14 days in a row before production.

**App Store Connect API**
- Has no way to create an app. It has no API for App Privacy labels.
- Covered:
  - bundle IDs, certificates and profiles
  - age rating
  - pricing and availability
  - localized text including What's New
  - screenshots and previews
  - review details
  - review submission
  - phased release
  - in-app events
  - custom product pages
  - product page experiments
- Export compliance is handled by `ITSAppUsesNonExemptEncryption`, set through Expo's `ios.config.usesNonExemptEncryption`.

**Store limits.** These are kept in a tested reference inside the tool, not hard-coded (see 7.4). For example:
- Play: name 30 characters, short description 80, full description 4,000, release notes 500 per language
- Play images: 2–8 phone screenshots; a 512×512 icon with alpha; a 1024×500 feature graphic with no alpha

**Tools**
- **Goldie** (MIT, Software Mansion Labs): makes screenshots and preview videos from replayable argent flows, plus a studio and checks.
  - App Store captures need macOS with Xcode simulators. Play captures run on Linux.
  - The bundled iPhone frames are CC BY 4.0, and the attribution must be kept.
- **GPC** (MIT, `@gpc-cli/cli`): a Play command-line tool, CI-ready, with dry-run and validate-only. It has one maintainer.

**Unverified, and the builder must confirm before relying on it**
- (U1) Whether a Play app still in draft accepts only releases marked as drafts.
- (U2) The full list of image types the Play API accepts.
- (U3) Whether GPC can apply listing, image and release-notes changes inside **one** edit.
- (U4) Whether Play policy rejections or warnings can be read through any API.
- (U5) Whether the npm name `storehub` is free.

---

## 4. Approaches considered

| Decision | Options considered | Chosen | Why |
|---|---|---|---|
| Build or adopt | (a) existing Claude skills; (b) Stora (hosted SaaS); (c) a thin, opinionated tool built on existing pieces | **(c)** | No existing skill or product covers the flow, the brand kit, a preview against live, or git ownership. Stora keeps content in its cloud, has no brand kit and no preview against live, and is a young solo project. The skills are fragments. |
| Where content lives | (a) a `store/` folder in every app repo; (b) **one central hub repo** | **(b)** | The user wants central management and consistent branding. One place for the brand kit, credentials, the dashboard and automation. App repos only gain a small notification step. |
| Human gate | (A) fully automatic, with approval only before production; (B) a PR for anything public, automatic for testers; (C) local only, run by hand | **(B)**, with **(C)** included through the skills, and **(A)** as a per-app setting | The gate sits exactly where judgement adds something a check can't. |
| Play publishing | fastlane `supply`; Gradle Play Publisher; GPC; direct Play API | **Direct Play edits API for publishing** (my call); GPC allowed for read-only and auxiliary commands | Publishing must be all-or-nothing (anti-goal), and (U3) is unverified. The edits surface needed is small: details, listings, images, tracks and validate. No Ruby, no Gradle. Gradle Play Publisher is in maintenance mode and needs a Gradle project. |
| App Store publishing | fastlane `deliver`; EAS Metadata; direct App Store Connect API | **EAS Metadata for text first; the App Store Connect API for screenshots, previews, submission, phased release and events** | EAS Metadata is official and already fits Expo. The App Store Connect API covers what it can't. |
| Screenshots | Maestro with hand-written flows; Stora-style AI exploration we build ourselves; **Goldie** | **Goldie behind an adapter** | Goldie already does "AI explores once, then replays without AI", plus framing, headlines, preview videos, checks and a studio, with Arabic fonts bundled. It's maintained by a serious React Native company. |
| AI provider | Claude only; swappable | **Swappable, Claude by default** | Open-source users bring their own keys. |
| Dashboard | hosted web app with a database; **local app over the hub, plus static PR previews** | **Local, plus static previews** | Keeps git as the single source of truth, needs no accounts, and is cheap to maintain. |

---

## 5. How it works

### 5.1 Pieces

1. **`storehub`**: the open-source tool, a TypeScript package on npm. Its parts:
   - `core`: the content model, schemas and the store reference
   - `cli`
   - `dashboard`
   - the adapters:
     - `play`
     - `apple-eas-metadata`
     - `apple-asc`
     - `goldie`
     - `ai`
   - the Claude Code plugin
2. **The hub repo**: one per person or organisation, private, created by `storehub init`. It holds the brand kit, every app's content, state, secrets and workflows.
3. **A notification step in each app repo**: a small job appended to the app's EAS workflow after submit. It tells the hub about each new build.

### 5.2 Hub layout

```
store-hub/
  storehub.yml                 # global settings: AI provider and models, gate defaults, watch schedule
  brand/
    brand.md                   # audience, voice, words and claims never used, style rules
    tokens.yml                 # colours, fonts (files under brand/fonts/), logo paths
    goldie/                    # theme mapping: template, frame, background, font settings
    templates/feature-graphic.html
    icon/                      # optional shared icon sources and rules
  apps/
    muazzin/
      app.yml                  # repo, bundle IDs, stores, languages, gates, rollout plan, seasons, competitors
      brand.override.md        # app-specific voice; tokens.override.yml if needed
      glossary/<lang>.yml      # how terms are written (Fajr, Athan, Salah…)
      listing/play/<lang>/     # title.txt, short_description.txt, full_description.txt (fastlane layout)
      listing/apple/<lang>/    # name, subtitle, description, keywords, promo text, URLs
      notes/<version>/<lang>.txt
      icon/source.svg (or .png)
      screenshots/             # goldie.config.ts, goldie.design.json, .argent/flows/, captions/<lang>.yml
      graphics/                # rendered outputs that get published (committed)
      setup/                   # drafted questionnaire answers and the checklist state for a new app
      pages/                   # privacy and support page sources
      state/
        ledger.yml             # builds seen: version, build number, track, commit SHA, date (bot-maintained)
        lang-status.yml        # per language: source hash it was drafted from, reviewed yes/no
  specs-overrides/             # optional local overrides of the store reference (rare)
  .github/workflows/           # internal lane, release, PR checks and preview, publish, watch
```

**How the files are organised**

- **Text** is plain files in the fastlane-compatible layout, so it can be read and edited without the tool.
- **Rendered images** that get published are committed. This makes PRs show them, and makes reverting a change work.
- **Raw captures** aren't committed.
- **Release notes are filed by app version** (for example `1.3.0`), not by build number. The build number is matched up from the ledger at publish time.

### 5.3 Flows

**A. First run (`storehub init`)**
1. Creates the hub repo from a template.
2. Asks for the brand basics (name, colours, fonts, logo, voice), or takes them from an existing app.
3. Writes `brand/`.

Nothing touches the stores.

**B. Connect credentials (`storehub connect play|apple`)**
1. Walks through the manual steps: create the Play service account and invite it with the right permissions, or generate the App Store Connect API key.
2. **Tests every permission it will later need, with real read and validate calls.** These calls change nothing. For Play, the test opens an edit and validates it, then discards it.
3. Stores the keys as hub GitHub secrets, and in the local keychain for local runs.
4. Reports exactly which permission is missing.

**C. Add an existing app (`storehub add <path-or-repo>`)**
1. Detects the app from its Expo config: bundle IDs, name, platforms and EAS project.
2. **Pulls the live listing from both stores into `apps/<id>/`** (read-only).
3. Asks about the audience, the app's voice, glossary terms, seasonal calendar and competitors. Writes `app.yml`, the brand override and the glossary.
4. Optionally has Goldie's agent explore the app and write flows. This step can be skipped.
5. Opens a PR on the **app repo** adding the notification step to its EAS workflow, with a scoped dispatch token as an EAS secret.
6. Opens a PR on the hub with all of the above.

After this, the dashboard shows the app's real live state. Nothing has been published.

**D. Set up a new app (`storehub add --new`)**
1. Creates the hub entry with drafted listing copy.
2. Scans the code (permissions, SDKs, analytics, network calls) and **drafts answers** for:
   - Play: content rating, target audience, ads, app access
   - Apple: App Privacy
   - **Play Data safety**, which is pushed through the API
3. Generates privacy and support pages and publishes them, giving stable public URLs.
4. Generates icon variants from `icon/source`.
5. Produces **an ordered checklist of the steps only the console can do**, with the drafted answers inline:
   - create the app record
   - fill each form
   - category
   - free or paid
   - for a new personal Play account, the 12-tester, 14-day closed test
6. Checks each item off automatically wherever the API can confirm it.
7. The first build goes through EAS as normal: `eas submit` creates the first internal release.

**E. Internal lane (automatic)**
1. The app's EAS workflow builds and submits to the internal track (or TestFlight), as today.
2. The notification step sends `{app, platform, version, buildNumber, commitSha}` to the hub.
3. The hub:
   - adds the build to `state/ledger.yml`, committed by a bot
   - drafts **tester notes** from the commits since the previous internal build
   - runs the checks
   - attaches the notes to that internal release
4. No PR.
5. If the checks fail, the hub attaches neutral notes ("Bug fixes and improvements") and opens an issue.

**F. Production lane (one PR)**
1. Started by "Release <app>": a workflow button, `storehub release <app>`, or the `store-release` skill.
2. It picks **the latest internal build that hasn't been released yet**, or one the user names.
3. It drafts **production notes in every language** from the commits since the last production release. Fixes shipped earlier as OTA updates are included, since they're in the commit range.
4. It includes any pending listing, caption or graphic changes, and re-renders screenshots if their flows or the screens changed and a capture machine is available. Otherwise it flags them as stale.
5. It runs the checks, plus validate-only calls against the stores.
6. It opens a PR with:
   - text before and after
   - rendered images
   - the rollout plan
   - a link to the preview
7. **The user edits if needed and merges.**
8. The publish workflow then:
   - **Play:** one edit that updates listings, images and details, then promotes the chosen build from internal to production with the approved notes and the first rollout step, then commits
   - **App Store:** pushes the text with EAS Metadata, sends screenshots and previews through the App Store Connect API, submits for review, and sets up a phased release if configured

   It records the result in the ledger and comments on the PR.

**G. Listing, caption or brand changes**
- Any PR touching an app's content runs the checks and posts a preview. Merging publishes **only the content that changed**, as one change per store.
- A change under `brand/` re-renders every affected app in one PR.

**H. Languages**
- **`storehub lang add <app> <lang>`**
  - Drafts the listing, current notes and captions using the brand and that language's glossary.
  - Creates the glossary if it doesn't exist, through a short question round.
  - Marks the language `reviewed: false`.
  - Opens a PR.
- **Out of date.** When the source language changes, other languages whose source hash no longer matches are flagged and redrafted in the same PR.
- **Right-to-left** languages render correctly in Goldie output and in the templates.
- **`storehub lang remove`** always goes through a PR, even if the app has turned the gate off.
- **Screenshots** reuse the source-language captures with translated captions, unless the app is localized and `localizedCaptures` is on (iOS only in Goldie).

**F2. Promotion path and versions** *(my calls, added after the builder check)*

*Promotion path.* `app.yml` sets the path a build takes. The default is `internal → production`. An app on a new personal Play account uses `internal → closed → production` until it has production access. The production lane promotes along this path, and the ledger records each track a build has been on.

*Versions.* The app version is fixed inside the binary, so storehub cannot set it when it promotes a build. Instead:
- After each production publish, storehub opens a PR on the app repo that bumps `expo.version` to the next version. Builds after that carry the upcoming version, so release notes filed by version stay correct.
- The version bump follows the commits: `feat` gives a minor bump, fix-only gives a patch bump, and the user can edit the PR.
- If builds since the last production release still carry the old version, `release` stops and asks for the bump first. It never publishes two different releases under the same version.
- Build numbers stay remote-managed by EAS.

**I. Rollouts and undo**
- **Rollout plan.** `app.yml` holds a plan, for example `[10, 50, 100]` with a minimum number of days per step.
- **Advancing.** `storehub rollout <app> next` advances it, or the weekly watch proposes advancing it. Halting is immediate through `storehub rollout <app> halt`.
- **Automatic halt on crash spikes** comes in the watch phase.
- **Undo.** Reverting a merged PR republishes the previous files. A build that's already promoted isn't un-promoted. Instead, its notes and listing go back to the previous version, and the rollout can be halted.

**J. Weekly watch (scheduled workflow, results as one issue plus PRs)**
1. **Rules.** Reads official Play and Apple policy and developer announcements. When a limit, size or requirement changes:
   - opens a PR updating the store reference, including its source and check date
   - lists which apps now fail a check
2. **Features.** Lists new store features with a short note on how each applies to each app. Adopting one is a PR.
3. **Seasons.** A computed Hijri calendar per app, with a ±1–2 day window because of moon sighting. About four weeks ahead of each season it drafts a seasonal package:
   - **App Store:** in-app events and adjusted text, **published on merge**
   - **Play:** promotional content **prepared as a checklist to paste in**, because the API doesn't support it
   - **both:** seasonal captions or short-description changes, which revert automatically after the season
4. **Competitors.** Optional plug-in, off by default, backed by an ASO provider such as Sonar's free tier. **No scraping.**
5. **Drift.** Compares live listings with git. If someone edited in a console, it opens a PR that pulls the change into git.
6. **Store feedback:**
   - Apple review status and rejection messages through the App Store Connect API
   - Play, as far as an API allows (U4)
   - for each, it opens an issue with a drafted reply or fix
7. **Flow health.** Test-replays the screenshot flows where a capture machine is available. If one breaks, it opens a PR in which Goldie's agent repairs the flow.
8. **Rollouts.** Proposes or applies the next rollout step, and halts on crash spikes once vitals are wired in.

### 5.4 Dashboard (`storehub ui`)
- A local web app over the hub plus cached live snapshots.
- **Views:**
  - **all apps:** health, pending changes, rollout state, languages and how out of date each is, this week's watch items
  - **one app:** both stores side by side, **live next to proposed** for each language. Text has character counts; screenshots and graphics are drawn roughly as the store shows them; current track state and notes are shown.
- **Editing** in the UI writes the files in the hub working tree. Approving is still done by opening or merging a PR. The UI never publishes directly.
- **Screenshot design** opens Goldie's studio; it isn't rebuilt.
- **PR previews.** The same views export as a static snapshot for each PR. Requirement: it is **private and opens on a phone** from the PR link. Hosting is the builder's choice (section 10).

### 5.5 Claude Code plugin
Skills that drive the CLI:
- `storehub-setup`: init, connect and add
- `storehub-release`
- `storehub-lang`
- `storehub-new-app`: setup kit and checklist
- `storehub-screenshots`: wraps Goldie's skill

The skills add the conversation (questions, explanations, reviewing drafts with the user). The CLI does all the actions, so local and CI behave the same.

---

## 6. What's manual and what's automated

| Kind | Items |
|---|---|
| **Manual, forced by the stores** (storehub shows a checklist and verifies via the API where it can) | Developer accounts and identity verification. Apple: D-U-N-S number for organisations, agreements, tax and banking, generating the API key. Play: creating the service account and inviting it. Creating each app record (both stores). Play: content rating, target audience, ads, app access, declarations, category and tags, free or paid, the closed-test requirement for new personal accounts. Apple: App Privacy labels. Play: promotional content, custom store listings, listing experiments. |
| **Prepared by storehub, pasted in by you** | Answers for every console-only form above, drafted from a scan of the code. Play promotional content for seasons. |
| **Fully automated** | Play: Data safety, contact details, listings, images, release notes, tracks, rollout and halting. Apple: age rating, pricing and availability, text and What's New, screenshots and previews, review details, submission, phased release, in-app events, custom product pages, experiments. Export compliance through `app.json`. Drafting, checks, rendering, icon variants, privacy and support pages, the watch, drift, ledger upkeep. |
| **Manual by choice (guardrails)** | Merging anything public. The brand itself (icon design, colours, voice). Glossaries. Going to production and the rollout pace. Approving replies to store rejections. |

---

## 7. Component details

### 7.1 AI drafting
- **Provider.** Accessed through a provider-neutral layer. Default: Claude. Each task (notes, listing, captions, translation, review, watch triage) can set its own model in `storehub.yml`. *Suggested defaults (my call): Sonnet 5.5 for drafting and translation, Haiku 5.5 for classification and triage.*
- **Inputs:** `brand.md` and the app's override, the glossary, the store limits, the current live text, and the commit range. Commits are filtered by conventional-commit type: `feat` and `fix` are user-facing, while `chore`, `ci`, `refactor`, `test` and `docs` are dropped unless their message marks them user-facing.
- **Output** is structured, validated against a schema, and run through the checks. On a failed check, it retries **once** with the errors passed back. If it still fails, the content goes to the PR marked as failing.
- **Translations** are written natively within each language's limits, not by squeezing an English draft into fewer characters.
- **Commit messages are untrusted input.** The AI output is only ever text that goes through checks and human review. It never triggers actions.

### 7.2 Checks
- **Errors, which block a merge:**
  - limits
  - required fields
  - image size, format, alpha and count
  - missing languages
  - leftover placeholders
  - banned words and claims (from `brand.md`, plus store rules such as "#1", "best", "free" and calls to action)
  - glossary violations
  - unreviewed languages in a production release
- **Warnings, which never block:**
  - the AI review: claims not backed by the commits or the app, tone drift from `brand.md`
  - stale screenshots
  - captions that don't match their screen
- **Stores' own validation:** a Play edit validate, and Apple's equivalent where one exists, runs before merge.

### 7.3 Rendering
- **Screenshots and preview videos:** Goldie, run locally by default through the skill. CI capture is optional: Play works on Linux, while the App Store needs a macOS runner started by hand. The Goldie theme comes from `brand/goldie` plus the app override. Captions come from `captions/<lang>.yml`, drafted by 7.1.
- **Feature graphic and other templated graphics:** HTML templates filled with brand tokens and copy, rendered to PNG in a headless browser (Playwright, my call), then checked.
- **Icons:** from `icon/source`:
  - the Play 512 icon
  - the Apple 1024 icon
  - Android adaptive foreground and background, and monochrome
  - iOS dark and tinted variants

  Optionally it writes them into the app repo through a PR. Consistency checks run across apps (size, safe area, background colour within the brand palette).

### 7.4 Store reference
- A versioned data package inside the tool. Every value carries:
  - its official source URL
  - the date it was last checked
- **Has its own tests.** Public fragments seen elsewhere (Stora's `store-rules`) contain wrong values, for example a Play screenshot minimum of 1080 and no-alpha Play icons.
- The weekly watch proposes updates as PRs.

### 7.5 Publishing adapters
- **Play** (direct edits API; GPC allowed for read-only or auxiliary use). One edit per publish holds details, listings for every language, images, and the track release with notes and rollout fraction. It validates, then commits. `changesNotSentForReview` is available as an option. Dry-run means validate and discard.
- **Apple, text:** EAS Metadata, with `store.config.json` generated from `listing/apple/`.
- **Apple, everything else:** the App Store Connect API for screenshots and previews, review details, review submission, phased release and in-app events.
- **Partial failure.** Within one store, a failure means nothing is committed. Across the two stores, the result is reported per store and can be retried per store.

### 7.6 Hub ↔ app repos
- **App repo to hub:** the notification step sends a GitHub `repository_dispatch` to the hub, carrying the build details.
- **Hub to app repo:** reads commit history and opens PRs for the notification step and icon changes.
- **Auth:** recommended is a GitHub App installed on the hub and app repos. A fine-grained token is acceptable for single users. The builder picks the default (section 10).
- **Several owners.** Apps may belong to different GitHub owners and different EAS accounts. Each app's `app.yml` records its own GitHub repo and EAS owner, and the GitHub App is installed per owner. Nothing assumes a single account. *(my call)*

### 7.7 Secrets
- **Hub secrets only:**
  - the Play service account JSON
  - the App Store Connect API key
  - the AI key
  - the GitHub App credentials
- **App repos** hold only the scoped dispatch token, as an EAS secret.
- **Local runs** use the OS keychain.
- Logs never print secrets. Drafted demo-account details for App Review are stored as secrets, never in files.

---

## 8. Guardrails

1. **Anything public needs a merged PR.** Per app, `app.yml` can set `gate: auto` for the content of the production lane. Even then:
   - removing a language or listing, and any change to pricing or availability, always needs a PR
   - the dashboard shows "auto" in red
2. **Errors block merges.** The AI review only warns.
3. **Production gets only builds that went through the internal track.**
4. **The first run and onboarding are read-only.**
5. **Every publish is recorded:** the PR and merge commit, the ledger entry, and a comment on the PR with each store's response.
6. **Undo is reverting the PR.**

---

## 9. Phases (each phase is usable on its own)

| # | Phase | Contents | Done when |
|---|---|---|---|
| 1 | **Core, Play, muazzin** | `init`, `connect play`, `add` (pulling live, read-only), ledger, internal-lane notes, release PR, checks, store reference (Play), Play edits publishing, rollout steps, undo, dry-run, the app-repo notification step | A muazzin production release ships through one merged PR, with drafted notes and no console visit. |
| 2 | **Setup kit** | `add --new`, code scan, drafted form answers, Data safety through the API, the console checklist with API verification, privacy and support pages, icon variants | A new app reaches the internal track with a complete listing, using under an hour of console time. |
| 3 | **Brand and visuals** | Brand kit and overrides, Goldie adapter and theme mapping, feature graphic templates, languages (add, remove, out of date, glossary, right-to-left) | muazzin's listing is live in English and Arabic with branded screenshots, and a brand change re-renders the app in one PR. |
| 4 | **Dashboard** | `storehub ui`, live next to proposed, editing, PR previews | Every pending change for every app can be reviewed visually, including on a phone. |
| 5 | **App Store** | `connect apple`, EAS Metadata text, App Store Connect screenshots and previews, review submission, phased release, in-app events; onboard masjidaa-app | A masjidaa-app release goes to both stores from one PR. |
| 6 | **Watch** | Rules, features, seasons (Hijri), competitor plug-in, drift, store feedback, flow health, rollout proposals and halting | A weekly issue arrives, and the next seasonal package arrives as a PR on time. |
| 7 | **Open source** | Docs, examples, the template hub, a clean plugin install, a contribution guide | An outside Expo developer goes from `init` to automated notes in under 30 minutes. |

The tool's repo is **public from phase 1 but not promoted until phase 7** (my call). The hub repo is always private.

---

## 10. Decided vs left to the builder

**Decided with the user**
- Build a thin, opinionated, Expo-only tool rather than adopting Stora or existing skills.
- A central hub repo, a shared brand kit, and central management.
- Two lanes, with a PR as the gate for anything public.
- A dashboard showing live next to proposed.
- Language management.
- The watch covers rules, features, seasons, competitors and more ("a bit of everything").
- Goldie for screenshots.
- Use as much automation as the stores allow, with the manual and automated split in section 6.

**Answered after the builder check**
- **Play account:** muazzin is on an **organisation** account, so the closed-test requirement doesn't apply. The default promotion path is `internal → production`. The closed-test path stays in the design for other users.
- **Deadline:** none. The phase order stands.
- **Language review:** Ibrahim reviews every language himself in the PR. No separate reviewer role is needed. If a team ever needs one, CODEOWNERS per language folder can be added later.
- **Accounts:** all apps and the hub move under **one** GitHub owner and one EAS account. Moving muazzin from `masjidaa` to `bisicos` is a one-off. Support for several owners stays in the design for open-source users, but phase 1 only needs one.
- **Phase 1 prerequisite:** if muazzin has never been released to production, the console-only first-launch forms (section 6) must be completed before phase 1's exit test. The phase 2 checklist can be used early for this.

**My calls (the user can override)**
- The working name.
- Direct Play edits API for publishing.
- EAS Metadata, then the App Store Connect API, for Apple.
- Playwright for templates.
- Model defaults.
- Release notes filed by version.
- Committing rendered images.
- A bot-maintained ledger.
- Local-first screenshots.
- The configurable promotion path (default `internal → production`).
- storehub opens version-bump PRs on the app repo after each production release.
- Support for several GitHub owners and EAS accounts.
- A public tool repo from phase 1.
- Phase order.

**Left to the builder**
- Internal code structure, and the monorepo and build tooling (pnpm workspaces suggested).
- The exact schemas for `storehub.yml` and `app.yml`, following section 5.2.
- GitHub auth default: GitHub App or token.
- Where PR previews and the privacy and support pages are hosted. Requirements:
  - previews are private and open on a phone
  - the pages are public with stable URLs
- Dashboard framework.
- How the Hijri calendar is computed (a library or tables, within the ±1–2 day window).
- Which ASO provider the competitor plug-in uses first.
- Resolving U1–U5 (section 3). For U3, if GPC can't use a single edit, publishing uses the direct API as decided.

---

## 11. Open risks
- **Goldie and GPC are young projects, each with one main author.** Both sit behind adapters, so they can be swapped out.
- **App Store captures need macOS,** so fully hands-off screenshot updates for the App Store need a paid macOS runner.
- **Store API changes.** Mitigated by the store reference and the weekly watch.
- **AI cost in CI.** Small per release (a few drafting calls), but the watch and translations add up. The models are configurable per task.
- **Wrong legal answers.** The drafted questionnaire answers are only as good as the code scan. The user attests to them, so the checklist must say so.

---

## Sources
- Expo: [EAS Metadata](https://docs.expo.dev/eas/metadata), [Android submit](https://docs.expo.dev/submit/android), [Manual Android submit](https://docs.expo.dev/submit/android-manual/), [Workflows syntax](https://docs.expo.dev/eas/workflows/syntax/), [Environment variables](https://docs.expo.dev/eas/environment-variables/), [app.json config](https://docs.expo.dev/versions/latest/config/app/)
- Google Play: [Developer API reference](https://developers.google.com/android-publisher/api-ref/rest), [edits.tracks](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.tracks), [Data safety API](https://developers.google.com/android-publisher/api-ref/rest/v3/applications/dataSafety), [Store listing requirements](https://support.google.com/googleplay/android-developer/answer/9859152), [Testing requirements for new personal accounts](https://support.google.com/googleplay/android-developer/answer/14151465), [Developer verification](https://developer.android.com/developer-verification)
- Apple: [App Store Connect API apps](https://developer.apple.com/documentation/appstoreconnectapi/apps), [App Privacy](https://developer.apple.com/help/app-store-connect/manage-app-information/manage-app-privacy), [Review submissions](https://developer.apple.com/documentation/appstoreconnectapi/review-submissions), [App events](https://developer.apple.com/documentation/appstoreconnectapi/app-events), [Export compliance key](https://developer.apple.com/documentation/bundleresources/information-property-list/itsappusesnonexemptencryption)
- Tools: [Goldie](https://github.com/software-mansion-labs/goldie), [argent](https://github.com/software-mansion/argent), [GPC](https://github.com/yasserstudio/gpc), [expo/skills](https://github.com/expo/skills), [Stora](https://www.stora.sh/) and [storasource](https://github.com/storasource)
