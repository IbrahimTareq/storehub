# Store hub

This private repo holds the store listings, release notes and release state for your apps.
[storehub](https://www.npmjs.com/package/storehub-cli) reads and writes it; every store change goes through a PR.

## Layout

- `storehub.yml`: hub settings (this repo's name, AI models)
- `brand/brand.md`: voice and the words never to use
- `apps/<id>/app.yml`: one app's repo, package name, languages and rollout steps
- `apps/<id>/listing/play/<lang>/`: `title.txt`, `short_description.txt`, `full_description.txt`
- `apps/<id>/notes/<version>/<lang>.txt`: production release notes
- `brand/tokens.yml`, `brand/goldie.yml`, `brand/templates/`, `brand/fonts/`: the look of store graphics and screenshots
- `apps/<id>/screenshots/`: `scenes.yml` and `captions/<lang>.yml` for phone screenshots
- `apps/<id>/graphics/`: `feature-graphic.yml` (copy) and `play/<lang>/` (the images that get published)
- `apps/<id>/state/` and `apps/<id>/releases/`: maintained by the bot; don't edit by hand

## Adding an app

```sh
npx storehub-cli@0.1.0 add <app-repo-path> --key <service-account.json>
npx storehub-cli@0.1.0 connect play --app <id> --key <service-account.json> --set-github-secret
```

`add` uses the key only for a read-only pull and never stores it. `connect` checks every permission, then stores
the key in your keychain and sets the hub secret. Keep the key file outside this repo.

## Store visuals

Store images are only published once `apps/<id>/graphics/play/` exists. Until then `check` warns
(`images-not-set-up`) and Play's images are left as they are. Once it exists, the default language needs every
enabled image type: phone screenshots, the feature graphic and the icon.

One-time setup on your machine:

```sh
avdmanager create avd -n storehub-pixel -k "system-images;android-35;google_apis;arm64-v8a" -d pixel_9_pro
npx playwright install chromium
```

Use a Pixel 10 Pro profile instead of `pixel_9_pro` if your SDK has one. Add the font files named in
`brand/tokens.yml` to `brand/fonts/`.

You also need a release APK (a debug build does not work). Either build it locally:

```sh
eas build --local -p android --profile preview
```

or download the latest preview build from EAS.

### Screenshots

1. List the scenes to capture in `apps/<id>/screenshots/scenes.yml` (an id, a flow and a note each). A flow is
   an argent flow recorded with Goldie's agent skill; flows live in `apps/<id>/screenshots/flows/`.
2. Draft the captions: `npx storehub-cli@0.1.0 screenshots <app> --draft-captions`. Review them and set
   `locked: true` on the ones you want kept; locked captions are never overwritten.
3. Capture: `npx storehub-cli@0.1.0 screenshots <app> --apk <release.apk>`. This runs Goldie and writes the
   images to `apps/<id>/graphics/play/<lang>/phoneScreenshots/`.
4. To adjust the layout by eye, add `--studio` (the Goldie studio); what you save is applied back into the hub.

Commit the result in a PR. `check` fails a scene that has no caption once `scenes.yml` lists scenes.

### Feature graphic and icon

Write the headline (and optional subhead) per language in `apps/<id>/graphics/feature-graphic.yml`, then run:

```sh
npx storehub-cli@0.1.0 graphics <app>
```

It renders the 1024x500 feature graphic from `brand/templates/feature-graphic.html` and makes the 512x512 icon
from the app's `expo.icon`. Run it with `--app-repo <path>` if the app's checkout is not the one `add` recorded.

### Posting the preview video

The preview video goes to YouTube, not to storehub. Upload it there and paste the link into the Play Console
listing by hand.

## Secrets

Set these in the repo's Actions secrets:

- `STOREHUB_PLAY_KEY`: the Play service account JSON (`storehub connect play --set-github-secret` sets it)
- `ANTHROPIC_API_KEY`: drafts tester and release notes
- `STOREHUB_GITHUB_TOKEN`: a fine-grained token with **Contents: write** and **Pull requests: write** on this repo
  and the app repos, and **Issues: write** on this repo (the internal lane opens issues here)

Each app repo needs one EAS environment variable, `STOREHUB_DISPATCH_TOKEN` (secret, production environment): a
fine-grained token allowed to send repository dispatches to this repo. `storehub add` opens the PR that uses it.

## Branch protection

The publish, internal-lane and rollout workflows push the bot's state commits straight to `main`. If `main` is
protected, allow the GitHub Actions bot (and the user that owns `STOREHUB_GITHUB_TOKEN`) to push to it. Otherwise
those pushes fail after the store change is already applied; the run says so, and re-running it records the change.

## Workflows

- `internal-lane.yml`: a new build reached the internal track; record it and attach tester notes
- `release.yml`: run by hand to open the release PR for a tested build
- `pr-check.yml`: checks content and rehearses the publish on every PR
- `publish.yml`: publishes merged changes to Play
- `rollout.yml`: run by hand to step, halt or resume a production rollout

The internal lane runs in its own concurrency group (`storehub-internal`), so it may race a publish on the
ledger. A failed run is safe to re-run.

## Undo

Reverting a release PR after it was published is not the undo path: Play keeps what was published. Instead:

- open a follow-up PR that changes the notes or listing back; merging it publishes the old text
- stop a rollout with `npx storehub-cli@0.1.0 rollout <app> halt` (or run the Rollout workflow with `halt`)

## Commands

```sh
npx storehub-cli@0.1.0 check            # content checks, no store access
npx storehub-cli@0.1.0 diff <app>       # repo vs live listing
npx storehub-cli@0.1.0 pull <app>       # live listing into the repo
npx storehub-cli@0.1.0 rollout <app> next|halt|resume
npx storehub-cli@0.1.0 screenshots <app> # phone screenshots; --draft-captions first
npx storehub-cli@0.1.0 graphics <app>    # feature graphic and icon
npx storehub-cli@0.1.0 ui                # local dashboard
```

## Dashboard

`npx storehub-cli@0.1.0 ui [--port 4848] [--no-open]` serves a dashboard of every app: its Play listing, images,
captions, and what differs from the live store. Stop it with Ctrl+C.

- **Local only.** It listens on 127.0.0.1, so nothing outside your machine can reach it, and write requests
  need a token the page gets when it loads.
- **Live cache and Refresh.** The live Play listing is read once and cached; the dashboard shows the cached copy and
  its age. Press Refresh to fetch it again.
- **Editing text.** The title, short description and full description can be edited per language. Saving writes the
  hub files and runs the content checks; nothing is published.
- **Create PR.** Commits your edits on a new branch and opens a pull request with `gh`. It refuses unless you are on
  `main` and not behind `origin`, and unless the only changed files are listings, images and captions. It never
  includes anything under `state/` or `releases/`. `gh` must be installed and signed in (`gh auth login`).
- **Screenshot studio.** Opens the Goldie studio for an app (you give the release APK path); closing it saves your
  changes back to the hub.
