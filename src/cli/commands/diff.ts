import { join } from 'node:path';
import { loadApp } from '../../config/load.js';
import { readPlayListings } from '../../content/listing.js';
import { diffPlay, renderDiffMarkdown } from '../../diff/diff.js';
import { readLiveState } from '../../play/state.js';
import { emit, type Ctx } from '../output.js';

const show = (s: string | null) => (s === null ? '(none)' : JSON.stringify(s.length > 80 ? `${s.slice(0, 77)}...` : s));

export async function diff(ctx: Ctx, appId: string, o: { markdown?: boolean }): Promise<number> {
  const app = await loadApp(ctx.d.hubDir, appId);
  const live = await readLiveState(await ctx.d.playClient(app.stores.play.packageName), []);
  const d = diffPlay(live, { listings: await readPlayListings(join(ctx.d.hubDir, 'apps', app.id)) });
  if (o.markdown && !ctx.json) {
    ctx.d.stdout(renderDiffMarkdown(app.id, d));
    return 0;
  }
  emit(ctx, d, [
    ...(d.listingChanges.length === 0 ? [`No listing changes for ${app.id}.`] : [`Listing changes for ${app.id} (live -> repo):`]),
    ...d.listingChanges.map((c) => `  ${c.lang} ${c.field}: ${show(c.live)} -> ${show(c.repo)}`),
    ...(d.newLanguages.length ? [`New languages: ${d.newLanguages.join(', ')}`] : []),
    ...(d.liveOnlyLanguages.length ? [`Live on Play but not in the repo (left alone): ${d.liveOnlyLanguages.join(', ')}`] : []),
  ]);
  return 0;
}
