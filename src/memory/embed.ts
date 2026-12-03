import type { EmbedConfig } from '../config.js';

export class EmbedError extends Error {}

export type Embedder = {
  model: string;
  /** "query" for a search, "passage" for a stored memory (some models embed them differently). */
  embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]>;
};

/** Any OpenAI-compatible /embeddings endpoint. The key is never put in error messages. */
export function createEmbedder(cfg: EmbedConfig, fetchImpl: typeof fetch = fetch, timeoutMs = 20_000): Embedder {
  return {
    model: cfg.model,
    async embed(texts, kind) {
      if (!texts.length) return [];
      let res: Response;
      try {
        res = await fetchImpl(`${cfg.baseUrl}/embeddings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
          // input_type is ignored by providers that do not use it (OpenAI, Ollama) and needed by NVIDIA's.
          body: JSON.stringify({ model: cfg.model, input: texts, input_type: kind, encoding_format: 'float' }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        throw new EmbedError(`Embedding service unreachable (${(e as Error).name})`);
      }
      if (!res.ok) {
        const body = (await res.text().catch(() => '')).slice(0, 200);
        throw new EmbedError(`Embedding service answered ${res.status}: ${cfg.apiKey ? body.split(cfg.apiKey).join('[key]') : body}`);
      }
      const json = (await res.json().catch(() => null)) as { data?: { embedding?: number[]; index?: number }[] } | null;
      const rows = json?.data;
      if (!Array.isArray(rows) || rows.length !== texts.length || rows.some((r) => !Array.isArray(r.embedding) || !r.embedding.length)) {
        throw new EmbedError('Embedding service sent a reply Omnibride could not read');
      }
      const sorted = rows.every((r) => typeof r.index === 'number') ? [...rows].sort((a, b) => a.index! - b.index!) : rows;
      return sorted.map((r) => normalise(Float32Array.from(r.embedding!)));
    },
  };
}

/** Scales to length 1, so cosine similarity is a plain dot product. */
export function normalise(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}

export function dot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

export const toBlob = (v: Float32Array) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
export const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
