import { randomBytes } from 'node:crypto';
import { serve as listen } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from './config.js';
import { openDb } from './db/index.js';
import { createApp } from './app.js';
import { startRunner } from './jobs/runner.js';
import { pruneSessions } from './auth/sessions.js';
import { storeDeps } from './memory/deps.js';
import { embedJob, purge, queueMissingEmbeddings } from './memory/store.js';

export async function serve(config: Config): Promise<void> {
  const db = openDb(join(config.dataDir, 'omnibride.db'));
  const store = storeDeps(db, config);

  // Only the server runs background jobs: embedding memories saved while the embedding service was down,
  // and re-embedding everything after the model changes.
  purge(db); // also on start, so the bin empties even when the server never runs for 6 hours
  const runner = startRunner(db, { embed: async (p) => embedJob(store, Number(p.memoryId)) }, { concurrency: 1 });
  if (config.embed) {
    db.prepare("DELETE FROM jobs WHERE type = 'embed' AND status IN ('queued', 'dead')").run();
    const n = queueMissingEmbeddings(db, config.embed.model);
    if (n) console.log(`Embedding ${n} memories in the background for meaning-based search.`);
  }

  const daily = setInterval(() => {
    try {
      pruneSessions(db);
      purge(db);
    } catch (e) {
      console.error('Cleanup failed', e);
    }
  }, 6 * 3600_000);
  daily.unref();

  const webDir = fileURLToPath(new URL('../web/dist/', import.meta.url));
  const indexHtml = existsSync(join(webDir, 'index.html')) ? readFileSync(join(webDir, 'index.html'), 'utf8') : null;
  const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";

  // First run: a one-time code for creating the owner from another computer (printed below, never stored).
  const setupCode = (db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n === 0 ? Array.from(randomBytes(12), (b) => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 30]).join('') : null;
  const app = createApp({ db, config, store, setupCode }, (app) => {
    if (!indexHtml) {
      app.get('/', (c) => c.text('Omnibride is running. Build the web page with "npm run build".'));
      return;
    }
    app.use('/assets/*', serveStatic({ root: relative(process.cwd(), webDir) }));
    app.use('/favicon.svg', serveStatic({ root: relative(process.cwd(), webDir) }));
    app.get('*', (c, next) => {
      if (c.req.path.startsWith('/api/') || c.req.path === '/mcp') return next();
      c.header('content-security-policy', CSP);
      return c.html(indexHtml);
    });
  });

  const server = listen({ fetch: app.fetch, port: config.port, hostname: process.env.HOST ?? '127.0.0.1' }, (info) => {
    console.log(`Omnibride listening on http://localhost:${info.port} (MCP at /mcp). Memories: ${config.dataDir}`);
    if (setupCode) console.log(`First run: open the page to create the owner account. From another computer you will need this setup code: ${setupCode}`);
    console.log(config.embed ? `Search: keywords + meaning (${config.embed.model}).` : 'Search: keywords. Set EMBED_BASE_URL and EMBED_MODEL for meaning-based search too.');
  });

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    await runner.stop();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
