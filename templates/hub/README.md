# Store hub

This private repo holds the store listings, release notes and release state for your apps.
[storehub](https://www.npmjs.com/package/storehub-cli) reads and writes it; every store change goes through a PR.

## Layout

- `storehub.yml`: hub settings (this repo's name, AI models)
- `brand/brand.md`: voice and the words never to use
- `apps/<id>/app.yml`: one app's repo, package name, languages and rollout steps
- `apps/<id>/listing/play/<lang>/`: `title.txt`, `short_description.txt`, `full_description.txt`
- `apps/<id>/notes/<version>/<lang>.txt`: production release notes
- `apps/<id>/state/` and `apps/<id>/releases/`: maintained by the bot; don't edit by hand

## Adding an app

```sh
npx storehub-cli@0.1.0 add <app-repo-path> --key <service-account.json>
npx storehub-cli@0.1.0 connect play --app <id> --key <service-account.json> --set-github-secret
```

`add` uses the key only for a read-only pull and never stores it. `connect` checks every permission, then stores
the key in your keychain and sets the hub secret. Keep the key file outside this repo.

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
```
