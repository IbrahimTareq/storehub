import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveSecret, type Keychain } from '../../src/secrets/secrets.js';

const emptyKeychain: Keychain = { get: async () => null, set: async () => {} };

describe('resolveSecret', () => {
  it('names ANTHROPIC_API_KEY when the AI key is nowhere', async () => {
    await expect(resolveSecret('ai-key', { env: {}, keychain: emptyKeychain })).rejects.toThrow('ANTHROPIC_API_KEY');
  });

  it('names both Play variables and GITHUB_TOKEN when missing', async () => {
    await expect(resolveSecret('play-key', { env: {}, keychain: emptyKeychain })).rejects.toThrow(/STOREHUB_PLAY_KEY.*STOREHUB_PLAY_KEY_FILE/);
    await expect(resolveSecret('github-token', { env: {}, keychain: emptyKeychain })).rejects.toThrow('GITHUB_TOKEN');
  });

  it('prefers the environment over the keychain', async () => {
    const keychain: Keychain = { get: async () => 'from-keychain', set: async () => {} };
    expect(await resolveSecret('ai-key', { env: { ANTHROPIC_API_KEY: 'from-env' }, keychain })).toBe('from-env');
    expect(await resolveSecret('github-token', { env: { GITHUB_TOKEN: 'gh' }, keychain })).toBe('gh');
    expect(await resolveSecret('play-key', { env: { STOREHUB_PLAY_KEY: '{"a":1}' }, keychain })).toBe('{"a":1}');
  });

  it('reads the Play key from STOREHUB_PLAY_KEY_FILE', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'storehub-key-'));
    await writeFile(join(dir, 'key.json'), '{"client_email":"x"}');
    expect(await resolveSecret('play-key', { env: { STOREHUB_PLAY_KEY_FILE: join(dir, 'key.json') }, keychain: emptyKeychain })).toBe('{"client_email":"x"}');
  });

  it('falls back to the keychain under service storehub', async () => {
    const asked: string[] = [];
    const keychain: Keychain = { get: async (account) => (asked.push(account), 'stored'), set: async () => {} };
    expect(await resolveSecret('ai-key', { env: {}, keychain })).toBe('stored');
    expect(asked).toEqual(['ai-key']);
  });
});
