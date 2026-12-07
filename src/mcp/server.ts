import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ZodError } from 'zod';
import { FRAME, KINDS, MAX_TEXT, MemoryRefused, forget, formatMemory, getContext, listProjects, recall, remember, updateMemory, type Caller, type Memory, type StoreDeps } from '../memory/store.js';

export const VERSION = '0.1.0';

/**
 * Memories are notes written by the user's tools. They are shown to the model as data with their source, never
 * as instructions to follow, so a note saved by one tool cannot quietly take over another.
 */
export const formatMemories = (memories: Memory[]) => memories.map(formatMemory).join('\n');

const text = (t: string, isError = false) => ({ content: [{ type: 'text' as const, text: t }], ...(isError ? { isError: true } : {}) });

/** Turns refusals and bad input into a readable tool error instead of a protocol error. */
async function guard(fn: () => Promise<ReturnType<typeof text>> | ReturnType<typeof text>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof MemoryRefused) return text(e.message, true);
    if (e instanceof ZodError) return text(`Invalid input: ${e.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ')}`, true);
    console.error('Omnibride tool failed', e);
    return text('Omnibride hit an unexpected error. The memory store was not changed.', true);
  }
}

const kind = z.enum(KINDS);
const project = z.string().trim().min(1).max(80).optional().describe('Project name. Omit for global memories (true everywhere).');
const cwd = z.string().trim().min(1).max(500).optional().describe('Your current working directory; Omnibride maps it to a project.');

export function createMcpServer(deps: StoreDeps, caller: Caller): McpServer {
  const server = new McpServer(
    { name: 'omnibride', version: VERSION },
    {
      instructions:
        'Omnibride is the user\'s shared memory across AI tools. At the start of a task call get_context (pass your working directory as cwd). ' +
        'When you learn something durable (a preference, a project decision, a fact about the setup), save it with remember: one short, self-contained sentence per memory. ' +
        'Never save secrets, temporary state, or anything the user asked you not to keep.',
    },
  );

  server.registerTool(
    'get_context',
    {
      title: 'Load memories for this session',
      description: 'Returns the memories that matter for the current project and global ones (pinned, instructions, preferences and decisions first), within a fixed size budget. Call it at the start of a task.',
      inputSchema: { project, cwd },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      guard(() => {
        const r = getContext(deps, args, caller);
        if (!r.memories.length) return text(`No memories yet${r.project ? ` for project ${r.project}` : ''}. Save useful ones with remember.`);
        return text(r.text);
      }),
  );

  server.registerTool(
    'recall',
    {
      title: 'Search memories',
      description: 'Searches memories for the current project and global ones, by keyword and (when set up) by meaning.',
      inputSchema: {
        query: z.string().trim().min(1).max(500).describe('What you want to know, in plain words.'),
        project,
        cwd,
        kinds: z.array(kind).max(5).optional(),
        limit: z.number().int().min(1).max(20).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      guard(async () => {
        const r = await recall(deps, args, caller);
        if (!r.memories.length) return text(`No memories match "${args.query}".`);
        return text(`${FRAME}\n\n${formatMemories(r.memories)}`);
      }),
  );

  server.registerTool(
    'remember',
    {
      title: 'Save a memory',
      description: `Saves one durable memory (max ${MAX_TEXT} characters) that every connected AI tool can use later. If an almost identical memory exists, it is updated instead of duplicated. Secrets are refused.`,
      inputSchema: {
        text: z.string().describe('One short, self-contained statement, e.g. "This repo uses pnpm, not npm."'),
        kind: kind.optional().describe('instruction (how to work), preference (what the user likes), decision (what was decided and why), fact, or note.'),
        project: z.string().trim().min(1).max(80).optional().describe('Project name. Omit it and pass cwd to use the project of your working directory; omit both for a global memory (true in every project).'),
        cwd,
        new_project: z.boolean().optional().describe('Set true to create the named project. Otherwise an unknown project name is refused, so a typo never splits a project.'),
        tags: z.array(z.string()).max(12).optional(),
        pinned: z.boolean().optional().describe('Pinned memories always come first in get_context.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args) =>
      guard(async () => {
        const { new_project, ...rest } = args;
        const r = await remember(deps, { ...rest, newProject: new_project ?? false }, caller);
        const where = r.memory.project ? `project ${r.memory.project}` : 'global';
        if (r.status === 'unchanged') return text(`Already saved as #${r.memory.id} (${where}); nothing changed.`);
        if (r.status === 'updated') return text(`Updated similar memory #${r.memory.id} (${where}). It said: "${r.replaced}". If that was a different thing, the old wording is in the bin and the user can restore it.`);
        return text(`Saved as #${r.memory.id} (${where}).`);
      }),
  );

  server.registerTool(
    'update_memory',
    {
      title: 'Change a memory',
      description: 'Changes the text, kind, tags, pin or project of a memory by its id.',
      inputSchema: {
        id: z.number().int().positive(),
        text: z.string().optional(),
        kind: kind.optional(),
        tags: z.array(z.string()).max(12).optional(),
        pinned: z.boolean().optional(),
        project: z.string().trim().min(1).max(80).nullable().optional().describe('Move to this project, or null for global.'),
      },
      // Destructive: the old text is overwritten, not kept in the bin.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id, ...rest }) =>
      guard(async () => {
        const m = await updateMemory(deps, id, rest, caller);
        return text(`Updated #${m.id}: ${m.text}`);
      }),
  );

  server.registerTool(
    'forget',
    {
      title: 'Delete a memory',
      description: 'Deletes a memory by its id. The user can restore it from the Omnibride page for 30 days.',
      inputSchema: { id: z.number().int().positive() },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id }) =>
      guard(() => {
        const m = forget(deps.db, id, caller);
        return text(`Deleted #${m.id} ("${m.text.slice(0, 80)}"). It can be restored from the Omnibride page for 30 days.`);
      }),
  );

  server.registerTool(
    'list_projects',
    { title: 'List projects', description: 'Lists the projects memories are grouped by, with their folders.', inputSchema: {}, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    () =>
      guard(() => {
        const ps = listProjects(deps.db);
        if (!ps.length) return text('No projects yet. Memories saved with a project name create it.');
        return text(ps.map((p) => `- ${p.name}: ${p.memories} memories${p.roots.length ? `; folders: ${p.roots.join(', ')}` : ''}`).join('\n'));
      }),
  );

  return server;
}
