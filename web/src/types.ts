export type Role = 'owner' | 'reviewer';
export type User = { id: number; email: string; name: string; role: Role; disabled_at?: string | null };

export const KINDS = ['instruction', 'preference', 'decision', 'fact', 'note'] as const;
export type Kind = (typeof KINDS)[number];

export type Memory = {
  id: number;
  text: string;
  kind: Kind;
  project: string | null;
  tags: string[];
  pinned: boolean;
  source: string;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
};
export type MemoryList = { memories: Memory[]; total: number };
export type Project = { id: number; name: string; memories: number; roots: string[] };
export type Client = { id: number; name: string; can_write: number; has_token: number; last_seen_at: string | null; revoked_at: string | null; created_at: string };
export type Activity = { id: number; client: string; action: string; memory_ids: number[]; detail: string | null; at: string };
export type Status = {
  version: string;
  memories: number;
  inBin: number;
  search: { mode: 'keyword' } | { mode: 'hybrid'; model: string; embedded: number; waiting: number };
  contextBudget: number;
  mcpUrl: string;
  stdio: { command: string; args: string[] };
  dataDir: string;
  inDocker: boolean;
};
