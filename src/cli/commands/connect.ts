import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { loadApp, loadHub } from '../../config/load.js';
import { PlayApiError, type PlayClient } from '../../play/client.js';
import { mustRun } from '../run.js';
import { CliRefusal, emit, type Ctx } from '../output.js';

interface Check { name: string; ok: boolean; endpoint?: string; status?: number; error?: string }

const describe = (e: unknown): Omit<Check, 'name' | 'ok'> =>
  e instanceof PlayApiError ? { endpoint: e.endpoint, status: e.status, error: e.message } : { error: (e as Error).message };

/** Exercises every Play permission later steps need. Changes nothing: the edit is always discarded. */
async function checkPlay(play: PlayClient): Promise<Check[]> {
  const checks: Check[] = [];
  const step = async (name: string, f: () => Promise<unknown>) => {
    try {
      await f();
      checks.push({ name, ok: true });
    } catch (e) {
      checks.push({ name, ok: false, ...describe(e) });
    }
  };
  let id: string | undefined;
  await step('Open an edit', async () => (id = await play.openEdit()));
  if (id === undefined) return checks;
  const edit = id;
  await step('Read app details', () => play.getDetails(edit));
  await step('Read store listings', () => play.listListings(edit));
  await step('Read the internal track', () => play.getTrack(edit, 'internal'));
  await step('Validate the edit', () => play.validateEdit(edit));
  await step('Discard the edit', () => play.deleteEdit(edit));
  return checks;
}

function parseKey(text: string, path: string): void {
  let key: { client_email?: unknown; private_key?: unknown } | undefined;
  try {
    key = JSON.parse(text) as typeof key;
  } catch { /* reported below, without the file's contents */ }
  if (!key || typeof key.client_email !== 'string' || typeof key.private_key !== 'string') {
    throw new CliRefusal(`${path} is not a Play service account key (JSON with client_email and private_key)`);
  }
}

export async function connect(
  ctx: Ctx,
  store: string,
  o: { app: string; key: string; setGithubSecret?: boolean },
): Promise<number> {
  const { d } = ctx;
  if (store !== 'play') throw new CliRefusal(`connect ${store} is not supported yet; only play`);
  const path = resolve(d.hubDir, o.key);
  const keyJson = await readFile(path, 'utf8');
  parseKey(keyJson, path);
  const rel = relative(resolve(d.hubDir), path);
  if (rel && !rel.startsWith('..') && !isAbsolute(rel)) d.stderr('Key file is inside the hub repo; keep it out of git.\n');
  const app = await loadApp(d.hubDir, o.app);

  const checks = await checkPlay(await d.playClient(app.stores.play.packageName, keyJson));
  const ok = checks.every((c) => c.ok);
  let githubSecret = false;
  if (ok) {
    await d.storeSecret('play-key', keyJson);
    if (o.setGithubSecret) {
      const { config } = await loadHub(d.hubDir);
      await mustRun(d.run, 'gh', ['secret', 'set', 'STOREHUB_PLAY_KEY', '--repo', config.hubRepo], { cwd: d.hubDir, input: keyJson });
      githubSecret = true;
    }
  }
  emit(ctx, { ok, checks, stored: ok, githubSecret }, [
    `Play permissions for ${app.stores.play.packageName}:`,
    ...checks.map((c) =>
      c.ok ? `✓ ${c.name}` : `✗ ${c.name}: ${c.endpoint ? `${c.endpoint} returned ${c.status}` : c.error}`),
    ok ? 'Stored the key in the keychain.' : 'Nothing stored. Grant the missing permission in Play Console, then run this again.',
    ...(githubSecret ? ['Set the STOREHUB_PLAY_KEY secret on the hub repo.'] : []),
  ]);
  return ok ? 0 : 1;
}
