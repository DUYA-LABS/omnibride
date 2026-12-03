import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../app.js';
import { HttpError } from '../http.js';
import { getSessionUser, SESSION_COOKIE } from './sessions.js';

export function requireUser(role?: 'owner') {
  return createMiddleware<AppEnv>(async (c, next) => {
    const user = getSessionUser(c.var.deps.db, getCookie(c, SESSION_COOKIE));
    if (!user) throw new HttpError(401, 'Please sign in');
    if (role === 'owner' && user.role !== 'owner') throw new HttpError(403, 'Only the owner can do this');
    c.set('user', user);
    await next();
  });
}

/**
 * Browsers send Origin on cross-site writes. Writes whose Origin is not this server are refused,
 * which together with SameSite=Lax cookies blocks cross-site request forgery.
 */
export const sameOrigin = createMiddleware<AppEnv>(async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    if (origin) {
      const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? new URL(c.req.url).host;
      let originHost = '';
      try {
        originHost = new URL(origin).host;
      } catch {
        // A malformed Origin is treated as foreign.
      }
      if (originHost !== host) throw new HttpError(403, 'Cross-site request refused');
    } else if (c.req.header('sec-fetch-site') === 'cross-site') {
      throw new HttpError(403, 'Cross-site request refused');
    }
  }
  await next();
});
