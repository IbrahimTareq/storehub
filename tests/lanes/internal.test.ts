import { cp, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { NEUTRAL_NOTE } from '../../src/ai/draft-notes.js';
import { readLedger } from '../../src/config/load.js';
import type { HubConfig } from '../../src/config/schema.js';
import { handleBuild } from '../../src/lanes/internal.js';
import type { LaneDeps } from '../../src/lanes/deps.js';
import { createPlayClient } from '../../src/play/client.js';
import type { BuildEvent, PlayLiveState } from '../../src/types.js';
import { createFakeGitHubClient } from '../helpers/fake-github.js';
import { FakeModel } from '../helpers/fake-model.js';
import { createFakePlay } from '../helpers/fake-play.js';

const hub: HubConfig = { hubRepo: 'bisicos/store-hub', ai: { provider: 'anthropic', models: { draft: 'd', classify: 'c' } } };
const ev: BuildEvent = { app: 'muazzin', platform: 'android', version: '1.2.0', buildNumber: '42', commitSha: 'c2' };
const NOW = '2026-11-24T00:00:00Z';

const playState = (withBuild: boolean): PlayLiveState => ({
  details: { defaultLanguage: 'en-US' },
  listings: {},
  tracks: {
    internal: [
      { versionCodes: ['41'], status: 'completed', releaseNotes: { 'en-US': 'old' } },
      ...(withBuild ? [{ versionCodes: ['42'], status: 'completed' as const, releaseNotes: {} }] : []),
    ],
  },
});

async function setup(o: { failPut?: { on: boolean }; commits: { sha: string; message: string }[]; responses?: unknown[]; withBuild?: boolean }) {
  const hubDir = await mkdtemp(join(tmpdir(), 'storehub-'));
  await cp(join(import.meta.dirname, '../fixtures/hub'), hubDir, { recursive: true });
  const github = createFakeGitHubClient({ commits: { 'bisicos/muazzin': o.commits } });
  const model = new FakeModel(o.responses ?? [{ notes: { 'en-US': 'Fixed a crash.' } }]);
  const fake = createFakePlay(playState(o.withBuild ?? true), {
    failOn: (r) => (o.failPut?.on && r.method === 'PUT' && r.path.includes('/tracks/') ? { status: 500 } : undefined),
  });
  const play = createPlayClient({ serviceAccountJson: '{}', packageName: 'com.muazzin.app', fetch: fake.fetch, getAccessToken: async () => 't' });
  const sleeps: number[] = [];
  const deps: LaneDeps = { hubDir, hub, github, model, play, now: () => NOW, sleep: async (ms) => void sleeps.push(ms) };
  return { deps, github, model, fake, sleeps, hubDir };
}
const commits = [{ sha: 'c1', message: 'fix: crash on launch' }, { sha: 'c2', message: 'fix: widget glitch' }];
const issues = (g: { calls: { method: string; args: unknown[] }[] }) => g.calls.filter((c) => c.method === 'openIssue');

describe('handleBuild', () => {
  let s: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => { s = await setup({ commits }); });

  it('records the build, attaches tester notes and marks internal', async () => {
    const r = await handleBuild(s.deps, ev);
    expect(r).toEqual({ status: 'recorded', usedFallback: false });
    const b = (await readLedger(s.hubDir, 'muazzin')).builds[0]!;
    expect(b.tracks).toEqual([{ track: 'internal', at: NOW }]);
    expect(b.testerNotes).toEqual({ 'en-US': 'Fixed a crash.' });
    const internal = s.fake.committed().tracks.internal!;
    expect(internal.find((x) => x.versionCodes.includes('42'))!.releaseNotes).toEqual({ 'en-US': 'Fixed a crash.' });
    expect(internal.find((x) => x.versionCodes.includes('41'))).toEqual({ versionCodes: ['41'], status: 'completed', releaseNotes: { 'en-US': 'old' } });
    expect(s.github.calls.find((c) => c.method === 'compareCommits')!.args).toEqual(['bisicos/muazzin', null, 'c2']);
    expect(s.sleeps).toEqual([]);
  });

  it('uses the previous build commit as the range base', async () => {
    await handleBuild(s.deps, { ...ev, buildNumber: '41', commitSha: 'c1' });
    await handleBuild(s.deps, ev);
    const calls = s.github.calls.filter((c) => c.method === 'compareCommits');
    expect(calls[1]!.args).toEqual(['bisicos/muazzin', 'c1', 'c2']);
  });

  it('a repeat dispatch is a duplicate with no model call and no edit', async () => {
    await handleBuild(s.deps, ev);
    const edits = s.fake.editsOpened;
    const modelCalls = s.model.calls.length;
    expect(await handleBuild(s.deps, ev)).toEqual({ status: 'duplicate', usedFallback: false });
    expect(s.model.calls.length).toBe(modelCalls);
    expect(s.fake.editsOpened).toBe(edits);
  });

  it('only chore commits give the neutral note and no model call', async () => {
    const t = await setup({ commits: [{ sha: 'c2', message: 'chore: bump deps' }] });
    const r = await handleBuild(t.deps, ev);
    expect(r.usedFallback).toBe(true);
    expect(t.model.calls).toHaveLength(0);
    expect(t.fake.committed().tracks.internal!.find((x) => x.versionCodes.includes('42'))!.releaseNotes).toEqual({ 'en-US': NEUTRAL_NOTE });
  });

  it('falls back to the neutral note and opens an issue when the notes keep failing checks', async () => {
    const t = await setup({ commits, responses: [{ notes: { 'en-US': 'x'.repeat(501) } }] });
    const r = await handleBuild(t.deps, ev);
    expect(r.usedFallback).toBe(true);
    expect(t.fake.committed().tracks.internal!.find((x) => x.versionCodes.includes('42'))!.releaseNotes).toEqual({ 'en-US': NEUTRAL_NOTE });
    const [i] = issues(t.github);
    expect(i!.args[0]).toBe('bisicos/store-hub');
    expect(i!.args[1]).toBe('storehub: tester notes for muazzin 1.2.0 (42) failed checks');
    expect(i!.args[2]).toMatch(/^- \[error\] \S+ \(releaseNotes, en-US\): /m);
    expect((await readLedger(t.hubDir, 'muazzin')).builds[0]!.testerNotes).toEqual({ 'en-US': NEUTRAL_NOTE });
  });

  it('retries the lookup 5 times, opens an issue and keeps the ledger when the build is missing', async () => {
    const t = await setup({ commits, withBuild: false });
    const r = await handleBuild(t.deps, ev);
    expect(r.status).toBe('recorded');
    expect(r.issueUrl).toBe('https://github.com/bisicos/store-hub/issues/1');
    expect(r.notOnInternal).toBe(true);
    expect(t.fake.editsOpened).toBe(5);
    expect(t.fake.editsCommitted).toBe(0);
    expect(t.fake.editsDeleted).toBe(5);
    expect(t.sleeps).toEqual([30000, 30000, 30000, 30000]);
    expect(issues(t.github)[0]!.args[1]).toBe('storehub: build 42 of muazzin 1.2.0 not found on the internal track');
    const b = (await readLedger(t.hubDir, 'muazzin')).builds[0]!;
    expect(b.buildNumber).toBe('42');
    expect(b.tracks).toEqual([]);
  });

  it('resumes a recorded build that never reached internal, keeping receivedAt', async () => {
    const flag = { on: true };
    const t = await setup({ commits, failPut: flag });
    await expect(handleBuild(t.deps, ev)).rejects.toThrow();
    let b = (await readLedger(t.hubDir, 'muazzin')).builds[0]!;
    expect(b.tracks).toEqual([]);
    flag.on = false;
    t.deps.now = () => '2027-01-01T00:00:00Z';
    expect(await handleBuild(t.deps, ev)).toEqual({ status: 'recorded', usedFallback: false });
    const l = await readLedger(t.hubDir, 'muazzin');
    expect(l.builds).toHaveLength(1);
    b = l.builds[0]!;
    expect(b.receivedAt).toBe(NOW);
    expect(b.tracks).toEqual([{ track: 'internal', at: '2027-01-01T00:00:00Z' }]);
    expect(b.testerNotes).toEqual({ 'en-US': 'Fixed a crash.' });
    expect(t.fake.committed().tracks.internal!.find((x) => x.versionCodes.includes('42'))!.releaseNotes).toEqual({ 'en-US': 'Fixed a crash.' });
    const calls = t.model.calls.length;
    const edits = t.fake.editsOpened;
    expect((await handleBuild(t.deps, ev)).status).toBe('duplicate');
    expect(t.model.calls.length).toBe(calls);
    expect(t.fake.editsOpened).toBe(edits);
  });

  it('a repeated iOS build is a duplicate with no calls and no throw', async () => {
    const ios = { ...ev, platform: 'ios' as const };
    expect(await handleBuild(s.deps, ios)).toEqual({ status: 'recorded', usedFallback: false });
    expect(await handleBuild(s.deps, ios)).toEqual({ status: 'duplicate', usedFallback: false });
    expect(s.model.calls).toHaveLength(0);
    expect(s.fake.editsOpened).toBe(0);
    expect(s.github.calls).toHaveLength(0);
  });

  it('android and iOS builds sharing a buildNumber do not affect each other', async () => {
    await handleBuild(s.deps, { ...ev, platform: 'ios' });
    expect((await handleBuild(s.deps, ev)).status).toBe('recorded');
    expect(s.fake.editsCommitted).toBe(1);
    expect((await handleBuild(s.deps, ev)).status).toBe('duplicate');
    const builds = (await readLedger(s.hubDir, 'muazzin')).builds;
    expect(builds.find((b) => b.platform === 'ios')!.tracks).toEqual([]);
    expect(builds.find((b) => b.platform === 'android')!.tracks).toHaveLength(1);
  });
});
