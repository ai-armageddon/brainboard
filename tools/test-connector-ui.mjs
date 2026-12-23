// Real MCP SDK client and Chrome consent on disposable boards. Browser callbacks
// are intercepted in-process. Neither tokens nor authorization codes are logged.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { chromium } from 'playwright-core';
import releases from '../src/releases.json' with { type: 'json' };
import { fixture, newClient, note, read, success } from './mcp-fixture.mjs';

const timeout = { timeout: 45000 };
const byRole = (root, role, name) => root.getByRole(role, { name, exact: true });
const button = (root, name) => byRole(root, 'button', name);

async function browserSession(t, options = {}) {
  // Run with BRAINBOARD_TEST_BUILT=1 after npm run build to test server/main.ts.
  const f = await fixture(t, { vite: process.env.BRAINBOARD_TEST_BUILT !== '1' });
  const browser = await chromium.launch({
    channel: 'chrome', args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  const [name, value] = f.owner.split('=');
  await context.addCookies([{ name, value, url: f.origin }]);
  await context.addInitScript(version => {
    localStorage.setItem('bb-tour-done', '1');
    localStorage.setItem('bb-release-seen', version);
  }, releases[0].version);

  let expected, returned;
  const blocked = [];
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === f.origin) return route.continue();
    if (url.origin + url.pathname === expected && route.request().isNavigationRequest()) {
      returned = url.searchParams;
      // Clear the callback query before any further interactions or diagnostics.
      return route.fulfill({ contentType: 'text/html', body:
        '<meta name="referrer" content="no-referrer"><link rel="icon" href="data:,">' +
        '<script>history.replaceState(null, "", location.pathname)</script><h1>Back in client</h1>' });
    }
    blocked.push(url.origin);
    await route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.name));
  t.after(() => {
    assert.deepEqual(blocked, []);
    assert.deepEqual(errors, []);
  });

  async function requestAccess(redirectUrl) {
    expected = redirectUrl;
    returned = undefined;
    const state = randomUUID();
    let registration, verifier, tokens, authorization;
    const authProvider = {
      redirectUrl, state: () => state,
      clientMetadata: {
        client_name: 'Untrusted registration label', redirect_uris: [redirectUrl],
        token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      },
      clientInformation: () => registration, saveClientInformation: value => { registration = value; },
      codeVerifier: () => verifier, saveCodeVerifier: value => { verifier = value; },
      tokens: () => tokens, saveTokens: value => { tokens = value; },
      redirectToAuthorization: url => { authorization = url; },
    };
    const transport = new StreamableHTTPClientTransport(new URL(f.origin + '/mcp'), {
      authProvider, fetch: (url, init) => {
        assert.equal(new URL(url).origin, f.origin);
        return fetch(url, { ...init, redirect: 'manual' });
      },
    });
    const client = newClient();
    t.after(() => client.close());
    await assert.rejects(client.connect(transport), UnauthorizedError);
    assert.equal(authorization.origin, f.origin);
    const response = await page.goto(authorization.href);
    assert.equal(new URL(page.url()).pathname, '/connect/');
    assert.equal(response.headers()['referrer-policy'], 'no-referrer');
    assert.match(response.headers()['content-security-policy'] ?? '', /frame-ancestors 'none'/);
    assert.equal(response.headers()['x-frame-options'], 'DENY');
    if (process.env.BRAINBOARD_TEST_BUILT === '1') assert.match(response.headers()['cache-control'], /no-store/);
    const board = byRole(page, 'combobox', 'Board');
    const role = byRole(page, 'combobox', 'Permission');
    const connect = button(page, 'Connect board');
    await board.waitFor();
    await page.locator('#account:not(:empty)').waitFor();
    assert.equal(await board.inputValue(), '');
    assert.equal(await role.inputValue(), 'viewer');
    assert.ok(await connect.isDisabled());
    assert.equal(await page.getByText('Untrusted registration label', { exact: false }).count(), 0);
    async function decide(allow) {
      await (allow ? connect : button(page, 'Cancel')).click();
      await byRole(page, 'heading', 'Back in client').waitFor();
      assert.ok(returned?.get('state') === state);
      assert.ok(!returned.has('access_token') && !returned.has('refresh_token'));
      if (!allow) {
        assert.equal(returned.get('error'), 'access_denied');
        assert.ok(!returned.has('code'));
        return;
      }
      assert.ok(returned.has('code') && !returned.has('error'));
      await transport.finishAuth(returned.get('code'));
      assert.ok(tokens.access_token && tokens.refresh_token);
      return { agent: await f.connect(tokens.access_token), token: tokens.access_token };
    }
    return { board, role, connect, decide };
  }
  return { f, page, requestAccess };
}

test('Chrome authorizes one owned board, the agent proposes an edit, and the owner can revoke access', timeout, async t => {
  const { f, page, requestAccess } = await browserSession(t);
  const one = await f.create('Workshop', [note('start', 'Check inventory')]);
  const other = await f.create('Another private board');
  await f.api(f.guest, 'boards', 'POST', { name: 'Someone else’s board' });
  const app = await requestAccess('https://chatgpt.com/connector_platform_oauth_redirect');
  await byRole(page, 'heading', 'Connect ChatGPT?').waitFor();
  assert.deepEqual((await app.board.locator('option').evaluateAll(os => os.map(o => o.value))).sort(), ['', one.id, other.id].sort());
  assert.equal(await page.getByRole('checkbox').count(), 0);
  await app.board.selectOption(one.id);
  await app.role.selectOption('suggest');
  const { agent, token } = await app.decide(true);
  assert.equal((await read(agent)).id, one.id);
  assert.doesNotMatch((await success(agent, 'list_boards')).text, /Another private board/);
  await success(agent, 'add_items', { items: [{ type: 'note', text: 'Check delivery' }] });
  assert.equal((await read(agent)).items.length, 1);
  await page.goto(f.origin + '/#' + one.id);
  await page.locator('#status-dot[data-status=live]').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#ask-ai, #assistant-panel, [data-action=assistant]').count(), 0);
  await button(page, 'Boards and menu').click();
  await page.locator('#menu [data-action="agents"]').click();
  const panel = page.locator('#agent-panel');
  await panel.getByText(/Awaiting review/).click();
  await button(panel, 'Approve').click();
  await page.locator('.item').filter({ hasText: 'Check delivery' }).waitFor();
  assert.equal((await read(agent)).items.length, 2);
  page.once('dialog', dialog => dialog.accept());
  await button(panel, 'Revoke').click();
  await button(panel, 'Revoke').waitFor({ state: 'hidden' });
  assert.equal((await f.rpc(token)).status, 401);
  assert.equal((await f.info(other.id)).keys.length, 0);
  assert.ok(!f.logs().includes(token));
});

test('small dark-screen consent protects unverified callbacks and cancellation grants nothing', timeout, async t => {
  const { f, page, requestAccess } = await browserSession(t, {
    viewport: { width: 320, height: 640 }, colorScheme: 'dark',
  });
  const title = 'Design review <b>draft</b>';
  const first = await f.create(title);
  const second = await f.create(title);
  const app = await requestAccess('https://client.example.invalid/long/desktop-application-oauth-callback');
  assert.equal(await page.locator('#account').textContent(), 'Not signed in');
  assert.ok(await page.getByRole('link', { name: 'Sign in', exact: true }).isVisible());
  const names = await app.board.locator('option').allTextContents();
  assert.ok(names[1].includes(title) && names[2].includes(title) && names[1] !== names[2]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await app.board.selectOption(first.id);
  assert.ok(await app.connect.isDisabled());
  const ack = page.getByRole('checkbox');
  await ack.check();
  assert.ok(await app.connect.isEnabled());
  await ack.uncheck();
  assert.ok(await app.connect.isDisabled());
  await app.decide(false);
  assert.equal((await f.info(first.id)).keys.length, 0);
  assert.equal((await f.info(second.id)).keys.length, 0);
});

test('setup offers app-native connections and never asks for provider keys or chat prompts', timeout, async t => {
  const { f, page } = await browserSession(t);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', { value: async text => { window.copied = text; } });
  });
  await page.goto(f.origin + '/connect/');
  const endpoint = f.origin + '/mcp';
  await button(page, 'Copy MCP server URL').click();
  assert.equal(await page.evaluate(() => window.copied), endpoint);
  for (const [name, command] of [
    ['Codex', 'codex mcp add brainboard-remote --url '],
    ['Claude Code', 'claude mcp add --transport http brainboard-remote '],
    ['Gemini CLI', 'gemini mcp add --transport http brainboard-remote '],
  ]) {
    await page.locator('summary').filter({ hasText: name }).click();
    await button(page, 'Copy ' + name + ' command').click();
    assert.equal(await page.evaluate(() => window.copied), command + endpoint);
  }
  // Claude opens connectors from its cloud, so a local board needs a command instead of this URL.
  await page.locator('summary').filter({ hasText: 'Claude Desktop' }).click();
  await button(page, 'Copy Claude Desktop setup command').click();
  assert.equal(await page.evaluate(() => window.copied), 'npm run mcp:config');
  await page.locator('summary').filter({ hasText: 'ChatGPT desktop' }).click();
  await page.getByText('Pick Streamable HTTP').waitFor();
  await page.locator('summary').filter({ hasText: 'Cursor' }).click();
  const install = new URL(await page.getByRole('link', { name: /Install in Cursor/ }).getAttribute('href'));
  assert.equal(install.protocol, 'cursor:');
  assert.deepEqual(JSON.parse(Buffer.from(install.searchParams.get('config'), 'base64').toString()), { url: endpoint });
  assert.equal(await page.locator('#clients a[href^="https:"]').count(), 0);

  // Simulate only the published endpoint. Never navigate to a real AI service.
  const hosted = 'https://boards.example.invalid/mcp';
  await page.route(f.origin + '/api/session', route => route.fulfill({ json: { mcpEndpoint: hosted } }));
  await page.reload();
  await button(page, 'Copy MCP server URL').click();
  assert.equal(await page.evaluate(() => window.copied), hosted);
  for (const [name, origin] of [
    ['ChatGPT', 'https://chatgpt.com'], ['Claude', 'https://claude.ai'], ['Gemini', 'https://gemini.google.com'],
  ]) {
    const row = page.locator('details').filter({ has: page.getByRole('link', { name: 'Open ' + name + ' settings', includeHidden: true }) });
    await row.locator('summary').click();
    const link = row.getByRole('link');
    const url = new URL(await link.getAttribute('href'));
    assert.equal(url.origin, origin);
    assert.equal(url.search + url.hash, '');
    assert.match(await link.getAttribute('rel'), /noreferrer/);
  }
  assert.equal(await page.locator('textarea, input[type=password]').count(), 0);
  await page.goto(f.origin + '/connect/?request=invalid');
  await page.getByRole('alert').waitFor();
  assert.equal(await button(page, 'Connect board').count(), 0);
});

test('a new user can create one board during consent, then follow a private link from the chat', timeout, async t => {
  const { f, page, requestAccess } = await browserSession(t);
  const app = await requestAccess('https://claude.ai/api/mcp/auth_callback');
  assert.equal(await app.board.locator('option').count(), 1);
  await button(page, 'New board').click();
  await page.getByRole('textbox', { name: 'New board name' }).fill('First project');
  await button(page, 'Create board').click();
  await app.board.locator('option').filter({ hasText: 'First project' }).waitFor({ state: 'attached' });
  const id = await app.board.inputValue();
  assert.ok(id);
  assert.equal((await f.info(id)).keys.length, 0);
  await app.role.selectOption('editor');
  const { agent } = await app.decide(true);
  const inventory = (await agent.listTools()).tools;
  assert.ok(inventory.every(tool => tool._meta?.securitySchemes?.[0]?.scopes?.includes('board')));
  assert.ok(!inventory.some(tool => ['read_task', 'report_progress', 'create_board'].includes(tool.name)));
  await success(agent, 'add_items', { items: [{ type: 'note', text: 'Follow up' }] });
  const noteId = (await read(agent)).items[0].id;
  const target = await success(agent, 'get_board_link', { item_id: noteId });
  assert.equal(target.text, f.origin + '/?element=' + noteId + '#' + id);
  await page.goto(target.text);
  await page.locator('.item.note.selected').filter({ hasText: 'Follow up' }).waitFor();
  const owner = await f.joinBoard(id);
  owner.send({ t: 'view', put: { id: 'review', name: 'Review area', x: 4200, y: 2100, w: 600, h: 440 } });
  await page.locator('#viewnav.has-views').waitFor({ state: 'attached' });
  const view = await success(agent, 'get_board_link', { view_id: 'review' });
  assert.equal(view.text, f.origin + '/?view=review#' + id);
  await page.goto(view.text);
  await page.locator('#viewnav .vn-name').filter({ hasText: 'Review area' }).waitFor();
  assert.equal(await page.locator('#ask-ai, #assistant-panel, [data-action="assistant"]').count(), 0);
  assert.equal((await f.request(f.guest, 'boards/' + id)).status, 403);
  assert.equal((await f.request(f.owner, 'assistant')).status, 404);
  assert.equal((await f.request(f.owner, 'boards/' + id + '/assistant', 'POST', {})).status, 404);
});
