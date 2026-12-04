import { describe, expect, it } from 'vitest';
import { ui, uiStudioHandler } from '../../src/cli/commands/ui.js';
import { cliHarness } from '../helpers/cli.js';

const URL_RE = /storehub dashboard: (http:\/\/127\.0\.0\.1:\d+)  \(Ctrl\+C to stop\)\n/;

async function start(h: Awaited<ReturnType<typeof cliHarness>>, o: { open: boolean; platform?: NodeJS.Platform }) {
  let out = '';
  const ac = new AbortController();
  const d = { ...(await dep(h)), stdout: (s: string) => void (out += s) };
  const done = ui({ d, json: false }, { port: 0, open: o.open, signal: ac.signal, platform: o.platform ?? 'darwin' });
  for (let i = 0; i < 200 && !URL_RE.test(out); i++) await new Promise((r) => setTimeout(r, 10));
  return { ac, done, out: () => out };
}

async function dep(h: Awaited<ReturnType<typeof cliHarness>>) {
  const { buildDeps } = await import('../../src/cli/deps.js');
  return buildDeps(h.hubDir, {
    run: async (cmd, args) => (h.runs.push({ cmd, args }), { code: 0, stdout: '', stderr: '' }),
  });
}

describe('storehub ui', () => {
  it('prints the URL, serves HTML, makes no open call with --no-open, and stops on abort', async () => {
    const h = await cliHarness();
    const s = await start(h, { open: false });
    const url = URL_RE.exec(s.out())![1]!;
    const res = await fetch(`${url}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(h.runs).toEqual([]);
    s.ac.abort();
    expect(await s.done).toBe(0);
    await expect(fetch(`${url}/`)).rejects.toThrow();
  });

  it('opens the browser through the runner on each platform', async () => {
    for (const [platform, cmd, args] of [
      ['darwin', 'open', []],
      ['linux', 'xdg-open', []],
      ['win32', 'cmd', ['/c', 'start', '']],
    ] as const) {
      const h = await cliHarness();
      const s = await start(h, { open: true, platform });
      const url = URL_RE.exec(s.out())![1]!;
      await new Promise((r) => setTimeout(r, 20));
      expect(h.runs).toEqual([{ cmd, args: [...args, url] }]);
      s.ac.abort();
      await s.done;
    }
  });

  it('refuses the studio without an apk', async () => {
    const h = await cliHarness();
    const handler = uiStudioHandler(await dep(h));
    expect(await handler('muazzin', { apk: '' })).toEqual({ ok: false, message: 'Pass the release APK path to open the studio.' });
  });

  it('starts the studio without waiting, refuses a second one for the same app, and logs the result', async () => {
    const h = await cliHarness();
    let out = '';
    const d = { ...(await dep(h)), stdout: (s: string) => void (out += s) };
    let finish!: (r: { ok: boolean; message: string }) => void;
    const calls: string[] = [];
    const handler = uiStudioHandler(d, (_d, app, o) => {
      calls.push(`${app}:${o.apk}`);
      return new Promise((r) => (finish = r));
    });
    expect(await handler('muazzin', { apk: '/a.apk' })).toEqual({
      ok: true, message: 'Screenshot studio opened. Close it to save your changes back to the hub.',
    });
    expect(await handler('muazzin', { apk: '/a.apk' })).toEqual({ ok: false, message: 'The screenshot studio is already open for muazzin.' });
    finish({ ok: true, message: 'applied' });
    await new Promise((r) => setTimeout(r, 10));
    expect(out).toContain('applied');
    expect((await handler('muazzin', { apk: '/a.apk' })).ok).toBe(true);
    expect(calls).toHaveLength(2);
  });
});
