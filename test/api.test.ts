import { describe, it, expect } from 'vitest';
import { splitNotes } from '../src/routes/memories.js';
import { testApp, testConfig, withOwner } from './helpers.js';
import { loadConfig } from '../src/config.js';

const json = async <T = Record<string, unknown>>(r: Response) => (await r.json()) as T;

describe('memories API', () => {
  it('needs sign-in, and only the owner may change things', async () => {
    const t = testApp();
    expect((await t.call('GET', '/api/memories')).status).toBe(401);
    await withOwner(t);
    expect((await t.call('POST', '/api/memories', { text: 'Uses tabs.' })).status).toBe(201);
    await t.call('POST', '/api/users', { email: 'viewer@example.com', name: 'Viewer', password: 'another long password', role: 'reviewer' });
    await t.call('POST', '/api/logout');
    await t.call('POST', '/api/login', { email: 'viewer@example.com', password: 'another long password' });
    expect((await t.call('GET', '/api/memories')).status).toBe(200);
    expect((await t.call('POST', '/api/memories', { text: 'Uses spaces.' })).status).toBe(403);
  });

  it('lists with search and filters, edits, deletes to the bin and restores', async () => {
    const t = await withOwner(testApp());
    await t.call('POST', '/api/memories', { text: 'Prices are integer cents.', kind: 'decision', project: 'shop' });
    await t.call('POST', '/api/memories', { text: 'Prefers short PRs.', kind: 'preference' });
    expect((await json<{ total: number }>(await t.call('GET', '/api/memories?q=cents'))).total).toBe(1);
    expect((await json<{ total: number }>(await t.call('GET', '/api/memories?project=global'))).total).toBe(1);
    expect((await json<{ total: number }>(await t.call('GET', '/api/memories?kind=decision'))).total).toBe(1);
    expect((await json<{ total: number }>(await t.call('GET', '/api/memories?q=%22%29%20OR'))).total).toBe(0);
    const edited = await t.call('PATCH', '/api/memories/1', { pinned: true, project: null });
    expect(await json(edited)).toMatchObject({ pinned: true, project: null, source: 'web (Owner)' });
    expect((await t.call('DELETE', '/api/memories/1')).status).toBe(200);
    expect((await json<{ total: number }>(await t.call('GET', '/api/memories?deleted=1'))).total).toBe(1);
    expect((await t.call('POST', '/api/memories/1/restore')).status).toBe(200);
    expect((await t.call('PATCH', '/api/memories/1', { text: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB' })).status).toBe(422);
  });
});

describe('projects', () => {
  it('a folder belongs to one project; deleting a project keeps its memories as global', async () => {
    const t = await withOwner(testApp());
    expect((await t.call('POST', '/api/projects', { name: 'shop', roots: ['C:\\Code\\Shop\\'] })).status).toBe(201);
    expect((await t.call('POST', '/api/projects', { name: 'other', roots: ['c:/code/shop'] })).status).toBe(409);
    const { projects } = await json<{ projects: { id: number; roots: string[] }[] }>(await t.call('GET', '/api/projects'));
    expect(projects[0]!.roots).toEqual(['c:/code/shop']);
    await t.call('POST', '/api/memories', { text: 'Shop uses pnpm.', project: 'shop' });
    expect((await t.call('DELETE', `/api/projects/${projects[0]!.id}`)).status).toBe(200);
    const list = await json<{ memories: { project: string | null }[] }>(await t.call('GET', '/api/memories'));
    expect(list.memories[0]!.project).toBeNull();
  });
});

describe('import and export', () => {
  it('splits pasted notes into one memory per bullet, skipping headings and code', () => {
    const md = ['# Rules', '', '- Use pnpm, not npm.', '- Write tests first', '  for every bug fix.', '', '```', '- not this', '```', '1. Keep PRs small.', '* **Never** commit .env files.'].join('\n');
    expect(splitNotes(md)).toEqual(['Use pnpm, not npm.', 'Write tests first for every bug fix.', 'Keep PRs small.', 'Never commit .env files.']);
    expect(splitNotes('First paragraph here.\n\n# Heading\n\nSecond one.')).toEqual(['First paragraph here.', 'Second one.']);
  });

  it('imports a CLAUDE.md, refusing the line with a secret, and exports a file that imports back', async () => {
    const t = await withOwner(testApp());
    const r = await t.call('POST', '/api/import', { kind: 'notes', text: '- Use pnpm.\n- Deploy key: sk-abcdefghijklmnopqrstuvwxyz0123\n- Use pnpm.', project: 'shop' });
    const out = await json<{ saved: number; unchanged: number; refused: { reason: string }[] }>(r);
    expect(out).toMatchObject({ saved: 1, unchanged: 1 });
    expect(out.refused).toHaveLength(1);
    await t.call('POST', '/api/projects', { name: 'billing', roots: ['/srv/billing'] });
    const file = await json(await t.call('GET', '/api/export.json'));
    const md = await (await t.call('GET', '/api/export.md')).text();
    expect(md).toContain('## shop');

    const fresh = await withOwner(testApp());
    const back = await json<{ saved: number }>(await fresh.call('POST', '/api/import', { kind: 'file', file }));
    expect(back.saved).toBe(1);
    const { projects } = await json<{ projects: { name: string; roots: string[] }[] }>(await fresh.call('GET', '/api/projects'));
    expect(projects.find((p) => p.name === 'billing')!.roots).toEqual(['/srv/billing']);
    expect((await fresh.call('POST', '/api/import', { kind: 'file', file: { hello: 1 } })).status).toBe(400);
  });
});

describe('status', () => {
  it('reports the search mode and the MCP address, without keys', async () => {
    const t = await withOwner(testApp());
    expect(await json(await t.call('GET', '/api/status'))).toMatchObject({ memories: 0, search: { mode: 'keyword' }, mcpUrl: 'http://localhost:3930/mcp' });
  });
});

describe('DNS rebinding and password spraying', () => {
  it('refuses requests addressed to an unknown host name, even with a matching Origin, so a fresh install cannot be taken over', async () => {
    const t = testApp();
    const r = await t.app.request('http://evil.example:3930/api/setup', {
      method: 'POST',
      headers: { host: 'evil.example:3930', origin: 'http://evil.example:3930', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'x@evil.example', name: 'X', password: 'correct horse battery' }),
    });
    expect(r.status).toBe(421);
    expect((t.db.prepare('select count(*) n from users').get() as { n: number }).n).toBe(0);
    const mcp = await t.app.request('http://evil.example:3930/mcp', { method: 'POST', headers: { host: 'evil.example:3930' }, body: '{}' });
    expect(mcp.status).toBe(421);
  });

  it('accepts localhost, IP addresses, and names in ALLOWED_HOSTS or PUBLIC_URL', async () => {
    const t = testApp({ config: testConfig({ allowedHosts: ['memory.lan'] }) });
    for (const host of ['localhost:3930', '127.0.0.1:3930', '[::1]:3930', '192.168.1.20:3930', 'memory.lan']) {
      expect((await t.app.request(`http://${host}/api/health`, { headers: { host } })).status, host).toBe(200);
    }
    expect(loadConfig({ PUBLIC_URL: 'https://mem.example.com/' }).allowedHosts).toEqual(['mem.example.com']);
    expect(() => loadConfig({ PUBLIC_URL: 'not a url' })).toThrow(/PUBLIC_URL/);
  });

  it('limits failed sign-ins from one address across many emails', async () => {
    const t = await withOwner(testApp());
    await t.call('POST', '/api/logout');
    t.setCookie('');
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await t.call('POST', '/api/login', { email: `user${i}@example.com`, password: 'wrong password here' })).status;
    expect(last).toBe(429);
  });
});

describe('client address behind a proxy', () => {
  it('uses the proxy-added X-Forwarded-For entry only when TRUST_PROXY is on', async () => {
    const tries = async (trustProxy: boolean) => {
      const t = await withOwner(testApp({ config: testConfig({ trustProxy }) }));
      await t.call('POST', '/api/logout');
      t.setCookie('');
      for (let i = 0; i < 11; i++) {
        // Each visitor behind the proxy has its own address; a forged first entry must be ignored.
        await t.call('POST', '/api/login', { email: `user${i}@example.com`, password: 'wrong password here' }, { 'x-forwarded-for': `6.6.6.6, 203.0.113.${i}` });
      }
      return (await t.call('POST', '/api/login', { email: 'owner@example.com', password: 'correct horse battery' }, { 'x-forwarded-for': '6.6.6.6, 203.0.113.99' })).status;
    };
    expect(await tries(true)).toBe(200);
    expect(await tries(false)).toBe(429);
  });
});

describe('first-run setup code', () => {
  it('creating the owner from another computer needs the code printed in the log', async () => {
    const t = testApp({ setupCode: 'AB12CD34' });
    // app.request has no socket, so it counts as "another computer".
    expect(await (await t.call('GET', '/api/setup/status')).json()).toEqual({ needsOwner: true, needsCode: true });
    const owner = { email: 'owner@example.com', name: 'Owner', password: 'correct horse battery' };
    expect((await t.call('POST', '/api/setup', owner)).status).toBe(403);
    expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'WRONG000' })).status).toBe(403);
    expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'ab12cd34' })).status).toBe(201);
  });
});

describe('setup code hardening', () => {
  it('a local reverse proxy (forwarding headers, other Host) does not get the local exemption, and 10 wrong codes pause that address only', async () => {
    const t = testApp({ setupCode: 'ABCDEFGHJKMN' });
    const status = await (await t.call('GET', '/api/setup/status', undefined, { 'x-forwarded-for': '203.0.113.9' })).json();
    expect(status).toMatchObject({ needsCode: true });
    const owner = { email: 'owner@example.com', name: 'Owner', password: 'correct horse battery' };
    for (let i = 0; i < 10; i++) expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'WRONGWRONG00' })).status).toBe(403);
    expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'WRONGWRONG00' })).status).toBe(429);
    expect((await t.call('POST', '/api/setup', { ...owner, setupCode: 'ABCDEFGHJKMN' })).status).toBe(429); // this address is paused
    const other = testApp({ db: t.db, setupCode: 'ABCDEFGHJKMN' });
    // Another address (here: another app instance, so a fresh count) can still use the right code.
    expect((await other.call('POST', '/api/setup', { ...owner, setupCode: 'ABCDEFGHJKMN' })).status).toBe(201);
  });
});
