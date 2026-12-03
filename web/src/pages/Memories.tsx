import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiError, get } from '../api';
import { timeAgo, useApi } from '../hooks';
import { useSession } from '../session';
import { Link } from '../router';
import { Empty, Notice } from '../components/ui';
import { KINDS, type Kind, type Memory, type MemoryList, type Project } from '../types';

const KIND_LABEL: Record<Kind, string> = { instruction: 'Instruction', preference: 'Preference', decision: 'Decision', fact: 'Fact', note: 'Note' };
const PAGE = 50;

export function Memories() {
  const { user } = useSession();
  const owner = user?.role === 'owner';
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [kind, setKind] = useState('');
  const [pinned, setPinned] = useState(false);
  const [bin, setBin] = useState(false);
  // Later pages, appended by "Show more" (fetched by offset, so the list can grow past any page size).
  const [more, setMore] = useState<Memory[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [adding, setAdding] = useState(false);

  // Search as you type, without a request per keystroke.
  useEffect(() => {
    const id = window.setTimeout(() => setQuery(q.trim()), 250);
    return () => window.clearTimeout(id);
  }, [q]);
  useEffect(() => setMore([]), [query, project, kind, pinned, bin]);

  const params = useMemo(() => {
    const p = new URLSearchParams();
    if (query) p.set('q', query);
    if (project) p.set('project', project);
    if (kind) p.set('kind', kind);
    if (pinned) p.set('pinned', '1');
    if (bin) p.set('deleted', '1');
    return p.toString();
  }, [query, project, kind, pinned, bin]);
  const list = useApi<MemoryList>(`/memories?limit=${PAGE}&${params}`);
  const shown = useMemo(() => {
    const first = list.data?.memories ?? [];
    const seen = new Set(first.map((m) => m.id));
    return [...first, ...more.filter((m) => !seen.has(m.id))];
  }, [list.data, more]);
  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const next = await get<MemoryList>(`/memories?limit=${PAGE}&offset=${shown.length}&${params}`);
      setMore((m) => [...m, ...next.memories]);
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof ApiError ? e.message : 'Could not load more' });
    } finally {
      setLoadingMore(false);
    }
  };
  const projects = useApi<{ projects: Project[] }>('/projects');
  const filtered = Boolean(query || project || kind || pinned);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg({ kind: 'success', text: ok });
      await Promise.all([list.reload(), projects.reload()]);
      return true;
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof ApiError ? e.message : 'Something went wrong' });
      return false;
    }
  };

  return (
    <div className="page medium">
      <div className="page-head">
        <div>
          <h1>{bin ? 'Bin' : 'Memories'}</h1>
          <p className="muted">
            {bin
              ? 'Deleted memories stay here for 30 days, then they are erased.'
              : 'What your AI tools know about you and your projects. Every connected tool reads and writes these.'}
          </p>
        </div>
        {owner && !bin && (
          <button className="primary" onClick={() => setAdding((a) => !a)} aria-expanded={adding}>
            {adding ? 'Close' : 'Add a memory'}
          </button>
        )}
      </div>

      {adding && owner && (
        <AddMemory
          projects={projects.data?.projects ?? []}
          onDone={(text, kind) => {
            setMsg({ kind, text });
            void list.reload();
            void projects.reload();
          }}
        />
      )}

      <div className="filters" role="search">
        <input type="search" placeholder="Search memories" aria-label="Search memories" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Project" value={project} onChange={(e) => setProject(e.target.value)}>
          <option value="">All projects</option>
          <option value="global">Global only</option>
          {projects.data?.projects.map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
        </select>
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All kinds</option>
          {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} /> Pinned</label>
        <label className="check"><input type="checkbox" checked={bin} onChange={(e) => setBin(e.target.checked)} /> Bin</label>
      </div>

      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {list.error && <Notice kind="error">{list.error}</Notice>}

      {list.data && list.data.total === 0 && (
        bin ? <Empty title="The bin is empty" /> : filtered ? <Empty title="No memories match">Try other words or clear the filters.</Empty> : (
          <Empty title="No memories yet">
            <Link href="/connect">Connect a tool</Link> and it will save what it learns, or add one yourself.
          </Empty>
        )
      )}

      {list.data && list.data.total > 0 && (
        <>
          <p className="muted small" aria-live="polite">{list.data.total} {list.data.total === 1 ? 'memory' : 'memories'}</p>
          <ul className="memories">
            {shown.map((m) => (
              <MemoryRow key={m.id} m={m} owner={owner} projects={projects.data?.projects ?? []} act={act} />
            ))}
          </ul>
          {list.data.total > shown.length && (
            <button className="more" onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Show more'}</button>
          )}
        </>
      )}
      {!list.data && list.loading && <div className="skeleton" aria-busy="true" />}
    </div>
  );
}

function AddMemory({ projects, onDone }: { projects: Project[]; onDone: (text: string, kind: 'success' | 'error' | 'info') => void }) {
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setBusy(true);
    try {
      const r = await api<{ status: 'saved' | 'updated' | 'unchanged'; memory: Memory; replaced?: string }>('POST', '/memories', {
        text: String(f.get('text')),
        kind: String(f.get('kind')),
        project: String(f.get('project') ?? '').trim() || undefined,
        pinned: f.get('pinned') === 'on',
      });
      onDone(
        r.status === 'saved' ? 'Saved.'
          : r.status === 'updated' ? `This replaced a very similar memory: "${r.replaced}". If that was a different thing, restore it from the bin.`
          : 'That memory is already saved.',
        r.status === 'saved' ? 'success' : 'info',
      );
      form.reset();
    } catch (err) {
      onDone(err instanceof ApiError ? err.message : 'Something went wrong', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card add" onSubmit={submit}>
      <label>
        Memory
        <textarea name="text" required minLength={3} maxLength={2000} rows={3} placeholder="One short statement, e.g. This repo uses pnpm, not npm." />
      </label>
      <div className="row">
        <label>
          Kind
          <select name="kind" defaultValue="note">{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
        </label>
        <label>
          Project <span className="muted">(empty = global)</span>
          <input name="project" list="project-names" maxLength={80} placeholder="Global" />
          <datalist id="project-names">{projects.map((p) => <option key={p.id} value={p.name} />)}</datalist>
        </label>
        <label className="check"><input type="checkbox" name="pinned" /> Pin</label>
        <button className="primary" disabled={busy}>Save</button>
      </div>
    </form>
  );
}

function MemoryRow({ m, owner, projects, act }: { m: Memory; owner: boolean; projects: Project[]; act: (fn: () => Promise<unknown>, ok: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const deleted = Boolean(m.deleted_at);
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const projectName = String(f.get('project') ?? '').trim();
    // The form stays open (with your text) if saving fails, e.g. when the text was refused.
    if (await act(() => api('PATCH', `/memories/${m.id}`, { text: String(f.get('text')), kind: String(f.get('kind')), project: projectName || null }), 'Saved.')) setEditing(false);
  };
  return (
    <li className={`memory${m.pinned ? ' pinned' : ''}`}>
      {editing ? (
        <form onSubmit={save} className="edit">
          <textarea name="text" defaultValue={m.text} required minLength={3} maxLength={2000} rows={3} aria-label="Memory text" />
          <div className="row">
            <select name="kind" defaultValue={m.kind} aria-label="Kind">{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select>
            <input name="project" list={`p-${m.id}`} defaultValue={m.project ?? ''} placeholder="Global" aria-label="Project" maxLength={80} />
            <datalist id={`p-${m.id}`}>{projects.map((p) => <option key={p.id} value={p.name} />)}</datalist>
            <button className="primary">Save</button>
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <div className="memory-main">
            <span className={`kind kind-${m.kind}`}>{KIND_LABEL[m.kind]}</span>
            {m.pinned && <span className="pin" title="Pinned: always first in a session">Pinned</span>}
            <p className="memory-text">{m.text}</p>
          </div>
          <div className="memory-meta">
            <span>{m.project ?? 'Global'}</span>
            <span>saved by {m.source}</span>
            <span title={new Date(m.updated_at).toLocaleString()}>{timeAgo(m.updated_at)}</span>
            {m.tags.length > 0 && <span>{m.tags.map((t) => `#${t}`).join(' ')}</span>}
          </div>
          {owner && (
            <div className="memory-actions">
              {deleted ? (
                <button onClick={() => void act(() => api('POST', `/memories/${m.id}/restore`), 'Restored.')}>Restore</button>
              ) : (
                <>
                  <button onClick={() => void act(() => api('PATCH', `/memories/${m.id}`, { pinned: !m.pinned }), m.pinned ? 'Unpinned.' : 'Pinned.')}>{m.pinned ? 'Unpin' : 'Pin'}</button>
                  <button onClick={() => setEditing(true)}>Edit</button>
                  <button className="danger" onClick={() => void act(() => api('DELETE', `/memories/${m.id}`), 'Moved to the bin. You can restore it for 30 days.')}>Delete</button>
                </>
              )}
            </div>
          )}
        </>
      )}
    </li>
  );
}
