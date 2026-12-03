import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { createEmbedder } from './embed.js';
import type { StoreDeps } from './store.js';

export function storeDeps(db: Db, config: Config): StoreDeps {
  return { db, embedder: config.embed ? createEmbedder(config.embed) : null, contextBudget: config.contextBudget };
}
