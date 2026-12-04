import { describe, expect, it } from 'vitest';
import { escapeHtml, renderAppPage, renderAppsPage } from '../../src/ui/render.js';
import type { AppView, DashboardData } from '../../src/ui/data.js';

const XSS = '<script>alert(1)</script> & "x"';

function view(over: Partial<AppView> = {}): AppView {
  return {
    id: 'muazzin',
    name: 'Muazzin',
    defaultLanguage: 'en-US',
    languages: ['en-US', 'ar'],
    live: {
      fetchedAt: '2026-12-02T10:00:00.000Z',
      state: {
        details: { defaultLanguage: 'en-US' },
        listings: { 'en-US': { title: 'Live title', shortDescription: 's', fullDescription: 'f' } },
        tracks: {},
        images: { 'en-US': { icon: [{ id: 'a', sha256: 'x', url: 'https://play-lh.googleusercontent.com/SECRET' }] } },
      },
    },
    repo: {
      listings: {
        'en-US': { title: 'Muazzin', shortDescription: 'short', fullDescription: 'full' },
        ar: { title: 'مؤذن', shortDescription: 'ق', fullDescription: 'ك' },
      },
      images: { 'en-US': { icon: [{ file: 'apps/muazzin/graphics/play/en-US/icon.png', sha256: 'y' }] } },
    },
    diff: { listingChanges: [{ lang: 'en-US', field: 'title', live: 'Live title', repo: 'Muazzin' }], newLanguages: ['ar'], liveOnlyLanguages: [], imageChanges: [] },
    issues: [],
    tracks: {},
    ...over,
  };
}

const o = { csrf: 'tok123', accent: '#112233', lang: 'en-US' };

describe('escapeHtml', () => {
  it('escapes the five characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });
});

describe('renderAppPage', () => {
  it('escapes a hostile title in live, proposed and textarea', () => {
    const v = view();
    v.live.state!.listings['en-US']!.title = XSS;
    v.repo.listings['en-US']!.title = XSS;
    const html = renderAppPage(v, o);
    expect(html).not.toContain('<script>alert(1)');
    const esc = '&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;';
    expect(html).toMatch(new RegExp(`<div>${esc.replace(/[()]/g, '\\$&')}</div>`)); // live cell
    expect(html).toMatch(new RegExp(`<textarea name="title"[^>]*>\\n${esc.replace(/[()]/g, '\\$&')}</textarea>`)); // proposed
  });

  it('escapes hostile app name and attribute contexts', () => {
    const html = renderAppPage(view({ name: '"><img src=x onerror=1>' }), o);
    expect(html).not.toContain('"><img src=x');
  });

  it('shows count/limit', () => {
    expect(renderAppPage(view(), o)).toContain('7/30');
  });

  it('marks an over-limit short description', () => {
    const v = view();
    v.repo.listings['en-US']!.shortDescription = 'a'.repeat(81);
    const html = renderAppPage(v, o);
    expect(html).toMatch(/class="[^"]*\bover\b[^"]*"[^>]*name="shortDescription"|name="shortDescription"[^>]*class="[^"]*\bover\b/);
    expect(html).toContain('81/80');
  });

  it('marks a changed field only', () => {
    const html = renderAppPage(view(), o);
    expect(html).toMatch(/<textarea[^>]*name="title"[^>]*changed/);
    expect(html).not.toMatch(/<textarea[^>]*name="shortDescription"[^>]*changed/);
  });

  it('renders the live error', () => {
    const html = renderAppPage(view({ live: { fetchedAt: null, error: 'Missing play-key', state: null }, diff: null }), o);
    expect(html).toContain('Live data unavailable: Missing play-key');
  });

  it('puts the csrf token in a meta tag and validates accent', () => {
    const html = renderAppPage(view(), o);
    expect(html).toContain('<meta name="csrf" content="tok123">');
    expect(html).toContain('#112233');
    const bad = renderAppPage(view(), { ...o, accent: 'red;}</style><script>x' });
    expect(bad).toContain('#2563EB');
    expect(bad).not.toContain('</style><script>x');
  });

  it('never emits Play image URLs and uses proxy and file paths', () => {
    const html = renderAppPage(view(), o);
    expect(html).not.toContain('play-lh.googleusercontent.com');
    expect(html).toContain('src="/live-image/muazzin/en-US/icon/0"');
    expect(html).toContain('src="/files/apps/muazzin/graphics/play/en-US/icon.png"');
  });

  it('says images are not set up when there are none', () => {
    const v = view({ repo: { listings: view().repo.listings, images: {} } });
    delete v.live.state!.images;
    expect(renderAppPage(v, o)).toContain('Images not set up yet');
  });

  it('only lists app languages and falls back to the default', () => {
    const html = renderAppPage(view(), { ...o, lang: 'fr' });
    expect(html).not.toContain('value="fr"');
    expect(html).toMatch(/<option value="en-US" selected>/);
    expect(html).toContain('name="title"');
  });

  it('shows only the error for an unreadable app', () => {
    const html = renderAppPage(
      view({ defaultLanguage: '', languages: [], live: { fetchedAt: null, state: null }, repo: { listings: {}, images: {} }, diff: null, issues: [{ level: 'error', code: 'app-unreadable', field: 'app', message: 'bad <yaml>' }] }),
      o,
    );
    expect(html).toContain('bad &lt;yaml&gt;');
    expect(html).not.toContain('<textarea');
  });
});

describe('inline script contract', () => {
  it('posts to the plan routes with the plan body shapes', () => {
    const html = renderAppPage(view(), o);
    expect(html).toContain("'/apps/'+encodeURIComponent(app)+'/'+path");
    expect(html).toContain("path='edits'");
    expect(html).toContain('body={lang:b.dataset.lang,fields:{}}');
    expect(html).toContain("body={apk:i?i.value:''}");
    expect(html).toContain('x-storehub-csrf');
    expect(html).toContain('id="apk"');
    expect(html).toContain('refresh=1');
    expect(html).not.toContain('/api/');
  });
});

describe('renderAppsPage', () => {
  it('lists every app with a link', () => {
    const data: DashboardData = { generatedAt: 'now', apps: [view(), view({ id: 'other', name: 'Other' })] };
    const html = renderAppsPage(data, { csrf: 'tok', accent: '#2563EB' });
    expect(html).toContain('href="/apps/muazzin"');
    expect(html).toContain('href="/apps/other"');
    expect(html).toContain('<meta name="csrf" content="tok">');
  });

  it('shows an unreadable app with its error', () => {
    const bad = view({ id: 'bad', name: 'Bad', issues: [{ level: 'error', code: 'app-unreadable', field: 'app', message: 'boom' }], diff: null });
    const html = renderAppsPage({ generatedAt: 'now', apps: [bad] }, { csrf: 't', accent: '#2563EB' });
    expect(html).toContain('href="/apps/bad"');
    expect(html).toContain('boom');
  });
});
