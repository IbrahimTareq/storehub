import type { z } from 'zod';
import type { TextModel } from '../../src/ai/provider.js';

export interface RecordedCall { system: string; prompt: string }

/** Records every call and returns queued responses in order (the last one repeats). */
export class FakeModel implements TextModel {
  readonly calls: RecordedCall[] = [];
  constructor(private readonly responses: unknown[]) {}

  async generateJson<T>(o: { system: string; prompt: string; schema: z.ZodType<T> }): Promise<T> {
    this.calls.push({ system: o.system, prompt: o.prompt });
    const next = this.responses[Math.min(this.calls.length - 1, this.responses.length - 1)];
    return o.schema.parse(next);
  }
}
