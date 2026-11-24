import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { AppConfig, HubConfig, Ledger, ReleaseFile } from '../../src/config/schema.js';

const fx = (p: string) => new URL(`../fixtures/hub/${p}`, import.meta.url);
const app = async () => parse(await readFile(fx('apps/muazzin/app.yml'), 'utf8'));

describe('AppConfig', () => {
  it('parses the fixture and applies defaults', async () => {
    const c = AppConfig.parse(await app());
    expect(c.id).toBe('muazzin');
    expect(c.gate).toBe('pr');
    expect(c.stores.play.promotionPath).toEqual(['internal', 'production']);
    expect(c.stores.play.rollout.steps).toEqual([10, 50, 100]);
    expect(c.stores.play.changesNotSentForReview).toBe(false);
  });
  const withPlay = async (patch: object) => {
    const a = await app();
    return { ...a, stores: { play: { ...a.stores.play, ...patch } } };
  };
  it('rejects non-increasing rollout steps', async () => {
    const bad = await withPlay({ rollout: { steps: [50, 10] } });
    expect(AppConfig.safeParse(bad).success).toBe(false);
    expect(AppConfig.safeParse(await withPlay({ rollout: { steps: [10, 50] } })).success).toBe(false);
  });
  it('rejects a promotionPath that is not internal..production', async () => {
    expect(AppConfig.safeParse(await withPlay({ promotionPath: ['production'] })).success).toBe(false);
    expect(AppConfig.safeParse(await withPlay({ promotionPath: ['internal', 'beta'] })).success).toBe(false);
    expect(AppConfig.safeParse(await withPlay({ promotionPath: ['internal', 'beta', 'production'] })).success).toBe(true);
  });
  it('rejects languages without defaultLanguage', async () => {
    expect(AppConfig.safeParse(await withPlay({ languages: ['ar'] })).success).toBe(false);
  });
  it('rejects gate auto with a clear message', async () => {
    const r = AppConfig.safeParse({ ...(await app()), gate: 'auto' });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('gate: auto is not supported yet');
  });
  it('rejects other gate values with a normal message', async () => {
    const r = AppConfig.safeParse({ ...(await app()), gate: 'bogus' });
    expect(r.success).toBe(false);
    const msg = JSON.stringify(r.error?.issues);
    expect(msg).toContain("gate must be 'pr'");
    expect(msg).not.toContain('not supported yet');
  });
  it('rejects a malformed repo', async () => {
    expect(AppConfig.safeParse({ ...(await app()), repo: 'nope' }).success).toBe(false);
  });
});

describe('HubConfig', () => {
  it('parses the fixture with default models', async () => {
    const c = HubConfig.parse(parse(await readFile(fx('storehub.yml'), 'utf8')));
    expect(c.hubRepo).toBe('bisicos/store-hub');
    expect(c.ai.models).toEqual({ draft: 'claude-sonnet-5-5', classify: 'claude-haiku-5-5' });
  });
  it('defaults ai when absent', () => {
    expect(HubConfig.parse({ hubRepo: 'a/b' }).ai.models.draft).toBe('claude-sonnet-5-5');
  });
});

describe('Ledger and ReleaseFile', () => {
  it('parse valid shapes', () => {
    expect(Ledger.parse({ builds: [] })).toEqual({ builds: [] });
    expect(
      ReleaseFile.parse({
        version: '1.2.0', buildNumber: '5', commitSha: 'abc', status: 'pending',
        rollout: { steps: [10, 100], currentIndex: 0 }, createdAt: '2026-01-01T00:00:00Z',
      }).status,
    ).toBe('pending');
  });
});
