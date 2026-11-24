import type { TextModel } from '../ai/provider.js';
import type { HubConfig } from '../config/schema.js';
import type { GitHubClient } from '../github/client.js';
import type { PlayClient } from '../play/client.js';

export interface LaneDeps {
  hubDir: string;
  hub: HubConfig;
  github: GitHubClient;
  model: TextModel;
  play: PlayClient;
  now: () => string;
  /** Defaults to a real timer; tests inject an instant one. */
  sleep?: (ms: number) => Promise<void>;
}
