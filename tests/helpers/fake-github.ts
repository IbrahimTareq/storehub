import type { Commit } from '../../src/git/commits.js';
import type { GitHubClient } from '../../src/github/client.js';

export interface FakeGitHubSeed {
  commits?: Record<string, Commit[]>;
  files?: Record<string, string>;
}

export type FakeGitHubClient = GitHubClient & { calls: { method: string; args: unknown[] }[] };

export function createFakeGitHubClient(seed: FakeGitHubSeed = {}): FakeGitHubClient {
  const calls: { method: string; args: unknown[] }[] = [];
  let prNumber = 0;
  let issueNumber = 0;
  const rec = (method: string, ...args: unknown[]) => calls.push({ method, args });
  return {
    calls,
    async compareCommits(repo, base, head) {
      rec('compareCommits', repo, base, head);
      const all = seed.commits?.[repo] ?? [];
      const headIdx = all.findIndex((c) => c.sha === head);
      const upToHead = headIdx === -1 ? all : all.slice(0, headIdx + 1);
      if (base === null) return upToHead.slice(-50);
      const baseIdx = upToHead.findIndex((c) => c.sha === base);
      return upToHead.slice(baseIdx + 1);
    },
    async openPullRequest(o) {
      rec('openPullRequest', o);
      prNumber += 1;
      return { number: prNumber, url: `https://github.com/${o.repo}/pull/${prNumber}` };
    },
    async commentOnPullRequest(repo, n, body) {
      rec('commentOnPullRequest', repo, n, body);
    },
    async openIssue(repo, title, body) {
      rec('openIssue', repo, title, body);
      issueNumber += 1;
      return { url: `https://github.com/${repo}/issues/${issueNumber}` };
    },
    async createBranchWithFiles(o) {
      rec('createBranchWithFiles', o);
    },
    async getFile(repo, path, ref) {
      rec('getFile', repo, path, ref);
      const content = seed.files?.[`${repo}:${path}`];
      if (content === undefined) throw new Error(`not found: ${repo}:${path}`);
      return { content, sha: `sha-${repo}:${path}` };
    },
  };
}
