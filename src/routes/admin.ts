import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../app.js';
import { requireUser } from '../auth/middleware.js';
import { hashToken } from '../auth/sessions.js';
import { audit } from '../audit.js';
import { HttpError, body, idParam } from '../http.js';
import { tx } from '../db/index.js';
import { listProjects, normPath } from '../memory/store.js';
import { newClientToken } from '../mcp/http.js';
import { VERSION } from '../mcp/server.js';

export const adminRoutes = new Hono<AppEnv>();

/** The command a tool runs to start Omnibride over stdio on this machine (built: node dist/cli.js; dev: tsx src/cli.ts). */
function stdioCommand(envFile: string | null | undefined): { command: string; args: string[] } {
  // Tools must read the same settings (and so the same database) as this server.
  const env = envFile ? ['--env', envFile] : [];
  const built = fileURLToPath(new URL('../cli.js', import.meta.url));
  if (existsSync(built)) return { command: process.execPath, args: [built, 'stdio', ...env] };
  return { command: 'npx', args: ['tsx', fileURLToPath(new URL('../cli.ts', import.meta.url)), 'stdio', ...env] };
}

// ---------- projects ----------

const ProjectInput = z.object({
  name: z.string().trim().min(1, 'Give the project a name').max(80),
  roots: z.array(z.string().trim().min(1).max(500)).max(50).default([]),
});

function saveRoots(c: { var: AppEnv['Variables'] }, projectId: number, roots: string[]) {
  const { db } = c.var.deps;
  // A bare "/" would match every folder, so it is never a project root.
  const wanted = [...new Set(roots.map(normPath).filter((p) => p.length > 1 && !/^[a-z]:$/.test(p)))];
  for (const path of wanted) {
    const other = db.prepare('SELECT p.name FROM project_roots r JOIN projects p ON p.id = r.project_id WHERE r.path = ? AND r.project_id != ?').get(path, projectId) as { name: string } | undefined;
    if (other) throw new HttpError(409, `The folder ${path} already belongs to project "${other.name}".`);
  }
  db.prepare('DELETE FROM project_roots WHERE project_id = ?').run(projectId);
  for (const path of wanted) db.prepare('INSERT INTO project_roots (project_id, path) VALUES (?, ?)').run(projectId, path);
}

adminRoutes.get('/projects', requireUser(), (c) => c.json({ projects: listProjects(c.var.deps.db) }));

adminRoutes.post('/projects', requireUser('owner'), async (c) => {
  const input = await body(c, ProjectInput);
  const { db } = c.var.deps;
  if (db.prepare('SELECT 1 FROM projects WHERE name = ?').get(input.name)) throw new HttpError(409, `A project called "${input.name}" already exists.`);
  const id = tx(db, () => {
    const id = Number(db.prepare('INSERT INTO projects (name) VALUES (?)').run(input.name).lastInsertRowid);
    saveRoots(c, id, input.roots);
    return id;
  });
  audit(db, c.var.user.id, 'project.create', 'project', id, { name: input.name });
  return c.json({ id }, 201);
});

adminRoutes.patch('/projects/:id', requireUser('owner'), async (c) => {
  const id = idParam(c.req.param('id'));
  const input = await body(c, ProjectInput);
  const { db } = c.var.deps;
  if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id)) throw new HttpError(404, 'Project not found');
  const clash = db.prepare('SELECT 1 FROM projects WHERE name = ? AND id != ?').get(input.name, id);
  if (clash) throw new HttpError(409, `A project called "${input.name}" already exists.`);
  tx(db, () => {
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(input.name, id);
    saveRoots(c, id, input.roots);
  });
  audit(db, c.var.user.id, 'project.update', 'project', id, input);
  return c.json({ ok: true });
});

/** Deleting a project keeps its memories by making them global, unless the owner asks to delete them too. */
adminRoutes.delete('/projects/:id', requireUser('owner'), (c) => {
  const id = idParam(c.req.param('id'));
  const { db } = c.var.deps;
  const deleteMemories = c.req.query('memories') === 'delete';
  const r = tx(db, () => {
    // Memories already in the bin belong to this project only; restoring them later as global would leak them into
    // every project, so they are erased with it. With ?memories=delete the live ones are erased too.
    db.prepare(`DELETE FROM memories WHERE project_id = ? ${deleteMemories ? '' : 'AND deleted_at IS NOT NULL'}`).run(id);
    db.prepare('UPDATE memories SET project_id = NULL WHERE project_id = ?').run(id);
    return db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  });
  if (!r.changes) throw new HttpError(404, 'Project not found');
  audit(db, c.var.user.id, 'project.delete', 'project', id, { deleteMemories });
  return c.json({ ok: true });
});

// ---------- connected tools ----------

adminRoutes.get('/clients', requireUser(), (c) =>
  c.json({ clients: c.var.deps.db.prepare('SELECT id, name, can_write, token_hash IS NOT NULL AS has_token, last_seen_at, revoked_at, created_at FROM clients ORDER BY revoked_at IS NOT NULL, name').all() }),
);

/** Creates a tool's access token. It is shown once; only its hash is kept. */
adminRoutes.post('/clients', requireUser('owner'), async (c) => {
  const input = await body(c, z.object({ name: z.string().trim().min(1, 'Name the tool').max(60), canWrite: z.boolean().default(true) }));
  const { db } = c.var.deps;
  const existing = db.prepare('SELECT id, revoked_at FROM clients WHERE name = ?').get(input.name) as { id: number; revoked_at: string | null } | undefined;
  if (existing && !existing.revoked_at) throw new HttpError(409, `A tool called "${input.name}" is already connected. Revoke it first or pick another name.`);
  const token = newClientToken();
  const id = existing
    ? (db.prepare('UPDATE clients SET token_hash = ?, can_write = ?, revoked_at = NULL, last_seen_at = NULL WHERE id = ?').run(hashToken(token), input.canWrite ? 1 : 0, existing.id), existing.id)
    : Number(db.prepare('INSERT INTO clients (name, token_hash, can_write) VALUES (?, ?, ?)').run(input.name, hashToken(token), input.canWrite ? 1 : 0).lastInsertRowid);
  audit(db, c.var.user.id, 'client.create', 'client', id, { name: input.name, canWrite: input.canWrite });
  return c.json({ id, token }, 201);
});

adminRoutes.post('/clients/:id/revoke', requireUser('owner'), (c) => {
  const id = idParam(c.req.param('id'));
  const { db } = c.var.deps;
  const r = db.prepare("UPDATE clients SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), token_hash = NULL WHERE id = ? AND revoked_at IS NULL").run(id);
  if (!r.changes) throw new HttpError(404, 'Tool not found or already revoked');
  audit(db, c.var.user.id, 'client.revoke', 'client', id, {});
  return c.json({ ok: true });
});

// ---------- activity and status ----------

adminRoutes.get('/activity', requireUser(), (c) => {
  const client = c.req.query('client');
  const rows = c.var.deps.db
    .prepare(`SELECT id, client, action, memory_ids, detail, at FROM activity ${client ? 'WHERE client = ?' : ''} ORDER BY id DESC LIMIT 200`)
    .all(...(client ? [client] : [])) as { memory_ids: string }[];
  return c.json({ activity: rows.map((r) => ({ ...r, memory_ids: JSON.parse(r.memory_ids) as number[] })) });
});

adminRoutes.get('/status', requireUser(), (c) => {
  const { db, config } = c.var.deps;
  const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  return c.json({
    version: VERSION,
    memories: n('SELECT count(*) AS n FROM memories WHERE deleted_at IS NULL'),
    inBin: n('SELECT count(*) AS n FROM memories WHERE deleted_at IS NOT NULL'),
    search: config.embed ? { mode: 'hybrid', model: config.embed.model, embedded: n(`SELECT count(*) AS n FROM memories WHERE deleted_at IS NULL AND embed_model IS NOT NULL`), waiting: n("SELECT count(*) AS n FROM jobs WHERE type = 'embed' AND status IN ('queued', 'running')") } : { mode: 'keyword' },
    contextBudget: config.contextBudget,
    mcpUrl: `${config.publicUrl ?? `http://localhost:${config.port}`}/mcp`,
    stdio: stdioCommand(config.envFile),
    dataDir: config.dataDir,
    inDocker: existsSync('/.dockerenv'),
  });
});
