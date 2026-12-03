// Real stdio session: starts "omnibride stdio" the way an AI tool does and uses every tool.
// Usage: node test/e2e/stdio.mjs <settings .env>   (point it at a demo install: npm run demo first)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';

const envFile = process.argv[2];
if (!envFile) throw new Error('Pass the settings file of a demo install');
const cli = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));
const home = process.platform === 'win32' ? 'C:\\Users\\demo\\code' : '/home/demo/code';

const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const text = (r) => r.content.map((c) => c.text).join('\n');
// KEYWORD_ONLY=1: the install has no embedding service, so the two meaning-based checks are skipped.
const keywordOnly = process.env.KEYWORD_ONLY === '1';
const meaning = (name, ok, detail) => (keywordOnly ? console.log(`SKIP  ${name}  (no embeddings)`) : check(name, ok, detail));

const transport = new StdioClientTransport({ command: process.execPath, args: ['--disable-warning=ExperimentalWarning', cli, 'stdio', '--env', envFile, '--client', 'e2e-stdio'], stderr: 'pipe' });
let stderr = '';
transport.stderr?.on('data', (d) => (stderr += d));
const client = new Client({ name: 'e2e', version: '1' });
const t0 = Date.now();
await client.connect(transport);
check('connects over stdio', true, `${Date.now() - t0} ms`);
check('server explains how to use it', /get_context/.test(client.getInstructions() ?? ''));

const ctx = text(await client.callTool({ name: 'get_context', arguments: { cwd: `${home}\\acme-shop\\src\\checkout`.replace(/\\/g, process.platform === 'win32' ? '\\' : '/') } }));
check('get_context maps a folder inside the project to acme-shop', ctx.includes('Project: acme-shop'));
check('pinned memories come first', ctx.indexOf('Never run database migrations') < ctx.indexOf('integer cents'));
check('other projects stay out', !ctx.includes('goose'));

const byMeaning = text(await client.callTool({ name: 'recall', arguments: { query: 'how should I represent money amounts?', project: 'acme-shop' } }));
meaning('recall finds by meaning (no shared keyword with "integer cents")', byMeaning.split('\n').slice(2, 4).join(' ').includes('integer cents'), byMeaning.split('\n')[2]?.slice(0, 90));

const saved = text(await client.callTool({ name: 'remember', arguments: { text: 'The staging site is at staging.acme-shop.test and resets every night.', kind: 'fact', project: 'acme-shop' } }));
check('remember saves a new memory', /^Saved as #\d+/.test(saved), saved);
const para = text(await client.callTool({ name: 'remember', arguments: { text: 'In this repository we use pnpm instead of npm; run pnpm test before you commit.', kind: 'instruction', project: 'acme-shop' } }));
meaning('a paraphrase of an existing memory updates it instead of duplicating', para.startsWith('Updated similar memory'), para.slice(0, 120));

const secret = await client.callTool({ name: 'remember', arguments: { text: 'Stripe live key is sk_live_51HxAbCdEfGhIjKlMnOpQrStUv' } });
check('a secret is refused', secret.isError === true && /never stores secrets/.test(text(secret)));

const projects = text(await client.callTool({ name: 'list_projects', arguments: {} }));
check('list_projects shows both projects with folders', projects.includes('acme-shop') && projects.includes('billing-api') && projects.includes('folders'));

await client.close();
check('no errors on stderr', !/Error|error/.test(stderr), stderr.slice(0, 200));
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
process.exit(results.every(Boolean) ? 0 : 1);
