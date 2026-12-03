import { useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { timeAgo, useApi } from '../hooks';
import { useSession } from '../session';
import { Notice } from '../components/ui';
import type { Client, Status } from '../types';

type Tool = { id: string; label: string; where: string; stdio: (cmd: string, args: string[]) => string; http?: (url: string, token: string) => string };

const json = (o: unknown) => JSON.stringify(o, null, 2);
const shellArg = (s: string) => (/[\s"'$`\\]/.test(s) ? `"${s.replace(/(["$`\\])/g, '\\$1')}"` : s);
const tomlArgs = (a: string[]) => `[${a.map((x) => `'${x}'`).join(', ')}]`;

const TOOLS: Tool[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    where: 'Run once in a terminal (applies to every project):',
    stdio: (c, a) => `claude mcp add --scope user omnibride -- ${[c, ...a, '--client', 'claude-code'].map(shellArg).join(' ')}`,
    http: (url, t) => `claude mcp add --scope user --transport http omnibride ${url} --header "Authorization: Bearer ${t}"`,
  },
  {
    id: 'cursor',
    label: 'Cursor',
    where: 'Add to ~/.cursor/mcp.json:',
    stdio: (c, a) => json({ mcpServers: { omnibride: { command: c, args: [...a, '--client', 'cursor'] } } }),
    http: (url, t) => json({ mcpServers: { omnibride: { url, headers: { Authorization: `Bearer ${t}` } } } }),
  },
  {
    id: 'codex',
    label: 'Codex',
    where: 'Add to ~/.codex/config.toml:',
    stdio: (c, a) => `[mcp_servers.omnibride]\ncommand = '${c}'\nargs = ${tomlArgs([...a, '--client', 'codex'])}`,
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    where: 'Add to claude_desktop_config.json (Settings → Developer → Edit config), then restart Claude Desktop:',
    stdio: (c, a) => json({ mcpServers: { omnibride: { command: c, args: [...a, '--client', 'claude-desktop'] } } }),
  },
  {
    id: 'vscode',
    label: 'VS Code',
    where: 'Add to .vscode/mcp.json (or your user MCP settings):',
    stdio: (c, a) => json({ servers: { omnibride: { type: 'stdio', command: c, args: [...a, '--client', 'vscode'] } } }),
    http: (url, t) => json({ servers: { omnibride: { type: 'http', url, headers: { Authorization: `Bearer ${t}` } } } }),
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    where: 'Add to ~/.codeium/windsurf/mcp_config.json:',
    stdio: (c, a) => json({ mcpServers: { omnibride: { command: c, args: [...a, '--client', 'windsurf'] } } }),
  },
];

function Snippet({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="snippet">
      <pre><code>{text}</code></pre>
      <button
        className="copy"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

export function Connect() {
  const { user } = useSession();
  const owner = user?.role === 'owner';
  const status = useApi<Status>('/status');
  const clients = useApi<{ clients: Client[] }>('/clients');
  const [tool, setTool] = useState(TOOLS[0]!.id);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [msg, setMsg] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [revoking, setRevoking] = useState<number | null>(null);
  const t = TOOLS.find((x) => x.id === tool)!;
  const s = status.data;

  const createToken = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setMsg(null);
    try {
      const name = String(f.get('name')).trim();
      const r = await api<{ token: string }>('POST', '/clients', { name, canWrite: f.get('readonly') !== 'on' });
      setCreated({ name, token: r.token });
      form.reset();
      await clients.reload();
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Something went wrong' });
    }
  };

  const revoke = async (id: number) => {
    try {
      await api('POST', `/clients/${id}/revoke`);
      setMsg({ kind: 'success', text: 'Revoked. That token no longer works.' });
      setRevoking(null);
      await clients.reload();
    } catch (err) {
      setMsg({ kind: 'error', text: err instanceof ApiError ? err.message : 'Something went wrong' });
    }
  };

  return (
    <div className="page narrow">
      <h1>Connect a tool</h1>
      <p className="muted">Each AI tool connects once. After that it loads your memories at the start of a task and saves what it learns.</p>

      <div className="tabs" role="tablist" aria-label="Tool">
        {TOOLS.map((x) => (
          <button key={x.id} role="tab" aria-selected={x.id === tool} className={x.id === tool ? 'active' : ''} onClick={() => setTool(x.id)}>
            {x.label}
          </button>
        ))}
      </div>

      <section className="card">
        <h2>On this computer <span className="badge">recommended</span></h2>
        <p className="muted small">The tool starts Omnibride itself. No token needed: it runs as you and uses the same memories as this page{s ? <> (<code>{s.dataDir}</code>)</> : null}.</p>
        {s?.inDocker && <Notice kind="warning">Omnibride is running in Docker, so tools on your computer cannot start it directly. Use a token below instead.</Notice>}
        {s && <><p>{t.where}</p><Snippet text={t.stdio(s.stdio.command, s.stdio.args)} /></>}
      </section>

      <section className="card">
        <h2>Over HTTP with a token</h2>
        <p className="muted small">
          For tools on another machine, in a container, or that only accept a URL. Each tool gets its own token, so you can see what it did and revoke it alone.
          {!t.http && ` ${t.label} is set up with the command above.`}
        </p>
        {owner && (
          <form className="row" onSubmit={createToken}>
            <label>Tool name<input name="name" required maxLength={60} defaultValue={t.label} key={t.id} /></label>
            <label className="check"><input type="checkbox" name="readonly" /> Read-only</label>
            <button className="primary">Create token</button>
          </form>
        )}
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        {created && s && (
          <div className="token-box">
            <Notice kind="success">Token for {created.name}. Copy it now: it is shown only once.</Notice>
            <Snippet text={created.token} />
            {t.http ? <><p>{t.where}</p><Snippet text={t.http(s.mcpUrl, created.token)} /></> : <p className="muted small">MCP address: <code>{s.mcpUrl}</code>, header <code>Authorization: Bearer &lt;token&gt;</code>.</p>}
          </div>
        )}
      </section>

      <section className="card">
        <h2>Connected with tokens</h2>
        {clients.data?.clients.length === 0 && <p className="muted">None yet.</p>}
        <ul className="clients">
          {clients.data?.clients.map((c) => (
            <li key={c.id} className={c.revoked_at ? 'revoked' : ''}>
              <div>
                <strong>{c.name}</strong> <span className="muted">{c.can_write ? 'read and write' : 'read-only'}</span>
                <div className="muted small">{c.revoked_at ? `revoked ${timeAgo(c.revoked_at)}` : c.last_seen_at ? `last used ${timeAgo(c.last_seen_at)}` : 'not used yet'}</div>
              </div>
              {owner && !c.revoked_at && (revoking === c.id ? (
                <div className="row">
                  <button className="danger" onClick={() => void revoke(c.id)}>Revoke now</button>
                  <button onClick={() => setRevoking(null)}>Cancel</button>
                </div>
              ) : (
                <button onClick={() => setRevoking(c.id)}>Revoke</button>
              ))}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Check it works</h2>
        <p>Open your tool and ask: <em>"What do you remember about this project?"</em> It should call Omnibride's <code>get_context</code>. Then tell it something to remember and look for it on the Memories page.</p>
      </section>
    </div>
  );
}
