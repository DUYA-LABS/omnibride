import { useState } from 'react';
import { timeAgo, useApi } from '../hooks';
import { Empty, Notice } from '../components/ui';
import type { Activity, Client } from '../types';

const ACTION: Record<string, string> = {
  remember: 'saved',
  'remember (updated similar)': 'updated a similar memory',
  'remember (already saved)': 'tried to save an existing memory',
  update: 'changed',
  forget: 'deleted',
  restore: 'restored',
  recall: 'searched',
  get_context: 'loaded context',
};

export function ActivityPage() {
  const [client, setClient] = useState('');
  const list = useApi<{ activity: Activity[] }>(`/activity${client ? `?client=${encodeURIComponent(client)}` : ''}`, { pollMs: 15_000 });
  const clients = useApi<{ clients: Client[] }>('/clients');
  const names = [...new Set([...(clients.data?.clients.map((c) => c.name) ?? []), ...(list.data?.activity.map((a) => a.client) ?? [])])].sort();

  return (
    <div className="page narrow">
      <div className="page-head">
        <div>
          <h1>Activity</h1>
          <p className="muted">Which tool read or changed which memories. Kept for 90 days.</p>
        </div>
        <select aria-label="Tool" value={client} onChange={(e) => setClient(e.target.value)}>
          <option value="">All tools</option>
          {names.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      {list.error && <Notice kind="error">{list.error}</Notice>}
      {list.data?.activity.length === 0 && <Empty title="Nothing yet">Activity appears here once a tool uses Omnibride.</Empty>}
      <ol className="activity">
        {list.data?.activity.map((a) => (
          <li key={a.id}>
            <span className="who">{a.client}</span> {ACTION[a.action] ?? a.action}
            {a.action === 'recall' && a.detail ? <> for <q>{a.detail}</q></> : null}
            {a.action === 'get_context' && a.detail ? <> for {a.detail === 'global' ? 'global memories' : <>project <strong>{a.detail}</strong></>}</> : null}
            {a.memory_ids.length > 0 && <span className="muted"> · {a.memory_ids.length === 1 ? `#${a.memory_ids[0]}` : `${a.memory_ids.length} memories`}</span>}
            <time className="muted small" dateTime={a.at} title={new Date(a.at).toLocaleString()}>{timeAgo(a.at)}</time>
          </li>
        ))}
      </ol>
    </div>
  );
}
