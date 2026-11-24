import { describe, expect, it } from 'vitest';
import { createOctokitClient } from '../../src/github/client.js';
import { createFakeGitHubClient } from '../helpers/fake-github.js';

type Handler = (url: URL, init: RequestInit) => unknown;

function mockFetch(handler: Handler) {
  const requests: { method: string; path: string; body?: unknown }[] = [];
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method: init.method ?? 'GET', path: decodeURIComponent(url.pathname + url.search), body });
    const out = handler(url, init);
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetch: fetch as typeof globalThis.fetch, requests };
}

describe('createOctokitClient', () => {
  it('compares commits via GET /repos/o/r/compare/a...b', async () => {
    const m = mockFetch(() => ({
      total_commits: 2,
      commits: [
        { sha: 's1', commit: { message: 'feat: one' } },
        { sha: 's2', commit: { message: 'fix: two' } },
      ],
    }));
    const gh = createOctokitClient('t', { fetch: m.fetch });
    const out = await gh.compareCommits('o/r', 'a', 'b');
    expect(out).toEqual([
      { sha: 's1', message: 'feat: one' },
      { sha: 's2', message: 'fix: two' },
    ]);
    expect(m.requests[0]?.method).toBe('GET');
    expect(m.requests[0]?.path).toContain('/repos/o/r/compare/a...b');
  });

  it('lists the last 50 commits oldest-first when base is null', async () => {
    const m = mockFetch(() => [
      { sha: 'new', commit: { message: 'fix: new' } },
      { sha: 'old', commit: { message: 'feat: old' } },
    ]);
    const gh = createOctokitClient('t', { fetch: m.fetch });
    const out = await gh.compareCommits('o/r', null, 'head');
    expect(out.map((c) => c.sha)).toEqual(['old', 'new']);
    expect(m.requests[0]?.path).toContain('/repos/o/r/commits');
    expect(m.requests[0]?.path).toContain('per_page=50');
    expect(m.requests[0]?.path).toContain('sha=head');
  });

  it('opens a pull request', async () => {
    const m = mockFetch(() => ({ number: 7, html_url: 'https://github.com/o/r/pull/7' }));
    const gh = createOctokitClient('t', { fetch: m.fetch });
    const out = await gh.openPullRequest({ repo: 'o/r', base: 'main', head: 'br', title: 'T', body: 'B' });
    expect(out).toEqual({ number: 7, url: 'https://github.com/o/r/pull/7' });
    expect(m.requests[0]).toMatchObject({ method: 'POST', path: '/repos/o/r/pulls', body: { base: 'main', head: 'br', title: 'T', body: 'B' } });
  });

  it('comments and opens issues', async () => {
    const m = mockFetch((url) => (url.pathname.endsWith('/issues') ? { html_url: 'https://github.com/o/r/issues/3' } : {}));
    const gh = createOctokitClient('t', { fetch: m.fetch });
    await gh.commentOnPullRequest('o/r', 7, 'hi');
    const issue = await gh.openIssue('o/r', 'T', 'B');
    expect(issue.url).toBe('https://github.com/o/r/issues/3');
    expect(m.requests[0]).toMatchObject({ method: 'POST', path: '/repos/o/r/issues/7/comments', body: { body: 'hi' } });
  });

  it('creates a branch with files through the git data API', async () => {
    const m = mockFetch((url, init) => {
      const p = decodeURIComponent(url.pathname);
      if (init.method === 'GET' && p.endsWith('/git/ref/heads/main')) return { object: { sha: 'basesha' } };
      if (p.endsWith('/git/commits') && init.method === 'GET') return {};
      if (p.endsWith('/git/blobs')) return { sha: 'blobsha' };
      if (p.endsWith('/git/commits')) return { sha: 'commitsha' };
      if (p.endsWith('/git/trees')) return { sha: 'treesha' };
      if (p.endsWith('/git/refs')) return {};
      if (p.includes('/git/commits/basesha')) return { tree: { sha: 'basetree' } };
      return {};
    });
    const gh = createOctokitClient('t', { fetch: m.fetch });
    await gh.createBranchWithFiles({ repo: 'o/r', base: 'main', branch: 'feat/x', message: 'msg', files: { 'a.txt': 'A' } });
    const paths = m.requests.map((r) => `${r.method} ${r.path}`);
    expect(paths).toEqual([
      'GET /repos/o/r/git/ref/heads/main',
      'GET /repos/o/r/git/commits/basesha',
      'POST /repos/o/r/git/blobs',
      'POST /repos/o/r/git/trees',
      'POST /repos/o/r/git/commits',
      'POST /repos/o/r/git/refs',
    ]);
    expect(m.requests[3]?.body).toMatchObject({ base_tree: 'basetree', tree: [{ path: 'a.txt', sha: 'blobsha', mode: '100644', type: 'blob' }] });
    expect(m.requests[4]?.body).toMatchObject({ message: 'msg', tree: 'treesha', parents: ['basesha'] });
    expect(m.requests[5]?.body).toMatchObject({ ref: 'refs/heads/feat/x', sha: 'commitsha' });
  });

  it('gets and decodes a file', async () => {
    const m = mockFetch(() => ({ type: 'file', sha: 'fsha', content: Buffer.from('hello').toString('base64'), encoding: 'base64' }));
    const gh = createOctokitClient('t', { fetch: m.fetch });
    expect(await gh.getFile('o/r', 'x/y.txt', 'main')).toEqual({ content: 'hello', sha: 'fsha' });
    expect(m.requests[0]?.path).toContain('/repos/o/r/contents/x/y.txt');
    expect(m.requests[0]?.path).toContain('ref=main');
  });
});

describe('createFakeGitHubClient', () => {
  it('serves seeded commits after base up to head and records calls', async () => {
    const c = (sha: string) => ({ sha, message: `fix: ${sha}` });
    const fake = createFakeGitHubClient({ commits: { 'o/r': [c('1'), c('2'), c('3'), c('4')] }, files: { 'o/r:f.txt': 'F' } });
    expect((await fake.compareCommits('o/r', '1', '3')).map((x) => x.sha)).toEqual(['2', '3']);
    expect((await fake.compareCommits('o/r', null, '2')).map((x) => x.sha)).toEqual(['1', '2']);
    expect((await fake.openPullRequest({ repo: 'o/r', base: 'a', head: 'b', title: 't', body: 'b' })).url).toBe('https://github.com/o/r/pull/1');
    expect((await fake.openIssue('o/r', 't', 'b')).url).toBe('https://github.com/o/r/issues/1');
    expect((await fake.getFile('o/r', 'f.txt')).content).toBe('F');
    expect(fake.calls.map((x) => x.method)).toEqual(['compareCommits', 'compareCommits', 'openPullRequest', 'openIssue', 'getFile']);
  });
});
