import { createAnthropic } from '@ai-sdk/anthropic';
import { generateObject, type LanguageModel } from 'ai';
import type { z } from 'zod';
import type { HubConfig } from '../config/schema.js';

export interface TextModel {
  generateJson<T>(o: { system: string; prompt: string; schema: z.ZodType<T> }): Promise<T>;
}

export function createModel(cfg: HubConfig['ai'], task: 'draft' | 'classify', apiKey: string): TextModel {
  const anthropic = createAnthropic({ apiKey });
  return fromLanguageModel(anthropic(cfg.models[task]));
}

export function fromLanguageModel(model: LanguageModel): TextModel {
  return {
    async generateJson<T>({ system, prompt, schema }: { system: string; prompt: string; schema: z.ZodType<T> }) {
      const { object } = await generateObject({ model, system, prompt, schema });
      return object as T;
    },
  };
}
