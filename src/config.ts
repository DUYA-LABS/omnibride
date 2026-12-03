import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';

/** Where memories live unless DATA_DIR says otherwise: the same place for the server and every stdio process. */
export const DEFAULT_DATA_DIR = join(homedir(), '.omnibride');

/** Any OpenAI-compatible /embeddings endpoint: hosted (OpenAI, NVIDIA, ...) or local (Ollama). */
export type EmbedConfig = { baseUrl: string; apiKey: string; model: string };

export type Config = {
  port: number;
  dataDir: string;
  publicUrl: string | null;
  embed: EmbedConfig | null;
  /** Most characters get_context returns, however many memories there are. */
  contextBudget: number;
};

const opt = z.string().trim().min(1).optional();

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3930),
  DATA_DIR: z.string().default(DEFAULT_DATA_DIR),
  PUBLIC_URL: opt,
  EMBED_BASE_URL: opt,
  EMBED_API_KEY: opt,
  EMBED_MODEL: opt,
  CONTEXT_BUDGET: z.coerce.number().int().min(1000).max(50_000).default(6000),
});

export function loadConfig(env: Record<string, string | undefined>): Config {
  // Empty values in .env ("KEY=") mean "not set".
  const clean = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const parsed = schema.safeParse(clean);
  if (!parsed.success) throw new Error(`Invalid configuration:\n${parsed.error.issues.map((i) => `- ${i.path.join('.')}: ${i.message}`).join('\n')}`);
  const e = parsed.data;
  if (Boolean(e.EMBED_BASE_URL) !== Boolean(e.EMBED_MODEL)) throw new Error('Invalid configuration:\n- Set both EMBED_BASE_URL and EMBED_MODEL to turn on meaning-based search, or neither.');
  return {
    port: e.PORT,
    dataDir: e.DATA_DIR,
    publicUrl: e.PUBLIC_URL?.replace(/\/+$/, '') ?? null,
    embed: e.EMBED_BASE_URL && e.EMBED_MODEL ? { baseUrl: e.EMBED_BASE_URL.replace(/\/+$/, ''), apiKey: e.EMBED_API_KEY ?? '', model: e.EMBED_MODEL } : null,
    contextBudget: e.CONTEXT_BUDGET,
  };
}
