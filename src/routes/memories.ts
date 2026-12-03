import { Hono, type Context } from 'hono';
import { z, ZodError } from 'zod';
import type { AppEnv } from '../app.js';
import { requireUser } from '../auth/middleware.js';
import { HttpError, body, idParam } from '../http.js';
import { tx } from '../db/index.js';
import {
  KINDS, MemoryRefused, forget, normPath as normRoot, listMemories, remember, restore, updateMemory, UpdateInput, type Caller, type Kind, type RememberResult,
} from '../memory/store.js';

export const memoryRoutes = new Hono<AppEnv>();

/** Changes made on the web page are recorded as made by the signed-in person. */
const webCaller = (c: Context<AppEnv>): Caller => ({ name: `web (${c.var.user.name})`, canWrite: true });
const store = (c: Context<AppEnv>) => c.var.deps.store;

async function refusals<T>(fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof MemoryRefused) throw new HttpError(422, e.message);
    if (e instanceof ZodError) throw new HttpError(400, e.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '));
    throw e;
  }
}

const ListQuery = z.object({
  q: z.string().trim().max(200).optional(),
  project: z.string().trim().max(80).optional(),
  kind: z.enum(KINDS).optional(),
  pinned: z.enum(['1']).optional(),
  deleted: z.enum(['1']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

memoryRoutes.get('/memories', requireUser(), (c) => {
  const parsed = ListQuery.safeParse(c.req.query());
  if (!parsed.success) throw new HttpError(400, 'Invalid filter');
  const f = parsed.data;
  return c.json(listMemories(c.var.deps.db, { ...f, q: f.q || undefined, project: f.project || undefined, pinned: Boolean(f.pinned), deleted: Boolean(f.deleted) }));
});

memoryRoutes.post('/memories', requireUser('owner'), async (c) => {
  const input = await body(c, z.object({ text: z.string(), kind: z.enum(KINDS).optional(), project: z.string().optional(), tags: z.array(z.string()).optional(), pinned: z.boolean().optional() }));
  const r = await refusals(() => remember(store(c), { ...input, project: input.project || undefined, newProject: true }, webCaller(c)));
  return c.json(r, r.status === 'saved' ? 201 : 200);
});

memoryRoutes.patch('/memories/:id', requireUser('owner'), async (c) => {
  const input = await body(c, UpdateInput);
  return c.json(await refusals(() => updateMemory(store(c), idParam(c.req.param('id')), { ...input, newProject: true }, webCaller(c))));
});

memoryRoutes.delete('/memories/:id', requireUser('owner'), async (c) => c.json(await refusals(() => forget(c.var.deps.db, idParam(c.req.param('id')), webCaller(c)))));

memoryRoutes.post('/memories/:id/restore', requireUser('owner'), async (c) => c.json(await refusals(() => restore(c.var.deps.db, idParam(c.req.param('id')), webCaller(c)))));

// ---------- import / export ----------

const ExportFile = z.object({
  format: z.literal('omnibride'),
  version: z.literal(1),
  projects: z.array(z.object({ name: z.string().trim().min(1).max(80), roots: z.array(z.string().max(500)).max(50).default([]) })).max(500).default([]),
  memories: z
    .array(z.object({ text: z.string(), kind: z.enum(KINDS).default('note'), project: z.string().nullable().optional(), tags: z.array(z.string()).default([]), pinned: z.boolean().default(false) }))
    .max(5000),
});

memoryRoutes.get('/export.json', requireUser(), (c) => {
  const { db } = c.var.deps;
  const all = listMemories(db, { limit: 200 }).total;
  const memories: ReturnType<typeof listMemories>['memories'] = [];
  for (let off = 0; off < all; off += 200) memories.push(...listMemories(db, { limit: 200, offset: off }).memories);
  const projects = db.prepare('SELECT p.name, (SELECT json_group_array(path) FROM project_roots r WHERE r.project_id = p.id) AS roots FROM projects p ORDER BY name').all() as { name: string; roots: string }[];
  c.header('content-disposition', `attachment; filename="omnibride-${new Date().toISOString().slice(0, 10)}.json"`);
  return c.json({
    format: 'omnibride',
    version: 1,
    exported_at: new Date().toISOString(),
    projects: projects.map((p) => ({ name: p.name, roots: (JSON.parse(p.roots) as (string | null)[]).filter(Boolean) })),
    memories: memories.map((m) => ({ text: m.text, kind: m.kind, project: m.project, tags: m.tags, pinned: m.pinned, source: m.source, created_at: m.created_at, updated_at: m.updated_at })),
  });
});

memoryRoutes.get('/export.md', requireUser(), (c) => {
  const { db } = c.var.deps;
  const total = listMemories(db, { limit: 200 }).total;
  const all: ReturnType<typeof listMemories>['memories'] = [];
  for (let off = 0; off < total; off += 200) all.push(...listMemories(db, { limit: 200, offset: off }).memories);
  const groups = new Map<string, typeof all>();
  for (const m of all) groups.set(m.project ?? '', [...(groups.get(m.project ?? '') ?? []), m]);
  const order = [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  const md = [`# Omnibride memories`, '', `Exported ${new Date().toISOString().slice(0, 10)}.`, ''];
  for (const g of order) {
    md.push(`## ${g || 'Global'}`, '');
    for (const m of groups.get(g)!) md.push(`- **${m.kind}**${m.pinned ? ' (pinned)' : ''}: ${m.text.replace(/\n+/g, ' ')}`);
    md.push('');
  }
  c.header('content-type', 'text/markdown; charset=utf-8');
  c.header('content-disposition', `attachment; filename="omnibride-${new Date().toISOString().slice(0, 10)}.md"`);
  return c.body(md.join('\n'));
});

/**
 * Splits pasted notes (a CLAUDE.md, AGENTS.md, .cursorrules or plain list) into memories: one per bullet or
 * numbered item, or per paragraph when there are no bullets. Headings and code blocks are skipped.
 */
export function splitNotes(text: string): string[] {
  const noCode = text.replace(/```[\s\S]*?```/g, '\n');
  const lines = noCode.split(/\r?\n/);
  const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
  const items: string[] = [];
  if (lines.some((l) => bullet.test(l))) {
    let cur: string | null = null;
    for (const line of lines) {
      const m = line.match(bullet);
      if (m) {
        if (cur) items.push(cur);
        cur = m[1]!.trim();
      } else if (cur && /^\s{2,}\S/.test(line)) cur += ` ${line.trim()}`;
      else {
        if (cur) items.push(cur);
        cur = null;
      }
    }
    if (cur) items.push(cur);
  } else {
    items.push(...noCode.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter((p) => p && !p.startsWith('#')));
  }
  return items.map((s) => s.replace(/\*\*(.+?)\*\*/g, '$1').trim()).filter((s) => s.length >= 3).map((s) => s.slice(0, 2000));
}

memoryRoutes.post('/import', requireUser('owner'), async (c) => {
  const input = await body(
    c,
    z.union([
      z.object({ kind: z.literal('file'), file: z.unknown() }),
      z.object({ kind: z.literal('notes'), text: z.string().max(200_000), memoryKind: z.enum(KINDS).default('instruction'), project: z.string().trim().max(80).optional() }),
    ]),
  );
  const { db } = c.var.deps;
  type Item = { text: string; kind: Kind; project?: string | undefined; tags: string[]; pinned: boolean };
  let items: Item[];
  if (input.kind === 'file') {
    const parsed = ExportFile.safeParse(input.file);
    if (!parsed.success) throw new HttpError(400, 'This is not an Omnibride export file (format "omnibride", version 1).');
    tx(db, () => {
      for (const p of parsed.data.projects) {
        db.prepare('INSERT INTO projects (name) VALUES (?) ON CONFLICT (name) DO NOTHING').run(p.name);
        const pid = (db.prepare('SELECT id FROM projects WHERE name = ?').get(p.name) as { id: number }).id;
        for (const r of p.roots.map(normRoot).filter((x) => x.length > 1)) db.prepare('INSERT INTO project_roots (project_id, path) VALUES (?, ?) ON CONFLICT (path) DO NOTHING').run(pid, r);
      }
    });
    items = parsed.data.memories.map((m) => ({ text: m.text, kind: m.kind, project: m.project ?? undefined, tags: m.tags, pinned: m.pinned }));
  } else {
    items = splitNotes(input.text).map((t) => ({ text: t, kind: input.memoryKind, project: input.project || undefined, tags: [], pinned: false }));
    if (items.length > 500) throw new HttpError(413, `That is ${items.length} items; import at most 500 at a time.`);
  }
  const counts = { saved: 0, updated: 0, unchanged: 0 };
  const refused: { text: string; reason: string }[] = [];
  const caller = webCaller(c);
  for (const it of items) {
    try {
      const r: RememberResult = await remember(c.var.deps.store, { ...it, newProject: true, exactOnly: true }, caller);
      counts[r.status]++;
    } catch (e) {
      if (e instanceof MemoryRefused || e instanceof ZodError) refused.push({ text: it.text.slice(0, 120), reason: e instanceof MemoryRefused ? e.message : 'Too short or too long' });
      else throw e;
    }
  }
  return c.json({ ...counts, refused });
});

