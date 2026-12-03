#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { loadConfig, DEFAULT_DATA_DIR, type Config } from './config.js';
import { openDb } from './db/index.js';
import { storeDeps } from './memory/deps.js';

const USAGE = `Omnibride: one shared memory for all your AI tools.

  omnibride serve                 Web page + MCP over HTTP (http://localhost:3930)
  omnibride stdio [--client NAME] MCP over stdio, for tools that start a local command
  omnibride demo                  Load sample memories to try it out

Options:
  --env FILE   Settings file (default: ~/.omnibride/.env; serve and demo also read ./.env)
`;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

/**
 * Reads settings: --env file, else ./.env (serve and demo only), else ~/.omnibride/.env; the real environment wins.
 * stdio never reads ./.env: tools start it inside your project, whose own .env is not Omnibride's.
 */
function settings(useCwd: boolean): Config {
  const file = arg('--env') ?? [...(useCwd ? [resolve('.env')] : []), join(DEFAULT_DATA_DIR, '.env')].find((f) => existsSync(f));
  if (file) {
    if (!existsSync(file)) throw new Error(`Settings file not found: ${file}`);
    process.loadEnvFile(file);
    // A relative DATA_DIR means relative to the settings file, so every tool finds the same database
    // whatever folder it starts Omnibride from.
    const dir = process.env.DATA_DIR;
    if (dir && !isAbsolute(dir)) process.env.DATA_DIR = resolve(dirname(resolve(file)), dir);
  }
  return { ...loadConfig(process.env), envFile: file ? resolve(file) : null };
}


const command = process.argv[2];
try {
  if (command === 'serve' || command === undefined) {
    const config = settings(true);
    const { serve } = await import('./server.js');
    await serve(config);
  } else if (command === 'stdio') {
    const config = settings(false);
    const { runStdio } = await import('./stdio.js');
    await runStdio(config, arg('--client') ?? 'stdio');
  } else if (command === 'demo') {
    const config = settings(true);
    const { loadDemo } = await import('./demo.js');
    const db = openDb(join(config.dataDir, 'omnibride.db'));
    console.log(await loadDemo(db, storeDeps(db, config)));
    db.close();
  } else {
    console.log(USAGE);
    process.exit(command === 'help' || command === '--help' ? 0 : 1);
  }
} catch (e) {
  // stdout belongs to the MCP protocol in stdio mode, so errors always go to stderr.
  console.error((e as Error).message);
  process.exit(1);
}
