import { createUiServer, type StudioHandler } from '../../ui/server.js';
import { editHandler, prHandler } from '../../ui/edits.js';
import type { CliDeps } from '../deps.js';
import type { Ctx } from '../output.js';
import { runStudio } from './screenshots.js';

type StudioRunner = typeof runStudio;

/**
 * Studio handler: starts the (long-running) studio and answers at once; the design is applied
 * when the studio exits and the result goes to the CLI's stdout. One studio per app at a time.
 */
export function uiStudioHandler(d: CliDeps, run: StudioRunner = runStudio): StudioHandler {
  const open = new Set<string>();
  return async (appId, { apk }) => {
    if (!apk) return { ok: false, message: 'Pass the release APK path to open the studio.' };
    if (open.has(appId)) return { ok: false, message: `The screenshot studio is already open for ${appId}.` };
    open.add(appId);
    void run(d, appId, { apk })
      .catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }))
      .then((r) => {
        open.delete(appId);
        d.stdout(`${appId} studio: ${r.ok ? '✓' : '✗'} ${r.message}\n`);
      });
    return { ok: true, message: 'Screenshot studio opened. Close it to save your changes back to the hub.' };
  };
}

const opener = (platform: NodeJS.Platform, url: string): [string, string[]] =>
  platform === 'darwin' ? ['open', [url]] : platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];

/** Serves the local dashboard until Ctrl+C (or `signal` aborts). */
export async function ui(
  ctx: Ctx,
  o: { port: number; open: boolean; signal?: AbortSignal; platform?: NodeJS.Platform },
): Promise<number> {
  const { d } = ctx;
  const server = await createUiServer(d, {
    port: o.port,
    onEdit: editHandler(d),
    onPr: prHandler(d),
    onStudio: uiStudioHandler(d),
  });
  d.stdout(`storehub dashboard: ${server.url}  (Ctrl+C to stop)\n`);
  if (o.open) {
    const [cmd, args] = opener(o.platform ?? process.platform, server.url);
    try {
      await d.run(cmd, args);
    } catch {
      d.stderr(`Could not open the browser; open ${server.url} yourself.\n`);
    }
  }
  const stop = new AbortController();
  const onSigint = () => stop.abort();
  process.once('SIGINT', onSigint);
  o.signal?.addEventListener('abort', onSigint, { once: true });
  if (o.signal?.aborted) stop.abort();
  if (!stop.signal.aborted) await new Promise<void>((r) => stop.signal.addEventListener('abort', () => r(), { once: true }));
  process.off('SIGINT', onSigint);
  await server.close();
  return 0;
}
