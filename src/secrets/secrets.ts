import { readFile } from 'node:fs/promises';

export type SecretName = 'play-key' | 'ai-key' | 'github-token';

/** OS keychain entries under service `storehub`, one account per secret name. */
export interface Keychain {
  get(account: SecretName): Promise<string | null>;
  set(account: SecretName, value: string): Promise<void>;
}

const SERVICE = 'storehub';

export const osKeychain: Keychain = {
  async get(account) {
    try {
      const { AsyncEntry } = await import('@napi-rs/keyring');
      return (await new AsyncEntry(SERVICE, account).getPassword()) ?? null;
    } catch {
      // No keychain on this machine (for example a CI runner): treat as not stored.
      return null;
    }
  },
  async set(account, value) {
    const { AsyncEntry } = await import('@napi-rs/keyring');
    await new AsyncEntry(SERVICE, account).setPassword(value);
  },
};

const HINT: Record<SecretName, string> = {
  'play-key': 'Set STOREHUB_PLAY_KEY (the service account JSON) or STOREHUB_PLAY_KEY_FILE (its path), or run storehub connect play.',
  'ai-key': 'Set ANTHROPIC_API_KEY.',
  'github-token': 'Set GITHUB_TOKEN.',
};

async function fromEnv(name: SecretName, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  if (name === 'ai-key') return env.ANTHROPIC_API_KEY || undefined;
  if (name === 'github-token') return env.GITHUB_TOKEN || undefined;
  if (env.STOREHUB_PLAY_KEY) return env.STOREHUB_PLAY_KEY;
  if (env.STOREHUB_PLAY_KEY_FILE) return readFile(env.STOREHUB_PLAY_KEY_FILE, 'utf8');
  return undefined;
}

/** The environment first, then the OS keychain. Never includes the value in an error. */
export async function resolveSecret(
  name: SecretName,
  o: { env?: NodeJS.ProcessEnv; keychain?: Keychain } = {},
): Promise<string> {
  const value = (await fromEnv(name, o.env ?? process.env)) ?? (await (o.keychain ?? osKeychain).get(name));
  if (!value) throw new Error(`Missing ${name}. ${HINT[name]}`);
  return value;
}
