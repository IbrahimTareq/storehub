import { spawn } from 'node:child_process';

export interface RunResult { code: number; stdout: string; stderr: string }
export interface RunOptions {
  cwd?: string;
  input?: string;
  /** Added to the parent environment. */
  env?: Record<string, string>;
  /** Hands the terminal to the child (stdin, stdout, stderr); the result's output is then empty. */
  inherit?: boolean;
}
/** Runs an external program (git, gh) without a shell. Never throws on a non-zero exit. */
export type Runner = (cmd: string, args: string[], opts?: RunOptions) => Promise<RunResult>;

export const spawnRunner: Runner = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
      stdio: opts.inherit ? 'inherit' : ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin?.end(opts.input ?? '');
  });

/** Runs and throws on a non-zero exit. The error names the command, never its input. */
export async function mustRun(run: Runner, cmd: string, args: string[], opts?: RunOptions): Promise<RunResult> {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) {
    const detail = r.stderr.trim().split('\n').at(-1) ?? '';
    throw new Error(`${cmd} ${args.slice(0, 2).join(' ')} failed (exit ${r.code})${detail ? `: ${detail}` : ''}`);
  }
  return r;
}
