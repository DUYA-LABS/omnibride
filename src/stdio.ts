import { join } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { Config } from './config.js';
import { openDb } from './db/index.js';
import { storeDeps } from './memory/deps.js';
import { purge } from './memory/store.js';
import { createMcpServer } from './mcp/server.js';

/**
 * MCP over stdio for tools that start a local command (Claude Code, Cursor, Codex, Claude Desktop, ...).
 * It runs as you, on your machine, so it needs no token; --client names it in the activity list.
 * It shares the database with "omnibride serve" (SQLite in WAL mode handles several processes).
 */
export async function runStdio(config: Config, client: string): Promise<void> {
  const name = client.trim().slice(0, 60) || 'stdio';
  const db = openDb(join(config.dataDir, 'omnibride.db'));
  // Many people only ever run Omnibride through their tools, so the bin's 30-day erase happens here too.
  try {
    purge(db);
  } catch (e) {
    console.error('Cleanup skipped:', (e as Error).message);
  }
  const server = createMcpServer(storeDeps(db, config), { name, canWrite: true });
  const transport = new StdioServerTransport();
  // Runs once: closing the server closes the transport, which would otherwise call this again (and again).
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    db.close();
    process.exit(0);
  };
  await server.connect(transport);
  server.server.onclose = close;
  process.stdin.on('end', close);
}
