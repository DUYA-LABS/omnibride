// End-to-end journey in a real browser against a running Omnibride loaded with the demo (npm run demo).
// Usage: BASE_URL=http://localhost:3930 OB_PASSWORD=... node test/e2e/journey.mjs   (SHOTS_DIR=... saves screenshots)
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = process.env.BASE_URL ?? 'http://localhost:3930';
const PASSWORD = process.env.OB_PASSWORD;
if (!PASSWORD) throw new Error('Set OB_PASSWORD');
const CHROME = process.env.CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--lang=en-US'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: process.env.SHOTS_DIR ? 2 : 1, locale: 'en-US', permissions: ['clipboard-read', 'clipboard-write'] });
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && !/status of 40[19]|status of 422/.test(m.text()) && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(e.message));
const shot = async (name) => process.env.SHOTS_DIR && page.screenshot({ path: `${process.env.SHOTS_DIR}/${name}.png` });
const overflow = async (label) => {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(`no sideways scrolling: ${label}`, over <= 1, `${over}px`);
};

try {
  await page.goto(BASE);
  await page.getByLabel('Email').fill('demo@example.com');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Memories' }).waitFor();
  await page.locator('.memory').first().waitFor();
  check('memories list shows the demo memories', (await page.locator('.memory').count()) >= 14);
  check('pinned memories come first', await page.locator('.memory').first().evaluate((el) => el.classList.contains('pinned')));
  check('each memory shows which tool saved it', /saved by (claude-code|cursor|codex)/.test(await page.locator('.memory').first().innerText()));
  await shot('memories');

  await page.getByLabel('Search memories').fill('stripe');
  await page.waitForFunction(() => document.querySelectorAll('.memory').length === 1);
  check('search narrows the list', (await page.locator('.memory').count()) === 1);
  await page.getByLabel('Search memories').fill('');
  await page.getByLabel('Project').selectOption('billing-api');
  await page.waitForFunction(() => document.querySelectorAll('.memory').length === 4);
  check('project filter shows only that project', (await page.locator('.memory').count()) === 4);
  await page.getByLabel('Project').selectOption('');

  await page.getByRole('button', { name: 'Add a memory' }).click();
  await page.getByLabel('Memory', { exact: true }).fill('The design system lives in packages/ui; never copy components into apps.');
  await page.locator('form.add select[name=kind]').selectOption('instruction');
  await page.locator('form.add input[name=project]').fill('acme-shop');
  await page.locator('form.add').getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved.').waitFor();
  check('a memory can be added from the page', true);
  await page.getByLabel('Memory', { exact: true }).fill('My OpenAI key is sk-proj-abcdefghijklmnopqrstuvwxyz0123456789');
  await page.locator('form.add').getByRole('button', { name: 'Save' }).click();
  await page.getByText(/never stores secrets/).waitFor();
  check('a secret is refused with a clear message', true);
  await page.getByRole('button', { name: 'Close' }).click();

  const target = page.locator('.memory', { hasText: 'Cloudinary' });
  await target.getByRole('button', { name: 'Delete' }).click();
  await page.getByText(/Moved to the bin/).waitFor();
  await page.getByLabel('Bin').check();
  await page.locator('.memory', { hasText: 'Cloudinary' }).getByRole('button', { name: 'Restore' }).click();
  await page.getByText('Restored.').waitFor();
  check('a deleted memory can be restored from the bin', true);
  await page.getByLabel('Bin').uncheck();

  await page.getByRole('link', { name: 'Projects' }).click();
  await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor();
  await page.locator('.project').first().waitFor();
  check('projects show their folders', /code[\\/]acme-shop|code\/acme-shop/.test(await page.locator('.project', { hasText: 'acme-shop' }).innerText()));
  await shot('projects');

  await page.getByRole('link', { name: 'Connect a tool' }).click();
  await page.getByRole('heading', { name: 'Connect a tool' }).waitFor();
  check('the Claude Code command is shown', /claude mcp add --scope user omnibride -- .*stdio .*--client claude-code/.test(await page.locator('.snippet').first().innerText()));
  await page.getByRole('tab', { name: 'Cursor' }).click();
  const cursorJson = await page.locator('.snippet pre').first().innerText();
  let parsed = null;
  try { parsed = JSON.parse(cursorJson); } catch { /* checked below */ }
  check('the Cursor snippet parses as JSON with the stdio command', Boolean(parsed?.mcpServers?.omnibride?.args?.includes('stdio')));
  await page.getByLabel('Tool name').fill('Cursor (laptop)');
  await page.getByRole('button', { name: 'Create token' }).click();
  await page.getByText(/shown only once/).waitFor();
  const token = (await page.locator('.token-box .snippet pre').first().innerText()).trim();
  check('a token is created and shown once', token.startsWith('omb_'));
  await shot('connect');

  // Use that token from a real MCP client over HTTP, then see it on the Activity page.
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
  const mcp = new Client({ name: 'journey', version: '1' });
  await mcp.connect(transport);
  const ctx = await mcp.callTool({ name: 'get_context', arguments: { project: 'acme-shop' } });
  check('the token works for a real MCP client over HTTP', ctx.content[0].text.includes('Project: acme-shop'));
  await mcp.callTool({ name: 'recall', arguments: { query: 'how do we take card payments', project: 'acme-shop' } });
  await mcp.close();

  await page.getByRole('link', { name: 'Activity' }).click();
  await page.getByRole('heading', { name: 'Activity' }).waitFor();
  await page.locator('ol.activity').getByText('Cursor (laptop)').first().waitFor();
  check('activity shows what the HTTP client read', /Cursor \(laptop\)\s+searched for/.test(await page.locator('ol.activity').innerText()));
  await shot('activity');

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('heading', { name: 'Settings' }).waitFor();
  check('settings show the search mode', /Keywords and meaning|Keywords\./.test(await page.locator('main').innerText()));
  const exported = await page.evaluate(async () => (await fetch('/api/export.json')).json());
  check('export contains every memory', exported.format === 'omnibride' && exported.memories.length >= 15);
  check('no page ever shows a key or token hash', !/nvapi-|token_hash|sk-proj-abc/.test(await page.locator('main').innerText()));

  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(`${BASE}/`);
  await page.locator('.memory').first().waitFor();
  await overflow('memories at 360px');
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/phone.png` });
  await page.goto(`${BASE}/connect`);
  await page.locator('.snippet').first().waitFor();
  await overflow('connect at 360px');
  check('no errors in the browser console', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (e) {
  check('journey finished', false, e.message.split('\n')[0]);
  await page.screenshot({ path: 'journey-failure.png', fullPage: true }).catch(() => {});
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
