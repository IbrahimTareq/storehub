import { PLAY_SPEC } from '../specs/play.js';
import { countChars } from '../specs/count.js';
import type { ImageType, Issue, Lang, PlayListing } from '../types.js';
import type { AppView, DashboardData, TrackSummary } from './data.js';

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const e = escapeHtml;
const DEFAULT_ACCENT = '#2563EB';
const accentOf = (a: string) => (/^#[0-9a-fA-F]{6}$/.test(a) ? a : DEFAULT_ACCENT);
const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

const FIELDS: { field: keyof PlayListing; label: string; rows: number }[] = [
  { field: 'title', label: 'Title', rows: 1 },
  { field: 'shortDescription', label: 'Short desc', rows: 2 },
  { field: 'fullDescription', label: 'Full desc', rows: 10 },
];
const IMAGE_ROWS: { type: ImageType; label: string }[] = [
  { type: 'icon', label: 'Icon' },
  { type: 'featureGraphic', label: 'Feature graphic' },
  { type: 'phoneScreenshots', label: 'Screenshots' },
];

const CSS = (accent: string) => `
:root{--accent:${accent};--line:#d9dde3;--muted:#5b6470;--bad:#b42318;--warn:#a15c00}
*{box-sizing:border-box}
body{margin:0;font:15px/1.5 system-ui,sans-serif;color:#1b1f24;background:#f6f7f9}
main{max-width:1100px;margin:0 auto;padding:24px 16px 64px}
a{color:var(--accent)}
header.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:16px}
header.bar h1{font-size:20px;margin:0 auto 0 0}
button,.btn,select{font:inherit;padding:6px 12px;border:1px solid var(--line);border-radius:6px;background:#fff;color:inherit;text-decoration:none;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:16px}
.tile{background:#fff;border:1px solid var(--line);border-radius:8px;padding:12px}
.tile b{display:block;font-size:12px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.04em}
.grid{display:grid;grid-template-columns:130px 1fr 1fr;gap:1px;background:var(--line);border:1px solid var(--line);border-radius:8px;overflow:hidden}
.grid>div{background:#fff;padding:10px;min-width:0;overflow-wrap:anywhere}
.grid .h{background:#eef0f3;font-weight:600}
.grid .l{color:var(--muted);font-weight:600}
textarea{width:100%;font:inherit;padding:6px;border:1px solid var(--line);border-radius:6px;resize:vertical}
textarea.changed{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
textarea.over{border-color:var(--bad);box-shadow:0 0 0 1px var(--bad)}
.count{font-size:12px;color:var(--muted)}.count.over{color:var(--bad);font-weight:600}
.note{color:var(--muted)}.err{color:var(--bad)}.warn{color:var(--warn)}
.imgs img{max-height:120px;max-width:100%;margin:0 6px 6px 0;border:1px solid var(--line);border-radius:4px}
ul{margin:0;padding-left:18px}
.apps{display:grid;gap:12px}
.card{background:#fff;border:1px solid var(--line);border-radius:8px;padding:12px 16px}
#status{margin-left:8px}
@media(max-width:700px){.tiles{grid-template-columns:1fr}.grid{grid-template-columns:1fr}}
`;

// Static script, no interpolation. Enhances counts and saving; the pages work without it.
const SCRIPT = `
(function(){
var csrf=document.querySelector('meta[name="csrf"]').content;
function count(t){var c=document.querySelector('[data-count-for="'+t.name+'"]');var n=t.value.length,l=+t.dataset.limit;
 if(c){c.textContent=n+'/'+l;c.classList.toggle('over',n>l);}t.classList.toggle('over',n>l);}
function post(url,body){return fetch(url,{method:'POST',headers:{'content-type':'application/json','x-storehub-csrf':csrf},body:JSON.stringify(body||{})})
 .then(function(r){return r.text().then(function(t){var j;try{j=JSON.parse(t)}catch(_){j={}}return {ok:r.ok,j:j}})});}
function say(m){var s=document.getElementById('status');if(s)s.textContent=m;}
document.querySelectorAll('textarea[data-limit]').forEach(function(t){t.addEventListener('input',function(){count(t)});count(t);});
document.querySelectorAll('select[name="lang"]').forEach(function(s){s.addEventListener('change',function(){s.form.submit()});});
document.querySelectorAll('[data-action]').forEach(function(b){b.addEventListener('click',function(ev){
 ev.preventDefault();var app=b.dataset.app,a=b.dataset.action,body={},path=a;
 if(a==='save'){path='edits';body={lang:b.dataset.lang,fields:{}};document.querySelectorAll('textarea[data-limit]').forEach(function(t){body.fields[t.name]=t.value;});}
 if(a==='studio'){var i=document.getElementById('apk');body={apk:i?i.value:''};}
 say('Working...');
 post('/apps/'+encodeURIComponent(app)+'/'+path,body).then(function(r){
  var s=document.getElementById('status');if(!s)return;s.textContent=(r.j&&r.j.message)||(r.ok?'Done':'Failed');
  if(r.j&&typeof r.j.url==='string'&&/^https?:\\/\\//.test(r.j.url)){var l=document.createElement('a');l.href=r.j.url;l.textContent=' Open';l.target='_blank';l.rel='noopener';s.appendChild(l);}
  if(r.ok&&r.j&&r.j.ok&&a==='save')location.reload();
 },function(){say('Request failed');});
});});
})();
`;

function layout(title: string, o: { csrf: string; accent: string }, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="csrf" content="${e(o.csrf)}">
<title>${e(title)}</title>
<style>${CSS(accentOf(o.accent))}</style></head>
<body><main>
${body}
</main>
<script>${SCRIPT}</script>
</body></html>`;
}

const unreadableIssue = (app: AppView): Issue | undefined => app.issues.find((i) => i.code === 'app-unreadable');

function trackText(t: TrackSummary | undefined): string {
  if (!t) return 'None';
  const parts = [`build ${t.versionCodes.join(', ')}`, t.status];
  if (t.userFraction !== undefined) parts.push(`${Math.round(t.userFraction * 100)}%`);
  return parts.join(' · ');
}

function pendingCount(app: AppView): string {
  if (!app.diff) return 'Unknown';
  const d = app.diff;
  return String(d.listingChanges.length + d.imageChanges.length + d.newLanguages.length);
}

export function renderAppsPage(data: DashboardData, o: { csrf: string; accent: string }): string {
  const cards = data.apps.map((app) => {
    const bad = unreadableIssue(app);
    const link = `<a href="/apps/${encodeURIComponent(app.id)}">${e(app.name)}</a>`;
    if (bad) return `<div class="card"><h2>${link}</h2><p class="err">${e(bad.message)}</p></div>`;
    const errors = app.issues.filter((i) => i.level === 'error').length;
    const warnings = app.issues.filter((i) => i.level === 'warning').length;
    const live = app.live.error ? `<span class="err">Live data unavailable: ${e(app.live.error)}</span>` : app.live.fetchedAt ? `Live data ${e(app.live.fetchedAt)}` : 'No live data yet';
    return `<div class="card"><h2>${link}</h2>
<div class="note">${live}</div>
<ul><li>Production: ${e(trackText(app.tracks.production))}</li><li>Internal: ${e(trackText(app.tracks.internal))}</li><li>Pending changes: ${e(pendingCount(app))}</li><li>Checks: ${errors} errors, ${warnings} warnings</li></ul></div>`;
  });
  return layout('Storehub', o, `<header class="bar"><h1>Storehub</h1><span class="note">Generated ${e(data.generatedAt)}</span></header>
<div class="apps">${cards.join('\n') || '<p class="note">No apps in this hub yet.</p>'}</div>`);
}

function imageCells(app: AppView, lang: Lang, type: ImageType, setUp: boolean): [string, string] {
  if (!setUp) return ['<span class="note">Images not set up yet</span>', '<span class="note">Images not set up yet</span>'];
  const live = app.live.state?.images?.[lang]?.[type] ?? [];
  const repo = app.repo.images[lang]?.[type] ?? [];
  const l = live.length
    ? live.map((_, i) => `<img alt="" loading="lazy" src="/live-image/${encodeURIComponent(app.id)}/${encodeURIComponent(lang)}/${encodeURIComponent(type)}/${i}">`).join('')
    : '<span class="note">None</span>';
  const r = repo.length
    ? repo.map((i) => `<img alt="" loading="lazy" src="/files/${encodePath(i.file)}">`).join('')
    : '<span class="note">None</span>';
  return [`<div class="imgs">${l}</div>`, `<div class="imgs">${r}</div>`];
}

export function renderAppPage(app: AppView, o: { csrf: string; accent: string; lang: Lang }): string {
  const bad = unreadableIssue(app);
  const title = `${app.name} · Storehub`;
  const back = '<a href="/">All apps</a>';
  if (bad) {
    return layout(title, o, `<header class="bar"><h1>${e(app.name)}</h1>${back}</header><p class="err">${e(bad.message)}</p>`);
  }
  const lang = app.languages.includes(o.lang) ? o.lang : app.defaultLanguage;
  const appUrl = `/apps/${encodeURIComponent(app.id)}`;
  const liveListing = app.live.state?.listings[lang];
  const repoListing = app.repo.listings[lang];
  const changed = new Set(app.diff?.listingChanges.filter((c) => c.lang === lang).map((c) => c.field));
  const setUp = app.imagesSetUp;
  const liveStatus = app.live.error
    ? app.live.fetchedAt
      ? `<span class="err">Live data from ${e(app.live.fetchedAt)} (refresh failed: ${e(app.live.error)})</span>`
      : `<span class="err">Live data unavailable: ${e(app.live.error)}</span>`
    : app.live.fetchedAt ? `<span class="note">Live data ${e(app.live.fetchedAt)}</span>` : '<span class="note">No live data yet</span>';

  const options = app.languages.map((l) => `<option value="${e(l)}"${l === lang ? ' selected' : ''}>${e(l)}</option>`).join('');
  const header = `<header class="bar"><h1>${e(app.name)}</h1>
<form method="get" action="${appUrl}"><select name="lang" aria-label="Language">${options}</select><noscript> <button type="submit">Go</button></noscript></form>
<a class="btn" href="${appUrl}?lang=${encodeURIComponent(lang)}&amp;refresh=1">Refresh</a>
<input id="apk" type="text" name="apk" placeholder="Path to APK" aria-label="APK path" size="28">
<button type="button" data-action="studio" data-app="${e(app.id)}">Open screenshot studio</button>
<button type="button" class="primary" data-action="pr" data-app="${e(app.id)}">Create PR</button>
${liveStatus}<span id="status" class="note" role="status"></span>
${back}</header>`;

  const latest = app.latestPublished;
  const tiles = `<div class="tiles">
<div class="tile"><b>Production</b>${e(trackText(app.tracks.production))}${latest ? `<div class="note">Latest ${e(latest.version)} at ${latest.rolloutPct}%, ${e(latest.status)}</div>` : ''}</div>
<div class="tile"><b>Internal</b>${e(trackText(app.tracks.internal))}${app.pendingRelease ? `<div class="note">Pending ${e(app.pendingRelease.version)} (${e(app.pendingRelease.buildNumber)})</div>` : ''}</div>
<div class="tile"><b>Pending changes</b>${e(pendingCount(app))}</div></div>`;

  const rows: string[] = ['<div class="h"></div><div class="h">Live</div><div class="h">Proposed</div>'];
  for (const { field, label, rows: n } of FIELDS) {
    const limit = PLAY_SPEC.limits[field].value;
    const text = repoListing?.[field] ?? '';
    const len = countChars(text);
    const cls = ['field', changed.has(field) ? 'changed' : '', len > limit ? 'over' : ''].filter(Boolean).join(' ');
    const liveText = liveListing ? `<div dir="auto">${e(liveListing[field])}</div>` : '<span class="note">Not live yet</span>';
    rows.push(`<div class="l">${label}</div><div>${liveText}</div>
<div><textarea name="${field}" dir="auto" class="${cls}" rows="${n}" data-limit="${limit}">
${e(text)}</textarea><div><span class="count${len > limit ? ' over' : ''}" data-count-for="${field}">${len}/${limit}</span>${changed.has(field) ? ' <span class="note">changed</span>' : ''}</div></div>`);
  }
  for (const { type, label } of IMAGE_ROWS) {
    const [l, r] = imageCells(app, lang, type, setUp);
    rows.push(`<div class="l">${label}</div><div>${l}</div><div>${r}</div>`);
  }
  const release = `<div>${e(trackText(app.tracks.production))}</div>`;
  const proposedRelease = app.pendingRelease ? `<div>${e(app.pendingRelease.version)} (build ${e(app.pendingRelease.buildNumber)})</div>` : '<span class="note">No pending release</span>';
  rows.push(`<div class="l">Release</div>${release}<div>${proposedRelease}</div>`);
  const issues = app.issues.filter((i) => i.lang === undefined || i.lang === lang);
  const checks = issues.length
    ? `<ul>${issues.map((i) => `<li class="${i.level === 'error' ? 'err' : 'warn'}">${e(i.level)}: ${e(i.message)}</li>`).join('')}</ul>`
    : '<span class="note">No problems found</span>';
  rows.push(`<div class="l">Checks</div><div></div><div>${checks}</div>`);

  const save = `<p><button type="button" class="primary" data-action="save" data-app="${e(app.id)}" data-lang="${e(lang)}">Save changes</button></p>`;
  return layout(title, o, `${header}\n${tiles}\n<div class="grid">${rows.join('\n')}</div>\n${save}`);
}
