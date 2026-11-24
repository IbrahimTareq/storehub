import { Octokit } from '@octokit/rest';
import type { Commit } from '../git/commits.js';

export interface GitHubClient {
  compareCommits(repo: string, base: string | null, head: string): Promise<Commit[]>;
  openPullRequest(o: { repo: string; base: string; head: string; title: string; body: string }): Promise<{ number: number; url: string }>;
  commentOnPullRequest(repo: string, n: number, body: string): Promise<void>;
  openIssue(repo: string, title: string, body: string): Promise<{ url: string }>;
  createBranchWithFiles(o: { repo: string; base: string; branch: string; message: string; files: Record<string, string> }): Promise<void>;
  getFile(repo: string, path: string, ref?: string): Promise<{ content: string; sha: string }>;
}

function split(repo: string): { owner: string; repo: string } {
  const [owner, name] = repo.split('/');
  if (!owner || !name) throw new Error(`Invalid repo "${repo}", expected owner/name`);
  return { owner, repo: name };
}

export function createOctokitClient(token: string, opts: { fetch?: typeof fetch } = {}): GitHubClient {
  const octokit = new Octokit({ auth: token, ...(opts.fetch ? { request: { fetch: opts.fetch } } : {}) });
  return {
    async compareCommits(repo, base, head) {
      const r = split(repo);
      if (base === null) {
        const res = await octokit.rest.repos.listCommits({ ...r, sha: head, per_page: 50 });
        return res.data.map((c) => ({ sha: c.sha, message: c.commit.message })).reverse();
      }
      const out: Commit[] = [];
      let total = 0;
      for (let page = 1; ; page++) {
        const res = await octokit.rest.repos.compareCommitsWithBasehead({ ...r, basehead: `${base}...${head}`, per_page: 100, page });
        total = res.data.total_commits;
        for (const c of res.data.commits) out.push({ sha: c.sha, message: c.commit.message });
        if (out.length >= total || res.data.commits.length === 0) break;
      }
      return out;
    },
    async openPullRequest(o) {
      const res = await octokit.rest.pulls.create({ ...split(o.repo), base: o.base, head: o.head, title: o.title, body: o.body });
      return { number: res.data.number, url: res.data.html_url };
    },
    async commentOnPullRequest(repo, n, body) {
      await octokit.rest.issues.createComment({ ...split(repo), issue_number: n, body });
    },
    async openIssue(repo, title, body) {
      const res = await octokit.rest.issues.create({ ...split(repo), title, body });
      return { url: res.data.html_url };
    },
    async createBranchWithFiles(o) {
      const r = split(o.repo);
      const ref = await octokit.rest.git.getRef({ ...r, ref: `heads/${o.base}` });
      const baseSha = ref.data.object.sha;
      const baseCommit = await octokit.rest.git.getCommit({ ...r, commit_sha: baseSha });
      const tree = [];
      for (const [path, content] of Object.entries(o.files)) {
        const blob = await octokit.rest.git.createBlob({ ...r, content, encoding: 'utf-8' });
        tree.push({ path, sha: blob.data.sha, mode: '100644' as const, type: 'blob' as const });
      }
      const newTree = await octokit.rest.git.createTree({ ...r, base_tree: baseCommit.data.tree.sha, tree });
      const commit = await octokit.rest.git.createCommit({ ...r, message: o.message, tree: newTree.data.sha, parents: [baseSha] });
      await octokit.rest.git.createRef({ ...r, ref: `refs/heads/${o.branch}`, sha: commit.data.sha });
    },
    async getFile(repo, path, ref) {
      const res = await octokit.rest.repos.getContent({ ...split(repo), path, ...(ref ? { ref } : {}) });
      const d = res.data;
      if (Array.isArray(d) || d.type !== 'file') throw new Error(`${repo}:${path} is not a file`);
      return { content: Buffer.from(d.content, 'base64').toString('utf-8'), sha: d.sha };
    },
  };
}
