import { join } from 'node:path';
import { loadApp } from '../../config/load.js';
import { pullPlay } from '../../play/state.js';
import { emit, type Ctx } from '../output.js';

export async function pull(ctx: Ctx, appId: string): Promise<number> {
  const app = await loadApp(ctx.d.hubDir, appId);
  const live = await pullPlay(await ctx.d.playClient(app.stores.play.packageName), join(ctx.d.hubDir, 'apps', app.id), []);
  const languages = Object.keys(live.listings).sort();
  emit(ctx, { app: app.id, languages }, `Pulled the live Play listing of ${app.id} into apps/${app.id}/listing/play (${languages.join(', ') || 'no languages'}).`);
  return 0;
}
