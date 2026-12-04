import { createInterface, type Interface } from 'node:readline';
import { createModel, type TextModel } from '../ai/provider.js';
import { loadApp, loadHub } from '../config/load.js';
import type { HubConfig } from '../config/schema.js';
import { createOctokitClient, type GitHubClient } from '../github/client.js';
import { TEMPLATES_DIR } from '../index.js';
import type { LaneDeps } from '../lanes/deps.js';
import { createPlayClient, type PlayClient } from '../play/client.js';
import { osKeychain, resolveSecret, type SecretName } from '../secrets/secrets.js';
import { spawnRunner, type Runner } from './run.js';

export interface CliDeps {
  hubDir: string;
  templatesDir: string;
  run: Runner;
  prompt: (question: string) => Promise<string>;
  /** Releases stdin when the run ends. */
  close: () => void;
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  secret: (name: SecretName) => Promise<string>;
  storeSecret: (name: SecretName, value: string) => Promise<void>;
  /** A Play client for one package. `keyJson` overrides the stored key (used by connect). */
  playClient: (packageName: string, keyJson?: string) => Promise<PlayClient>;
  github: () => Promise<GitHubClient>;
  model: (hub: HubConfig) => Promise<TextModel>;
  now: () => string;
  /** Renders HTML to a PNG screenshot; tests inject a stub. Default: Playwright Chromium. */
  renderHtml?: (html: string) => Promise<Buffer>;
  /** Passed to the lanes; tests inject an instant one. */
  sleep?: (ms: number) => Promise<void>;
}

/** One readline for the whole run, so piped answers are not lost between questions. */
function stdinPrompter(): { prompt: (q: string) => Promise<string>; close: () => void } {
  let rl: Interface | undefined;
  let closed = false;
  const lines: string[] = [];
  const waiting: ((line: string) => void)[] = [];
  const open = () => {
    if (rl) return;
    rl = createInterface({ input: process.stdin });
    rl.on('line', (l) => (waiting.length ? waiting.shift()!(l) : lines.push(l)));
    rl.on('close', () => {
      closed = true;
      while (waiting.length) waiting.shift()!('');
    });
  };
  return {
    async prompt(q) {
      open();
      // stderr, so --json output on stdout stays valid JSON.
      process.stderr.write(q);
      if (lines.length) return lines.shift()!;
      if (closed) return '';
      return new Promise((resolve) => waiting.push(resolve));
    },
    close: () => rl?.close(),
  };
}

/** The only place real dependencies are built; tests pass fakes through `overrides`. */
export function buildDeps(hubDir: string, overrides: Partial<CliDeps> = {}): CliDeps {
  const stdin = stdinPrompter();
  const secret = overrides.secret ?? ((name: SecretName) => resolveSecret(name));
  return {
    hubDir,
    templatesDir: TEMPLATES_DIR,
    run: spawnRunner,
    prompt: stdin.prompt,
    close: stdin.close,
    stdout: (s) => void process.stdout.write(s),
    stderr: (s) => void process.stderr.write(s),
    secret,
    storeSecret: (name, value) => osKeychain.set(name, value),
    playClient: async (packageName, keyJson) =>
      createPlayClient({ serviceAccountJson: keyJson ?? (await secret('play-key')), packageName }),
    github: async () => createOctokitClient(await secret('github-token')),
    model: async (hub) => createModel(hub.ai, 'draft', await secret('ai-key')),
    now: () => new Date().toISOString(),
    ...overrides,
  };
}

/** Resolves on first use, so a command only asks for the secrets it actually needs. */
function lazy<T extends object>(make: () => Promise<T>): T {
  let p: Promise<T> | undefined;
  return new Proxy({} as T, {
    get(_t, key) {
      if (key === 'then') return undefined;
      return async (...args: unknown[]) => {
        const obj = (await (p ??= make())) as Record<PropertyKey, (...a: unknown[]) => unknown>;
        return obj[key]!(...args);
      };
    },
  });
}

/** Lane dependencies for one app: its Play package, plus GitHub and the model on demand. */
export async function laneDeps(d: CliDeps, appId: string): Promise<LaneDeps> {
  const { config: hub } = await loadHub(d.hubDir);
  const app = await loadApp(d.hubDir, appId);
  return {
    hubDir: d.hubDir,
    hub,
    play: await d.playClient(app.stores.play.packageName),
    github: lazy(() => d.github()),
    model: lazy(() => d.model(hub)),
    now: d.now,
    ...(d.sleep ? { sleep: d.sleep } : {}),
  };
}
