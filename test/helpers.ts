import { openDb, type Db } from '../src/db/index.js';
import { loadConfig, type Config } from '../src/config.js';
import { createApp, type AppDeps } from '../src/app.js';
import type { Embedder } from '../src/memory/embed.js';
import type { Caller, StoreDeps } from '../src/memory/store.js';

export function testConfig(over: Partial<Config> = {}): Config {
  return { ...loadConfig({ DATA_DIR: 'unused' }), ...over };
}

export const me: Caller = { name: 'test-tool', canWrite: true };

export function testStore(over: Partial<StoreDeps> = {}): StoreDeps {
  return { db: over.db ?? openDb(':memory:'), embedder: null, contextBudget: 6000, ...over };
}

/**
 * A fake embedder: each text becomes a vector of word buckets, so texts sharing words are "close".
 * `synonyms` maps words onto the same bucket to imitate meaning-based matches.
 */
export function fakeEmbedder(synonyms: Record<string, string> = {}, opts: { fail?: () => boolean } = {}): Embedder & { calls: number } {
  const e = {
    model: 'fake-embed',
    calls: 0,
    async embed(texts: string[]) {
      e.calls++;
      if (opts.fail?.()) throw new Error('embedding service down');
      return texts.map((t) => {
        const v = new Float32Array(64);
        for (const w of t.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
          const key = synonyms[w] ?? w;
          let h = 0;
          for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
          v[h % 64]! += 1;
        }
        let n = 0;
        for (const x of v) n += x * x;
        return v.map((x) => x / (Math.sqrt(n) || 1));
      });
    },
  };
  return e;
}

export function testApp(over: Partial<AppDeps> = {}) {
  const db: Db = over.db ?? openDb(':memory:');
  const config = testConfig();
  const deps: AppDeps = { db, config, store: { db, embedder: null, contextBudget: config.contextBudget }, ...over } as AppDeps;
  const app = createApp(deps);
  let cookie = '';
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const init: RequestInit = { method, headers: { ...headers } };
    if (cookie) (init.headers as Record<string, string>).cookie = cookie;
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)['content-type'] = 'application/json';
    }
    const res = await app.request(path, init);
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    return res;
  };
  return { app, db, deps, call, setCookie: (c: string) => (cookie = c), getCookie: () => cookie };
}

export async function withOwner(t: ReturnType<typeof testApp>) {
  const res = await t.call('POST', '/api/setup', { email: 'owner@example.com', name: 'Owner', password: 'correct horse battery' });
  if (res.status !== 201) throw new Error(`setup failed ${res.status}`);
  return t;
}
