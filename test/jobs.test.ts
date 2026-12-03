import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';
import { enqueue } from '../src/jobs/queue.js';
import { startRunner, runOnce, MAX_ATTEMPTS, PermanentJobError } from '../src/jobs/runner.js';

const job = (db: ReturnType<typeof openDb>, id: number) =>
  db.prepare('select status, attempts, run_after, last_error from jobs where id = ?').get(id) as { status: string; attempts: number; run_after: string; last_error: string | null };

describe('job runner', () => {
  it('runs a job once and marks it done', async () => {
    const db = openDb(':memory:');
    const seen: unknown[] = [];
    const id = enqueue(db, 'embed', { memoryId: 7 });
    await runOnce(db, { embed: async (p) => void seen.push(p) });
    await runOnce(db, { embed: async (p) => void seen.push(p) });
    expect(seen).toEqual([{ memoryId: 7 }]);
    expect(job(db, id).status).toBe('done');
  });

  it('retries a failing job later with growing delays, then gives up', async () => {
    const db = openDb(':memory:');
    const dead: string[] = [];
    const id = enqueue(db, 'embed', { memoryId: 1 });
    const handlers = { embed: async () => { throw new Error('boom'); } };
    let previous = 0;
    for (let i = 1; i <= MAX_ATTEMPTS; i++) {
      db.prepare('update jobs set run_after = ? where id = ?').run(new Date(0).toISOString(), id);
      await runOnce(db, handlers, { onDead: (j, e) => void dead.push(`${j.type}:${e.message}`) });
      const j = job(db, id);
      expect(j.attempts).toBe(i);
      if (i < MAX_ATTEMPTS) {
        const delay = Date.parse(j.run_after) - Date.now();
        expect(delay).toBeGreaterThan(previous);
        previous = delay;
      }
    }
    expect(job(db, id)).toMatchObject({ status: 'dead', last_error: 'boom' });
    expect(dead).toEqual(['embed:boom']);
  });

  it('gives up at once on a permanent error', async () => {
    const db = openDb(':memory:');
    const id = enqueue(db, 'embed', { brandId: 1 });
    await runOnce(db, { embed: async () => { throw new PermanentJobError('not linked'); } });
    expect(job(db, id).status).toBe('dead');
  });

  it('does not run a job before its time', async () => {
    const db = openDb(':memory:');
    let ran = false;
    enqueue(db, 'embed', { brandId: 1 }, new Date(Date.now() + 60_000));
    await runOnce(db, { embed: async () => void (ran = true) });
    expect(ran).toBe(false);
  });

  it('recovers a job cut off by a restart seconds ago', async () => {
    const db = openDb(':memory:');
    const id = enqueue(db, 'embed', { brandId: 1 });
    db.prepare("update jobs set status='running', locked_at=? where id=?").run(new Date(Date.now() - 5_000).toISOString(), id);
    let ran = false;
    const runner = startRunner(db, { embed: async () => void (ran = true) }, { pollMs: 10 });
    await new Promise((r) => setTimeout(r, 100));
    await runner.stop();
    expect(ran).toBe(true);
  });

  it('stop() waits for the job in progress', async () => {
    const db = openDb(':memory:');
    const id = enqueue(db, 'embed', { brandId: 1 });
    let release!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((r) => (markStarted = r));
    const runner = startRunner(db, { embed: () => new Promise<void>((r) => { release = r; markStarted(); }) }, { pollMs: 10 });
    await started;
    const stopping = runner.stop();
    expect(job(db, id).status).toBe('running');
    release();
    await stopping;
    expect(job(db, id).status).toBe('done');
  });
});
