import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { BrandKit } from '../../src/brand/kit.js';
import { defaultRenderHtml, FeatureCopy, fillFeatureTemplate, renderFeatureGraphic } from '../../src/visuals/feature-graphic.js';
import { makePng } from '../helpers/png.js';

const kit = (o: { logo?: boolean } = {}): BrandKit => ({
  tokens: {
    colors: { primary: '#111111', background: '#FAFAFA', text: '#222222', accent: '#333333' },
    fonts: { heading: { family: 'Head', files: { '700': 'h.ttf' } }, body: { family: 'Body', files: { '400': 'b.ttf' } } },
  },
  goldie: {},
  fontFiles: [
    { family: 'Head', weight: '700', path: '/brand/fonts/h.ttf' },
    { family: 'Body', weight: '400', path: '/brand/fonts/b.ttf' },
  ],
  ...(o.logo === false ? {} : { logoPath: '/brand/logo.png' }),
  featureTemplatePath: '/x',
});

const TEMPLATE = `<html lang="{{lang}}" dir="{{dir}}"><style>{{fontFaces}} body{background:{{colors.background}};color:{{colors.text}};font-family:'{{fonts.body}}'}
h1{font-family:'{{fonts.heading}}';color:{{colors.primary}}} p{color:{{colors.accent}}}</style>
<body><h1>{{headline}}</h1><p>{{subhead}}</p>
  <img src="{{logo}}" alt="">
</body></html>`;

describe('fillFeatureTemplate', () => {
  it('sets rtl for Arabic, keeps the headline unchanged, and fills every placeholder', () => {
    const html = fillFeatureTemplate(TEMPLATE, { kit: kit(), lang: 'ar', headline: 'مؤذن', subhead: 'صلاتك' });
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('lang="ar"');
    expect(html).toContain('<h1>مؤذن</h1>');
    expect(html).toContain('#FAFAFA');
    expect(html).toContain("font-family:'Head'");
    expect(html).toContain('src="file:///brand/logo.png"');
    expect(html).toContain('@font-face');
    expect(html).toContain('url("file:///brand/fonts/h.ttf")');
    expect(html).not.toContain('{{');
  });

  it('uses the base subtag for direction', () => {
    expect(fillFeatureTemplate(TEMPLATE, { kit: kit(), lang: 'ar-SA', headline: 'x' })).toContain('dir="rtl"');
    expect(fillFeatureTemplate(TEMPLATE, { kit: kit(), lang: 'he', headline: 'x' })).toContain('dir="rtl"');
    expect(fillFeatureTemplate(TEMPLATE, { kit: kit(), lang: 'en-US', headline: 'x' })).toContain('dir="ltr"');
  });

  it('escapes the copy', () => {
    const html = fillFeatureTemplate(TEMPLATE, { kit: kit(), lang: 'en-US', headline: '<b>x</b>', subhead: 'a & "b"' });
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('<b>');
    expect(html).toContain('a &amp; &quot;b&quot;');
  });

  it('does not expand placeholders that appear in the copy', () => {
    const html = fillFeatureTemplate(TEMPLATE, { kit: kit(), lang: 'en-US', headline: '{{logo}}' });
    expect(html).toContain('<h1>{{logo}}</h1>');
  });

  it('removes the logo element when there is no logo', () => {
    const html = fillFeatureTemplate(TEMPLATE, { kit: kit({ logo: false }), lang: 'en-US', headline: 'x' });
    expect(html).not.toContain('<img');
    expect(html).not.toContain('{{');
  });

  it('throws on a placeholder it does not know', () => {
    expect(() => fillFeatureTemplate('<p>{{nope}}</p>', { kit: kit(), lang: 'en', headline: 'x' })).toThrow(
      'Unfilled template placeholder: {{nope}}',
    );
  });

  it('fills the shipped template completely', async () => {
    const tpl = await readFile(join(import.meta.dirname, '../../templates/hub/brand/templates/feature-graphic.html'), 'utf8');
    expect(fillFeatureTemplate(tpl, { kit: kit(), lang: 'en-US', headline: 'Hi' })).not.toContain('{{');
  });
});

describe('FeatureCopy', () => {
  it('accepts per-language headlines and optional subheads', () => {
    expect(FeatureCopy.parse({ headline: { 'en-US': 'A' }, subhead: { 'en-US': 'B' } }).headline['en-US']).toBe('A');
    expect(() => FeatureCopy.parse({ subhead: {} })).toThrow();
  });
});

describe('renderFeatureGraphic', () => {
  it('writes a 1024x500 PNG without alpha, creating folders', async () => {
    const out = join(await mkdtemp(join(tmpdir(), 'fg-')), 'a/b/featureGraphic.png');
    await renderFeatureGraphic('<html></html>', out, { background: '#FAFAFA', render: async () => makePng(1024, 500, { alpha: true }) });
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height, meta.hasAlpha, meta.format]).toEqual([1024, 500, false, 'png']);
  });
});

describe.skipIf(!process.env.STOREHUB_E2E)('real browser', () => {
  it('renders the default template at 1024x500', async () => {
    const tpl = await readFile(join(import.meta.dirname, '../../templates/hub/brand/templates/feature-graphic.html'), 'utf8');
    const html = fillFeatureTemplate(tpl, { kit: kit({ logo: false }), lang: 'en-US', headline: 'Hello', subhead: 'World' });
    const out = join(await mkdtemp(join(tmpdir(), 'fg-e2e-')), 'f.png');
    await renderFeatureGraphic(html, out, { background: '#FAFAFA', render: defaultRenderHtml });
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height, meta.hasAlpha]).toEqual([1024, 500, false]);
  });
});
