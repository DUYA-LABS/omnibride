import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Config } from './config.js';
import type { Db } from './db/index.js';
import type { SessionUser } from './auth/sessions.js';
import type { StoreDeps } from './memory/store.js';
import { HttpError } from './http.js';
import { allowedHosts, sameOrigin } from './auth/middleware.js';
import { authRoutes } from './auth/routes.js';
import { memoryRoutes } from './routes/memories.js';
import { adminRoutes } from './routes/admin.js';
import { mcpRoutes } from './mcp/http.js';

export type AppDeps = { db: Db; config: Config; store: StoreDeps; setupCode?: string | null };
export type AppEnv = { Variables: { deps: AppDeps; user: SessionUser } };

export function createApp(deps: AppDeps, extra?: (app: Hono<AppEnv>) => void): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', async (c, next) => {
    c.set('deps', deps);
    await next();
    c.header('x-content-type-options', 'nosniff');
    c.header('referrer-policy', 'same-origin');
    c.header('x-frame-options', 'SAMEORIGIN');
  });
  app.use('*', allowedHosts(deps.config.allowedHosts));
  const tooBig = () => new Response(JSON.stringify({ error: 'That request is too large.' }), { status: 413, headers: { 'content-type': 'application/json' } });
  // An import file may hold thousands of memories; everything else is small.
  app.use('/api/import', bodyLimit({ maxSize: 25 * 1024 * 1024, onError: tooBig }));
  app.use('/api/*', async (c, next) => (c.req.path === '/api/import' ? next() : bodyLimit({ maxSize: 1024 * 1024, onError: tooBig })(c, next)));
  app.use('/mcp', bodyLimit({ maxSize: 1024 * 1024, onError: tooBig }));
  app.use('/api/*', sameOrigin);
  app.use('/api/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('cache-control')) c.header('cache-control', 'no-store');
  });

  app.get('/api/health', (c) => c.json({ ok: true }));
  app.route('/api', authRoutes);
  app.route('/api', memoryRoutes);
  app.route('/api', adminRoutes);
  app.route('/', mcpRoutes(deps.store));
  extra?.(app);

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, ...err.extra }, err.status);
    console.error('Unhandled error', c.req.method, c.req.path, err);
    return c.json({ error: 'Something went wrong on the server' }, 500);
  });
  app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: 'Not found' }, 404) : c.text('Not found', 404)));
  return app;
}
