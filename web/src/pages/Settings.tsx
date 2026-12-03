import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { useApi } from '../hooks';
import { useSession } from '../session';
import { Notice } from '../components/ui';
import { KINDS, type Project, type Status, type User } from '../types';

export function Settings() {
  const { user } = useSession();
  const status = useApi<Status>('/status');
  const s = status.data;
  const owner = user?.role === 'owner';
  return (
    <div className="page narrow">
      <h1>Settings</h1>
      <section className="card">
        <h2>Memory store</h2>
        <dl className="kv">
          <dt>Memories</dt><dd>{s?.memories ?? '…'}{s?.inBin ? ` (${s.inBin} in the bin)` : ''}</dd>
          <dt>Search</dt>
          <dd>
            {!s ? '…' : s.search.mode === 'hybrid'
              ? <>Keywords and meaning ({s.search.model}){s.search.waiting ? `, ${s.search.waiting} waiting to be indexed` : ''}</>
              : 'Keywords. Set EMBED_BASE_URL and EMBED_MODEL in .env to also search by meaning.'}
          </dd>
          <dt>Session context</dt><dd>up to {s?.contextBudget.toLocaleString('en-US')} characters per get_context</dd>
          <dt>Version</dt><dd>{s?.version}</dd>
        </dl>
        <p className="muted small">Settings live in .env so keys never pass through this page.</p>
      </section>
      <ImportExport owner={owner} />
      {owner && <Users />}
      <ChangePassword />
    </div>
  );
}

function ImportExport({ owner }: { owner: boolean }) {
  const projects = useApi<{ projects: Project[] }>('/projects');
  const [msg, setMsg] = useState<{ kind: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const report = (r: { saved: number; updated: number; unchanged: number; refused: { text: string; reason: string }[] }) => {
    const parts = [`${r.saved} saved`, r.updated ? `${r.updated} merged with similar memories` : '', r.unchanged ? `${r.unchanged} already there` : ''].filter(Boolean);
    const refused = r.refused.length ? ` ${r.refused.length} skipped: ${r.refused.slice(0, 3).map((x) => `"${x.text}" (${x.reason})`).join('; ')}` : '';
    setMsg({ kind: r.refused.length ? 'warning' : 'success', text: `Imported: ${parts.join(', ')}.${refused}` });
  };

  const importNotes = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setBusy(true);
    setMsg(null);
    try {
      report(await api('POST', '/import', { kind: 'notes', text: String(f.get('text')), memoryKind: String(f.get('kind')), project: String(f.get('project') ?? '').trim() || undefined }));
      form.reset();
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Something went wrong' });
    } finally {
      setBusy(false);
    }
  };

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        throw new ApiError(400, 'That file is not JSON. Choose a file exported from Omnibride.');
      }
      report(await api('POST', '/import', { kind: 'file', file: parsed }));
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Something went wrong' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>Import and export</h2>
      <div className="row">
        <a className="button" href="/api/export.json" download>Export JSON</a>
        <a className="button" href="/api/export.md" download>Export Markdown</a>
        {owner && (
          <label className="button file">
            Import JSON file
            <input type="file" accept="application/json,.json" onChange={(e) => void importFile(e.target.files?.[0])} disabled={busy} />
          </label>
        )}
      </div>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {owner && (
        <form onSubmit={importNotes}>
          <h3>Paste notes</h3>
          <p className="muted small">A CLAUDE.md, AGENTS.md, .cursorrules or any list: each bullet becomes one memory. Headings and code blocks are skipped; anything that looks like a secret is refused.</p>
          <textarea name="text" rows={6} required maxLength={200000} aria-label="Notes to import" placeholder={'- Use pnpm, not npm.\n- Keep pull requests small.'} />
          <div className="row">
            <label>As<select name="kind" defaultValue="instruction">{KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
            <label>
              Project
              <input name="project" list="import-projects" placeholder="Global" maxLength={80} />
              <datalist id="import-projects">{projects.data?.projects.map((p) => <option key={p.id} value={p.name} />)}</datalist>
            </label>
            <button className="primary" disabled={busy}>Import</button>
          </div>
        </form>
      )}
    </section>
  );
}

function Users() {
  const users = useApi<User[]>('/users');
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const add = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setMsg(null);
    try {
      await api('POST', '/users', { name: f.get('name'), email: f.get('email'), password: f.get('password'), role: f.get('role') });
      setMsg({ kind: 'success', text: 'User added. Give them their password in person or by phone.' });
      form.reset();
      void users.reload();
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not add the user' });
    }
  };
  return (
    <section className="card">
      <h2>People</h2>
      <ul className="people">
        {users.data?.map((u) => (
          <Person key={u.id} person={u} onChange={(text, kind) => { setMsg({ kind, text }); void users.reload(); }} />
        ))}
      </ul>
      <h3>Add a person</h3>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form className="grid-form" onSubmit={add}>
        <label>Name<input name="name" required /></label>
        <label>Email<input name="email" type="email" required /></label>
        <label>Temporary password<input name="password" type="password" minLength={10} required autoComplete="new-password" /></label>
        <label>Role
          <select name="role" defaultValue="reviewer">
            <option value="reviewer">Viewer (can read, cannot change)</option>
            <option value="owner">Owner (also changes settings)</option>
          </select>
        </label>
        <button className="primary">Add person</button>
      </form>
    </section>
  );
}

function Person({ person, onChange }: { person: User; onChange: (text: string, kind: 'success' | 'error') => void }) {
  const { user } = useSession();
  const [resetting, setResetting] = useState(false);
  const self = user?.id === person.id;
  const change = async (body: Record<string, unknown>, done: string) => {
    try {
      await api('PATCH', `/users/${person.id}`, body);
      onChange(done, 'success');
    } catch (e) {
      onChange(e instanceof ApiError ? e.message : 'Could not change this person', 'error');
    }
  };
  return (
    <li className="person">
      <div>
        <strong>{person.name}</strong> <span className="muted">{person.email} · {person.role}{person.disabled_at ? ' · access off' : ''}{self ? ' · you' : ''}</span>
      </div>
      {!self && (
        <div className="row-actions">
          <button className="link small" onClick={() => void change({ role: person.role === 'owner' ? 'reviewer' : 'owner' }, 'Role changed')}>
            Make {person.role === 'owner' ? 'viewer' : 'owner'}
          </button>
          <button className="link small" onClick={() => void change({ disabled: !person.disabled_at }, person.disabled_at ? 'Access turned back on' : 'Access turned off and signed out')}>
            {person.disabled_at ? 'Turn access on' : 'Turn access off'}
          </button>
          {!resetting && <button className="link small" onClick={() => setResetting(true)}>Set new password</button>}
        </div>
      )}
      {resetting && (
        <form
          className="row-actions"
          onSubmit={(e) => {
            e.preventDefault();
            const pw = String(new FormData(e.currentTarget).get('pw') ?? '');
            void change({ password: pw }, 'Password set. Give it to them in person or by phone.').then(() => setResetting(false));
          }}
        >
          <input name="pw" type="password" minLength={10} required placeholder="New password (10+ characters)" autoComplete="new-password" aria-label={`New password for ${person.name}`} />
          <button className="primary">Save</button>
          <button type="button" onClick={() => setResetting(false)}>Cancel</button>
        </form>
      )}
    </li>
  );
}

function ChangePassword() {
  const [msg, setMsg] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setMsg(null);
    try {
      await api('POST', '/me/password', { current: f.get('current'), next: f.get('next') });
      setMsg({ kind: 'success', text: 'Password changed. Other devices were signed out.' });
      form.reset();
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not change the password' });
    }
  };
  return (
    <section className="card">
      <h2>Your password</h2>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form className="grid-form" onSubmit={submit}>
        <label>Current password<input name="current" type="password" required autoComplete="current-password" /></label>
        <label>New password<input name="next" type="password" required minLength={10} autoComplete="new-password" /></label>
        <button>Change password</button>
      </form>
    </section>
  );
}
