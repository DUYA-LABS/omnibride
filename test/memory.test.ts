import { describe, it, expect } from 'vitest';
import { findSecret } from '../src/memory/secrets.js';
import { MemoryRefused, embedJob, forget, ftsQuery, getContext, purge, recall, remember, resolveProject, restore, updateMemory } from '../src/memory/store.js';
import { fakeEmbedder, me, testStore } from './helpers.js';

describe('secret guard', () => {
  it.each([
    ['my key is sk-proj-abcdefghijklmnopqrstuvwxyz123456', 'API key'],
    ['nvapi-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', 'NVIDIA'],
    ['token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB', 'GitHub'],
    ['AKIAIOSFODNN7EXAMPLE is the access key', 'AWS'],
    ['-----BEGIN OPENSSH PRIVATE KEY-----', 'private key'],
    ['db at postgres://admin:hunter22@db.internal:5432/app', 'password'],
    ['set PASSWORD=Sup3rS3cret! in the env', 'password'],
    ['use eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'JWT'],
    ['the value is Xk9mP2qR7vL4nT8wZ3bY6cF1hJ5dG0sA', 'random token'],
    ['DB_PASSWORD=SuperSecret123', 'password'],
    ['POSTGRES_PASSWORD=hunter2hunter2', 'password'],
    ['JWT_SECRET=mysecretvalue99', 'password'],
    ['MY_SERVICE_API_KEY=abcd1234efgh', 'password'],
    ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'password'],
    ['token: 9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddcc', 'password'],
    ['gitlab glpat-AbCdEfGhIjKlMnOpQrStUv', 'gitlab'],
    ['curl -H "Authorization: Bearer abcDEF123ghiJKL456mnoPQR789"', 'bearer'],
  ])('refuses %s', (text, what) => {
    expect(findSecret(text)?.toLowerCase()).toContain(what.toLowerCase().split(' ')[0]);
  });

  it.each([
    'This repo uses pnpm, not npm.',
    'Docs live at https://example.com/docs/getting-started and the API at /api/v2/orders.',
    'The fix landed in commit 3f9a2b7c1d4e5f60718293a4b5c6d7e8f9a0b1c2.',
    'Store passwords hashed with scrypt, never in plain text.',
    'The config file is C:/Users/dev/projects/acme-shop/.env.example',
    'Use the environment variable STRIPE_SECRET_KEY for the key; never hard-code it.',
    'The config type has api_key: string and timeout: number',
    'Read the key with api_key = os.environ["OPENAI_API_KEY"], never hard-code it',
    'password: required, min 10 characters',
    'Set secret: process.env.SESSION_SECRET in the Hono app',
    'pwd: /home/me/code',
    'The hook is useInfiniteDashboardQueryV2WithPagination.',
    'Rename ProcessPaymentWebhookHandlerForStripeV2Events2024 to something shorter.',
    'Cache keys look like tenantId:userId:ReportType2024QuarterlySummaryV3',
    'Set DATABASE_URL= in compose; the token field is <your token here>.',
  ])('allows ordinary text: %s', (text) => {
    expect(findSecret(text)).toBeNull();
  });
});

describe('remember', () => {
  it('saves, then recognises the same memory instead of duplicating it', async () => {
    const s = testStore();
    const a = await remember(s, { newProject: true, text: 'This repo uses pnpm, not npm.', kind: 'instruction', project: 'shop' }, me);
    expect(a.status).toBe('saved');
    expect(a.memory).toMatchObject({ kind: 'instruction', project: 'shop', source: 'test-tool' });
    const b = await remember(s, { newProject: true, text: 'this repo uses pnpm, not npm', kind: 'instruction', project: 'shop' }, me);
    expect(b.status).toBe('updated');
    const c = await remember(s, { newProject: true, text: 'this repo uses pnpm, not npm', kind: 'instruction', project: 'shop' }, me);
    expect(c.status).toBe('unchanged');
    expect((s.db.prepare('select count(*) n from memories').get() as { n: number }).n).toBe(1); // only case and punctuation changed: nothing binned
  });

  it('updates a near-duplicate (almost the same words) and reports what it replaced', async () => {
    const s = testStore();
    await remember(s, { newProject: true, text: 'Run the test suite with pnpm test before every commit' }, me);
    const r = await remember(s, { newProject: true, text: 'Run the test suite with pnpm test before every single commit' }, me);
    expect(r.status).toBe('updated');
    expect(r.replaced).toBe('Run the test suite with pnpm test before every commit');
  });

  it('keeps the same text in different projects as separate memories', async () => {
    const s = testStore();
    await remember(s, { newProject: true, text: 'Deploys go out on Tuesdays.', project: 'a' }, me);
    const r = await remember(s, { newProject: true, text: 'Deploys go out on Tuesdays.', project: 'b' }, me);
    expect(r.status).toBe('saved');
  });

  it('refuses secrets, read-only tools, and too-short text', async () => {
    const s = testStore();
    await expect(remember(s, { newProject: true, text: 'OpenAI key: sk-abcdefghijklmnopqrstuvwxyz0123' }, me)).rejects.toThrow(MemoryRefused);
    await expect(remember(s, { newProject: true, text: 'note', tags: ['AKIAIOSFODNN7EXAMPLE'] }, me)).rejects.toThrow(/AWS/);
    await expect(remember(s, { newProject: true, text: 'Uses tabs.' }, { name: 'reader', canWrite: false })).rejects.toThrow(/read-only/);
    await expect(remember(s, { newProject: true, text: 'ab' }, me)).rejects.toThrow();
    expect((s.db.prepare('select count(*) n from memories').get() as { n: number }).n).toBe(0);
  });

  it('with embeddings, a memory with the same meaning in other words is not duplicated', async () => {
    const s = testStore({ embedder: fakeEmbedder({ yarn: 'pkg', pnpm: 'pkg', npm: 'pkg', manager: 'pkg', package: 'pkg', uses: 'use', use: 'use', we: 'use' }) });
    await remember(s, { newProject: true, text: 'We use pnpm' }, me);
    const r = await remember(s, { newProject: true, text: 'uses yarn' }, me);
    expect(r.status).toBe('updated');
  });

  it('saves even when the embedding service is down, and embeds it later', async () => {
    let down = true;
    const emb = fakeEmbedder({}, { fail: () => down });
    const s = testStore({ embedder: emb });
    const r = await remember(s, { newProject: true, text: 'Prices are stored in integer cents.' }, me);
    expect(r.status).toBe('saved');
    expect(s.db.prepare("select type, payload from jobs").get()).toEqual({ type: 'embed', payload: JSON.stringify({ memoryId: r.memory.id }) });
    down = false;
    await embedJob(s, r.memory.id);
    expect(s.db.prepare('select embed_model from memories where id = ?').get(r.memory.id)).toEqual({ embed_model: 'fake-embed' });
  });
});

describe('recall', () => {
  async function seeded() {
    const s = testStore();
    await remember(s, { newProject: true, text: 'Prices are stored as integer cents.', kind: 'decision', project: 'shop' }, me);
    await remember(s, { newProject: true, text: 'Billing uses goose for migrations.', kind: 'fact', project: 'billing' }, me);
    await remember(s, { newProject: true, text: 'Prefers short pull request descriptions.', kind: 'preference' }, me);
    s.db.prepare("insert into project_roots (project_id, path) select id, 'c:/code/shop' from projects where name = 'shop'").run();
    s.db.prepare("insert into project_roots (project_id, path) select id, 'c:/code/shop/packages/billing' from projects where name = 'billing'").run();
    return s;
  }

  it('finds memories in the project and global, never in another project', async () => {
    const s = await seeded();
    const r = await recall(s, { query: 'how are prices stored, and pull request style, and migrations', project: 'shop' }, me);
    expect(r.memories.map((m) => m.text).sort()).toEqual(['Prefers short pull request descriptions.', 'Prices are stored as integer cents.']);
  });

  it('maps a working directory to the project with the longest matching folder', async () => {
    const s = await seeded();
    expect(resolveProject(s.db, { cwd: 'C:\\Code\\Shop\\src' })?.name).toBe('shop');
    expect(resolveProject(s.db, { cwd: 'c:/code/shop/packages/billing/cmd' })?.name).toBe('billing');
    expect(resolveProject(s.db, { cwd: 'c:/code/shopping' })).toBeNull();
    const r = await recall(s, { query: 'migrations', cwd: 'c:/code/shop/packages/billing' }, me);
    expect(r.memories[0]!.text).toContain('goose');
  });

  it('treats search text as words, never as search syntax', async () => {
    const s = await seeded();
    expect(ftsQuery('prices" OR text:* NEAR(') ).toBe('"prices" OR "or" OR "text" OR "near"');
    await expect(recall(s, { query: '") AND * NOT (' }, me)).resolves.toBeTruthy();
    await expect(recall(s, { query: 'x', project: 'nope' }, me)).rejects.toThrow(/no project called/);
  });

  it('with embeddings, finds a memory by meaning when no word matches', async () => {
    const s = testStore({ embedder: fakeEmbedder({ money: 'cash', cents: 'cash', prices: 'cash', amounts: 'cash' }) });
    await remember(s, { newProject: true, text: 'Prices are stored as integer cents.' }, me);
    await remember(s, { newProject: true, text: 'Deploys go out on Tuesdays.' }, me);
    const r = await recall(s, { query: 'money amounts' }, me);
    expect(r.mode).toBe('hybrid');
    expect(r.memories[0]!.text).toContain('cents');
  });

  it('records which tool read which memories', async () => {
    const s = await seeded();
    await recall(s, { query: 'prices', project: 'shop' }, { name: 'cursor', canWrite: true });
    const a = s.db.prepare("select client, action, detail from activity where action = 'recall'").get();
    expect(a).toEqual({ client: 'cursor', action: 'recall', detail: 'prices' });
  });
});

describe('get_context', () => {
  it('puts pinned and instructions first, project before global, and stays within the budget', async () => {
    const s = testStore({ contextBudget: 1000 });
    await remember(s, { newProject: true, text: 'A global note about lunch orders.', kind: 'note' }, me);
    await remember(s, { newProject: true, text: 'Prefers tabs over spaces.', kind: 'preference' }, me);
    await remember(s, { newProject: true, text: 'Use pnpm in this repo.', kind: 'instruction', project: 'shop' }, me);
    await remember(s, { newProject: true, text: 'Never deploy on Fridays.', kind: 'note', pinned: true }, me);
    for (let i = 0; i < 20; i++) await remember(s, { newProject: true, text: `Fact number ${i}: ${'detail '.repeat(10)}${i}`, kind: 'fact', project: 'shop' }, me);
    const r = getContext(s, { project: 'shop' }, me);
    expect(r.memories.slice(0, 3).map((m) => m.text)).toEqual(['Never deploy on Fridays.', 'Use pnpm in this repo.', 'Prefers tabs over spaces.']);
    const size = r.memories.reduce((n, m) => n + m.text.length + 60, 0);
    expect(size).toBeLessThanOrEqual(1000);
    expect(r.omitted).toBeGreaterThan(0);
    expect(r.memories.length + r.omitted).toBe(24);
  });
});

describe('changing and deleting', () => {
  it('updates, refuses a secret in an update, deletes to the bin, restores, and purges after 30 days', async () => {
    const s = testStore();
    const { memory } = await remember(s, { newProject: true, text: 'Uses Node 20.' }, me);
    expect((await updateMemory(s, memory.id, { text: 'Uses Node 22.', pinned: true }, me)).pinned).toBe(true);
    await expect(updateMemory(s, memory.id, { text: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789AB' }, me)).rejects.toThrow(/GitHub/);
    forget(s.db, memory.id, me);
    expect((await recall(s, { query: 'node' }, me)).memories).toEqual([]);
    expect(() => forget(s.db, memory.id, me)).toThrow(/no memory/);
    restore(s.db, memory.id, me);
    expect((await recall(s, { query: 'node' }, me)).memories).toHaveLength(1);
    forget(s.db, memory.id, me);
    s.db.prepare("update memories set deleted_at = '2000-01-01T00:00:00.000Z'").run();
    expect(purge(s.db).memories).toBe(1);
    expect((await recall(s, { query: 'node' }, me)).memories).toEqual([]);
  });
});

describe('replacing a similar memory', () => {
  it('keeps the older wording in the bin, so a wrong merge can be undone', async () => {
    const s = testStore({ embedder: fakeEmbedder({ tuesdays: 'day', thursdays: 'day' }) });
    const first = await remember(s, { newProject: true, text: 'Deploys go out on Tuesdays.' }, me);
    const second = await remember(s, { newProject: true, text: 'Deploys go out on Thursdays.' }, me);
    expect(second).toMatchObject({ status: 'updated', replaced: 'Deploys go out on Tuesdays.' });
    expect(second.memory.id).toBe(first.memory.id);
    const binned = s.db.prepare('select text, deleted_at from memories where deleted_at is not null').all() as { text: string }[];
    expect(binned.map((b) => b.text)).toEqual(['Deploys go out on Tuesdays.']);
  });
});

describe('secret guard edge cases', () => {
  it.each(['password=hunter22x', 'pwd=HUNTER22X', 'DB_PASS: correcthorsebattery', 'secret = MYSECRETVALUE'])('refuses a plain-looking real value: %s', (t) => {
    expect(findSecret(t)).not.toBeNull();
  });

  it('stays fast on long adversarial input', () => {
    const start = Date.now();
    findSecret('a_'.repeat(50_000));
    findSecret(`${'token'.repeat(2000)}=`);
    expect(Date.now() - start).toBeLessThan(500);
  });
});

describe('secret guard: nothing hides behind other text', () => {
  it.each([
    'env: DB_PASSWORD=SuperSecret123',
    'config.settings.db: password=hunter22x',
    `${' '.repeat(7000)}DB_PASSWORD=SuperSecret123`,
  ])('refuses %s', (t) => {
    expect(findSecret(t)).not.toBeNull();
  });
});
