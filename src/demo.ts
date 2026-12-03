import { randomBytes } from 'node:crypto';
import type { Db } from './db/index.js';
import { hashPassword } from './auth/passwords.js';
import { remember, type Kind, type StoreDeps } from './memory/store.js';

type Seed = { text: string; kind: Kind; project?: string; pinned?: boolean; by: string; tags?: string[] };

const SEEDS: Seed[] = [
  { text: 'Never run database migrations against production without asking first.', kind: 'instruction', pinned: true, by: 'claude-code' },
  { text: 'Prefers short pull request descriptions: what changed and why, no headings.', kind: 'preference', by: 'claude-code' },
  { text: 'Write commit messages in the imperative mood, first line under 72 characters.', kind: 'preference', by: 'cursor' },
  { text: 'Use British spelling in user-facing copy.', kind: 'preference', by: 'codex' },

  { text: 'This repo uses pnpm, not npm. Run pnpm test before committing.', kind: 'instruction', project: 'acme-shop', pinned: true, by: 'claude-code', tags: ['tooling'] },
  { text: 'acme-shop is a Next.js 15 app on Vercel; API routes live in app/api.', kind: 'fact', project: 'acme-shop', by: 'cursor', tags: ['stack'] },
  { text: 'Prices are stored as integer cents, never floats, because rounding errors produced wrong order totals.', kind: 'decision', project: 'acme-shop', by: 'claude-code', tags: ['money'] },
  { text: 'Chose Stripe Checkout over a custom card form so the shop never handles card numbers.', kind: 'decision', project: 'acme-shop', by: 'codex', tags: ['payments'] },
  { text: 'Product images are served from Cloudinary.', kind: 'fact', project: 'acme-shop', by: 'cursor', tags: ['stack'] },
  { text: 'The checkout end-to-end test is flaky on CI in parallel; run it with --workers=1.', kind: 'note', project: 'acme-shop', by: 'codex', tags: ['testing'] },

  { text: 'billing-api is a Go 1.24 service on PostgreSQL 17; migrations live in db/migrations and run with goose.', kind: 'fact', project: 'billing-api', by: 'claude-code', tags: ['stack'] },
  { text: 'Every endpoint that changes money must take an Idempotency-Key header.', kind: 'instruction', project: 'billing-api', pinned: true, by: 'claude-code', tags: ['money'] },
  { text: 'Webhooks are processed by a queue worker, not in the request, so provider retries never apply a payment twice.', kind: 'decision', project: 'billing-api', by: 'cursor', tags: ['payments'] },
  { text: 'Use table-driven tests for anything with more than two cases.', kind: 'preference', project: 'billing-api', by: 'codex', tags: ['testing'] },
];

/** Sample memories from three tools across two projects, and an owner account for the web page. Only on an empty install. */
export async function loadDemo(db: Db, deps: StoreDeps): Promise<string> {
  const users = (db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n;
  const memories = (db.prepare('SELECT count(*) AS n FROM memories').get() as { n: number }).n;
  if (users || memories) throw new Error('The demo only loads into an empty install. Point DATA_DIR at a new folder to try it.');

  const password = randomBytes(9).toString('base64url');
  db.prepare("INSERT INTO users (email, name, password_hash, role) VALUES ('demo@example.com', 'Demo Owner', ?, 'owner')").run(await hashPassword(password));

  for (const s of SEEDS) await remember(deps, { text: s.text, kind: s.kind, project: s.project, newProject: true, pinned: s.pinned, tags: s.tags }, { name: s.by, canWrite: true });
  const home = process.platform === 'win32' ? 'c:/users/demo/code' : '/home/demo/code';
  for (const name of ['acme-shop', 'billing-api']) {
    db.prepare('INSERT INTO project_roots (project_id, path) SELECT id, ? FROM projects WHERE name = ?').run(`${home}/${name}`, name);
  }
  return [
    `Loaded ${SEEDS.length} sample memories in 2 projects (acme-shop, billing-api) into ${deps.db.location() ?? 'the database'}.`,
    `Sign in to the web page as demo@example.com with password: ${password}`,
  ].join('\n');
}
