import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { useApi } from '../hooks';
import { useSession } from '../session';
import { Empty, Notice } from '../components/ui';
import type { Project } from '../types';

const lines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export function Projects() {
  const { user } = useSession();
  const owner = user?.role === 'owner';
  const list = useApi<{ projects: Project[] }>('/projects');
  const [msg, setMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg({ kind: 'success', text: ok });
      await list.reload();
      return true;
    } catch (e) {
      setMsg({ kind: 'error', text: e instanceof ApiError ? e.message : 'Something went wrong' });
      return false;
    }
  };

  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    if (await act(() => api('POST', '/projects', { name: String(f.get('name')), roots: lines(String(f.get('roots'))) }), 'Project added.')) form.reset();
  };

  return (
    <div className="page narrow">
      <h1>Projects</h1>
      <p className="muted">
        Memories belong to a project or are global. Add the folders where a project lives: when a tool works in one of
        them, it gets that project's memories plus the global ones.
      </p>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {list.error && <Notice kind="error">{list.error}</Notice>}

      {owner && (
        <form className="card" onSubmit={create}>
          <h2>Add a project</h2>
          <label>Name<input name="name" required maxLength={80} placeholder="acme-shop" /></label>
          <label>
            Folders <span className="muted">(one per line, optional)</span>
            <textarea name="roots" rows={2} placeholder={'C:\\code\\acme-shop\n/home/me/code/acme-shop'} />
          </label>
          <button className="primary">Add project</button>
        </form>
      )}

      {list.data?.projects.length === 0 && <Empty title="No projects yet">A tool that saves a memory with a project name creates it automatically.</Empty>}
      <ul className="projects">
        {list.data?.projects.map((p) => <ProjectRow key={p.id} p={p} owner={owner} act={act} />)}
      </ul>
    </div>
  );
}

function ProjectRow({ p, owner, act }: { p: Project; owner: boolean; act: (fn: () => Promise<unknown>, ok: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (await act(() => api('PATCH', `/projects/${p.id}`, { name: String(f.get('name')), roots: lines(String(f.get('roots'))) }), 'Saved.')) setEditing(false);
  };
  if (editing) {
    return (
      <li className="card">
        <form onSubmit={save}>
          <label>Name<input name="name" defaultValue={p.name} required maxLength={80} /></label>
          <label>Folders<textarea name="roots" rows={3} defaultValue={p.roots.join('\n')} /></label>
          <div className="row">
            <button className="primary">Save</button>
            <button type="button" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li className="card project">
      <div className="project-head">
        <h2>{p.name}</h2>
        <span className="muted">{p.memories} {p.memories === 1 ? 'memory' : 'memories'}</span>
      </div>
      {p.roots.length ? <ul className="roots">{p.roots.map((r) => <li key={r}><code>{r}</code></li>)}</ul> : <p className="muted small">No folders: tools reach it by name only.</p>}
      {owner && !confirming && (
        <div className="row">
          <button onClick={() => setEditing(true)}>Edit</button>
          <button className="danger" onClick={() => setConfirming(true)}>Delete</button>
        </div>
      )}
      {owner && confirming && (
        <div className="confirm" role="group" aria-label={`Delete ${p.name}`}>
          <p>Delete <strong>{p.name}</strong>? Its memories can become global (every tool in every project will then see them), or be erased permanently.</p>
          <div className="row">
            <button onClick={() => void act(() => api('DELETE', `/projects/${p.id}`), 'Project deleted; its memories are now global.')}>Delete, make memories global</button>
            <button className="danger" onClick={() => void act(() => api('DELETE', `/projects/${p.id}?memories=delete`), 'Project and its memories deleted.')}>Erase its memories too</button>
            <button onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
    </li>
  );
}
