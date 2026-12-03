import type { Db } from '../db/index.js';

export type JobType = 'embed';

export function enqueue(db: Db, type: JobType, payload: Record<string, unknown>, runAfter?: Date): number {
  const r = db.prepare('INSERT INTO jobs (type, payload, run_after) VALUES (?, ?, ?)').run(type, JSON.stringify(payload), (runAfter ?? new Date()).toISOString());
  return Number(r.lastInsertRowid);
}
