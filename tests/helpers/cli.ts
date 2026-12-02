import { cp, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliDeps } from '../../src/cli/deps.js';
import { runCli } from '../../src/cli/index.js';
import type { RunResult } from '../../src/cli/run.js';
import { createPlayClient } from '../../src/play/client.js';
import type { PlayLiveState } from '../../src/types.js';
import { createFakeGitHubClient, type FakeGitHubClient } from './fake-github.js';
import { FakeModel } from './fake-model.js';
import { createFakePlay, type FakePlay } from './fake-play.js';

export interface RunCall { cmd: string; args: string[]; cwd?: string; input?: string }

export const FIXTURES = join(import.meta.dirname, '../fixtures');

export async function copyFixture(name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `storehub-${name}-`));
  await cp(join(FIXTURES, name), dir, { recursive: true });
  return dir;
}

export interface CliHarness {
  hubDir: string;
  fake: FakePlay;
  github: FakeGitHubClient;
  model: FakeModel;
  runs: RunCall[];
  packages: string[];
  run(...argv: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

export async function cliHarness(o: {
  hubDir?: string;
  live?: PlayLiveState;
  responses?: unknown[];
  answers?: string[];
  runner?: (c: RunCall) => Partial<RunResult> | undefined;
  deps?: Partial<CliDeps>;
} = {}): Promise<CliHarness> {
  const hubDir = o.hubDir ?? (await copyFixture('hub'));
  const fake = createFakePlay(o.live ?? { details: { defaultLanguage: 'en-US' }, listings: {}, tracks: {} });
  const github = createFakeGitHubClient({});
  const model = new FakeModel(o.responses ?? [{ notes: { 'en-US': 'Fixed a crash.' } }]);
  const runs: RunCall[] = [];
  const packages: string[] = [];
  const answers = [...(o.answers ?? [])];
  return {
    hubDir, fake, github, model, runs, packages,
    async run(...argv) {
      let stdout = '';
      let stderr = '';
      const code = await runCli(argv, {
        cwd: hubDir,
        deps: {
          run: async (cmd, args, opts) => {
            const call: RunCall = { cmd, args, ...(opts?.cwd ? { cwd: opts.cwd } : {}), ...(opts?.input !== undefined ? { input: opts.input } : {}) };
            runs.push(call);
            return { code: 0, stdout: '', stderr: '', ...o.runner?.(call) };
          },
          prompt: async () => answers.shift() ?? '',
          stdout: (s) => void (stdout += s),
          stderr: (s) => void (stderr += s),
          secret: async (name) => {
            throw new Error(`secret ${name} must not be read in tests`);
          },
          storeSecret: async () => {},
          playClient: async (packageName) => {
            packages.push(packageName);
            return createPlayClient({ serviceAccountJson: '{}', packageName, fetch: fake.fetch, getAccessToken: async () => 't' });
          },
          github: async () => github,
          model: async () => model,
          now: () => '2026-12-01T00:00:00Z',
          ...o.deps,
        },
      });
      return { code, stdout, stderr };
    },
  };
}
