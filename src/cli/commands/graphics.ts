import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { enabledImageTypes, loadBrandKit, type BrandKit } from '../../brand/kit.js';
import { hasErrors } from '../../check/check.js';
import { checkPlayImages } from '../../check/images.js';
import { loadApp } from '../../config/load.js';
import { resolveAppRepo } from '../../config/paths.js';
import { readRepoImages } from '../../content/images.js';
import {
  ChromiumMissingError,
  defaultRenderHtml,
  FeatureCopy,
  fillFeatureTemplate,
  renderFeatureGraphic,
} from '../../visuals/feature-graphic.js';
import { makePlayIcon } from '../../visuals/icon.js';
import { CliRefusal, emit, formatIssue, type Ctx } from '../output.js';

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

async function readCopy(appDir: string): Promise<FeatureCopy> {
  const path = join(appDir, 'graphics/feature-graphic.yml');
  try {
    return FeatureCopy.parse(parse(await readFile(path, 'utf8')) ?? {});
  } catch (e) {
    if (missing(e)) throw new CliRefusal(`Missing ${path}. Add a headline (and optional subhead) per language.`);
    throw e;
  }
}

async function iconSource(repo: string): Promise<string> {
  let icon: unknown;
  try {
    icon = (JSON.parse(await readFile(join(repo, 'app.json'), 'utf8')) as { expo?: { icon?: unknown } }).expo?.icon;
  } catch (e) {
    if (missing(e)) throw new CliRefusal(`No app.json in ${repo}.`);
    throw new CliRefusal(`Could not read ${join(repo, 'app.json')}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof icon !== 'string' || !icon) throw new CliRefusal(`${join(repo, 'app.json')} has no expo.icon.`);
  return resolve(repo, icon);
}

/** Writes the Play feature graphic and icon under apps/<id>/graphics/play. Never commits. */
export async function graphics(ctx: Ctx, appId: string, opts: { appRepo?: string; lang?: string }): Promise<number> {
  const { d } = ctx;
  const app = await loadApp(d.hubDir, appId);
  const play = app.stores.play;
  if (opts.lang && !play.languages.includes(opts.lang)) {
    throw new CliRefusal(`${opts.lang} is not a Play language of ${appId} (${play.languages.join(', ')}).`);
  }
  const appDir = join(d.hubDir, 'apps', app.id);
  const langs = opts.lang ? [opts.lang] : play.languages;
  const written: string[] = [];
  const notes: string[] = [];
  const out = (lang: string, file: string) => join(appDir, 'graphics/play', lang, file);

  if (app.visuals.play.featureGraphic.enabled) {
    let kit: BrandKit;
    try {
      kit = await loadBrandKit(d.hubDir, appDir);
    } catch (e) {
      throw new CliRefusal(e instanceof Error ? e.message : String(e));
    }
    const copy = await readCopy(appDir);
    let template: string;
    try {
      template = await readFile(kit.featureTemplatePath, 'utf8');
    } catch (e) {
      throw new CliRefusal(`Could not read the feature graphic template ${kit.featureTemplatePath}: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const lang of langs) {
      const headline = copy.headline[lang];
      if (!headline) {
        notes.push(`! ${lang}: no headline in graphics/feature-graphic.yml, skipped`);
        continue;
      }
      const html = fillFeatureTemplate(template, {
        kit, lang, headline, ...(copy.subhead?.[lang] ? { subhead: copy.subhead[lang]! } : {}),
      });
      try {
        await renderFeatureGraphic(html, out(lang, 'featureGraphic.png'), {
          background: kit.tokens.colors.background,
          render: d.renderHtml ?? defaultRenderHtml,
        });
      } catch (e) {
        if (e instanceof ChromiumMissingError) throw new CliRefusal(e.message);
        throw e;
      }
      written.push(`graphics/play/${lang}/featureGraphic.png`);
    }
  }

  if (!opts.lang || opts.lang === play.defaultLanguage) {
    let repo: string;
    try {
      repo = await resolveAppRepo(app.id, opts.appRepo);
    } catch (e) {
      throw new CliRefusal((e as Error).message);
    }
    try {
      await makePlayIcon(await iconSource(repo), out(play.defaultLanguage, 'icon.png'));
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('Icon source')) throw new CliRefusal(e.message);
      throw e;
    }
    written.push(`graphics/play/${play.defaultLanguage}/icon.png`);
  }

  // Screenshots are `storehub screenshots`' job, so their absence is not a graphics failure.
  const all = await checkPlayImages(appDir, {
    languages: play.languages,
    defaultLanguage: play.defaultLanguage,
    enabled: enabledImageTypes(app),
  });
  const issues = all.filter((i) => !i.field.endsWith('phoneScreenshots'));
  // ...but publishing refuses without them, so a commit of graphics/play now would only half land.
  const phoneMissing = (await readRepoImages(appDir))[play.defaultLanguage]?.phoneScreenshots === undefined;
  const warnings = phoneMissing
    ? [`Phone screenshots are missing for ${play.defaultLanguage}; publishing will refuse until you run storehub screenshots. Don't commit graphics/play yet.`]
    : [];
  const ok = !hasErrors(issues);
  emit(ctx, { ok, written, issues, warnings }, [
    ...written.map((w) => `✓ wrote ${relative(d.hubDir, join(appDir, w))}`),
    ...notes,
    ...warnings.map((w) => `! ${w}`),
    ...issues.map(formatIssue),
  ]);
  return ok ? 0 : 1;
}
