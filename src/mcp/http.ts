import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Db } from '../db/index.js';
import { hashToken } from '../auth/sessions.js';
import type { Caller, StoreDeps } from '../memory/store.js';
import { createMcpServer } from './server.js';

export const TOKEN_PREFIX = 'omb_';
export const newClientToken = () => `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;

/** The connected tool a bearer token belongs to, or null (unknown or revoked). */
export function clientForToken(db: Db, token: string): Caller | null {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const row = db.prepare('SELECT id, name, can_write FROM clients WHERE token_hash = ? AND revoked_at IS NULL').get(hashToken(token)) as { id: number; name: string; can_write: number } | undefined;
  if (!row) return null;
  db.prepare("UPDATE clients SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(row.id);
  return { name: row.name, canWrite: Boolean(row.can_write) };
}

const jsonRpcError = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message }, id: null }), { status, headers: { 'content-type': 'application/json', ...headers } });

/**
 * MCP over Streamable HTTP at /mcp, stateless: each request gets a fresh server bound to the calling tool.
 * Every request needs that tool's token. Requests from web pages (an Origin header other than our own) are
 * refused, so a website open in your browser cannot reach your memories through localhost.
 */
export function mcpRoutes(deps: StoreDeps) {
  const app = new Hono();
  app.all('/mcp', async (c) => {
    const origin = c.req.header('origin');
    if (origin) {
      let originHost = '';
      try {
        originHost = new URL(origin).host;
      } catch {
        // A malformed Origin is treated as foreign.
      }
      if (originHost !== (c.req.header('host') ?? new URL(c.req.url).host)) return jsonRpcError(403, 'Requests from web pages are not allowed');
    }
    const auth = c.req.header('authorization') ?? '';
    const token = auth.match(/^Bearer\s+(\S+)$/i)?.[1];
    const caller = token ? clientForToken(deps.db, token) : null;
    if (!caller) return jsonRpcError(401, 'Missing or invalid Omnibride token. Create one under "Connect a tool" in Omnibride.', { 'www-authenticate': 'Bearer realm="omnibride"' });

    const server = createMcpServer(deps, caller);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      void transport.close();
      void server.close();
    }
  });
  return app;
}
