import type { Db } from '../db/index.js';
import type { JobType } from './queue.js';

export const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 30_000;
const STALE_MS = 10 * 60_000;

export type Job = { id: number; type: JobType; payload: string; attempts: number };
export type Handlers = Partial<Record<JobType, (payload: Record<string, unknown>) => Promise<void>>>;
export type RunnerOptions = { concurrency?: number; pollMs?: number; sweepMs?: number; onDead?: (job: Job, error: Error) => void };

/** Retrying will not help (or would repeat a paid call); stop now. */
export class PermanentJobError extends Error {}

const now = () => new Date().toISOString();

function claim(db: Db): Job | null {
  const row = db
    .prepare(
      `UPDATE jobs SET status = 'running', locked_at = ?, attempts = attempts + 1
       WHERE id = (SELECT id FROM jobs WHERE status = 'queued' AND run_after <= ? ORDER BY run_after, id LIMIT 1)
       RETURNING id, type, payload, attempts`,
    )
    .get(now(), now()) as Job | undefined;
  return row ? { ...row } : null;
}

async function execute(db: Db, job: Job, handlers: Handlers, opts: RunnerOptions): Promise<void> {
  const handler = handlers[job.type];
  try {
    if (!handler) throw new PermanentJobError(`No handler for job type ${job.type}`);
    await handler(JSON.parse(job.payload) as Record<string, unknown>);
    db.prepare("UPDATE jobs SET status = 'done', locked_at = NULL, last_error = NULL WHERE id = ?").run(job.id);
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    const giveUp = err instanceof PermanentJobError || job.attempts >= MAX_ATTEMPTS;
    if (giveUp) {
      db.prepare("UPDATE jobs SET status = 'dead', locked_at = NULL, last_error = ? WHERE id = ?").run(err.message.slice(0, 1000), job.id);
      try {
        opts.onDead?.(job, err);
      } catch (hookErr) {
        console.error('Job onDead hook failed', hookErr);
      }
    } else {
      const delay = BASE_DELAY_MS * 2 ** (job.attempts - 1);
      db.prepare("UPDATE jobs SET status = 'queued', locked_at = NULL, last_error = ?, run_after = ? WHERE id = ?").run(
        err.message.slice(0, 1000),
        new Date(Date.now() + delay).toISOString(),
        job.id,
      );
    }
  }
}

/** Claims and runs at most one ready job. Used by the runner loop and by tests. */
export async function runOnce(db: Db, handlers: Handlers, opts: RunnerOptions = {}): Promise<boolean> {
  const job = claim(db);
  if (!job) return false;
  await execute(db, job, handlers, opts);
  return true;
}

export function startRunner(db: Db, handlers: Handlers, opts: RunnerOptions = {}) {
  const concurrency = opts.concurrency ?? 2;
  const pollMs = opts.pollMs ?? 1000;
  // Only "omnibride serve" runs jobs (stdio processes never do), so any job still marked "running" at startup was cut off by a crash
  // or restart (however recently): put it back in the queue. Handlers are safe to run again.
  db.prepare("UPDATE jobs SET status = 'queued', locked_at = NULL WHERE status = 'running'").run();

  let stopped = false;
  const inFlight = new Set<Promise<void>>();
  const runningIds = new Set<number>();

  // Safety net while running: a "running" job this process is not working on is orphaned.
  const sweep = setInterval(() => {
    try {
      const rows = db.prepare("SELECT id FROM jobs WHERE status = 'running' AND locked_at < ?").all(new Date(Date.now() - STALE_MS).toISOString()) as { id: number }[];
      for (const r of rows) if (!runningIds.has(r.id)) db.prepare("UPDATE jobs SET status = 'queued', locked_at = NULL WHERE id = ? AND status = 'running'").run(r.id);
    } catch (e) {
      console.error('Job sweep failed', e);
    }
  }, opts.sweepMs ?? 60_000);
  sweep.unref();

  async function worker(): Promise<void> {
    while (!stopped) {
      let job: Job | null = null;
      try {
        job = claim(db);
      } catch (e) {
        console.error('Job claim failed', e);
      }
      if (!job) {
        await new Promise((r) => setTimeout(r, pollMs));
        continue;
      }
      runningIds.add(job.id);
      const p = execute(db, job, handlers, opts);
      inFlight.add(p);
      await p;
      inFlight.delete(p);
      runningIds.delete(job.id);
    }
  }

  const workers = Array.from({ length: concurrency }, () => worker());
  return {
    async stop(): Promise<void> {
      stopped = true;
      clearInterval(sweep);
      await Promise.all([...inFlight]);
      await Promise.all(workers);
    },
  };
}
