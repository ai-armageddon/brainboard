// End-to-end OAuth on disposable boards. Provider callback URLs are verified as
// strings only. No browser, provider account, credential or off-machine request.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { auth, extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { call, fixture, newClient, note, read, success } from './mcp-fixture.mjs';

const timeout = { timeout: 30000 };
const chatgpt = 'https://chatgpt.com/connector_platform_oauth_redirect';
const claude = 'https://claude.ai/api/mcp/auth_callback';
const loopback = 'http://127.0.0.1:50231/cb';
const resource = f => f.origin + '/mcp';

function local(f, address, init = {}) {
  const url = new URL(address, f.origin);
  assert.ok(url.origin === f.origin, 'All OAuth network requests must stay on the fixture');
  return fetch(url, { signal: AbortSignal.timeout(7000), ...init, redirect: 'manual' });
}

function form(f, path, params) {
  return local(f, path, { method: 'POST', body: new URLSearchParams(params) });
}

async function json(res, status = 200) {
  assert.equal(res.status, status);
  return res.json();
}

// The SDK performs protected resource discovery, registration, PKCE and exchange.
// Keep the client state local to one test session, like a native MCP client.
async function oauthClient(f, redirectUrl = chatgpt, method = 'none', callbacks = [redirectUrl]) {
  const challenge = await f.rpc(null);
  assert.equal(challenge.status, 401);
  const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(challenge);
  assert.equal(resourceMetadataUrl?.href, f.origin + '/.well-known/oauth-protected-resource/mcp');
  const state = randomUUID();
  let client, tokens, verifier, url;
  const provider = {
    redirectUrl, state: () => state,
    clientMetadata: {
      client_name: 'Untrusted display name',
      redirect_uris: callbacks,
      token_endpoint_auth_method: method,
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    },
    clientInformation: () => client, saveClientInformation: value => { client = value; },
    tokens: () => tokens, saveTokens: value => { tokens = value; },
    codeVerifier: () => verifier, saveCodeVerifier: value => { verifier = value; },
    redirectToAuthorization: value => { url = value; },
  };
  const run = authorizationCode => auth(provider, {
    serverUrl: resource(f), resourceMetadataUrl, scope, authorizationCode,
    fetchFn: (target, init) => local(f, target, init),
  });
  assert.equal(await run(), 'REDIRECT');
  assert.equal(url.origin + url.pathname, f.origin + '/authorize');
  assert.equal(url.searchParams.get('resource'), resource(f));
  assert.equal(url.searchParams.get('scope'), 'board');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.has('code_challenge'));
  assert.equal(Boolean(client.client_secret), method !== 'none');
  assert.equal(client.token_endpoint_auth_method, method);

  async function consent(identity = f.owner) {
    const res = await local(f, url, { headers: { cookie: identity } });
    assert.ok([302, 303].includes(res.status));
    const destination = new URL(res.headers.get('location'), f.origin);
    assert.ok(destination.origin === f.origin && destination.pathname === '/connect/');
    const id = destination.searchParams.get('request');
    assert.ok(id && !destination.searchParams.has('code'));
    const cookies = res.headers.getSetCookie();
    assert.ok(cookies.some(c => /httponly/i.test(c) && /samesite/i.test(c)));
    const cookie = [identity, ...cookies.map(c => c.split(';')[0])].join('; ');
    const path = 'connector/' + id;
    const decide = (choice, headers = {}) =>
      f.request(cookie, path, 'POST', choice, { origin: f.origin, ...headers });
    const callback = async choice => {
      const result = await json(await decide(choice));
      const cb = new URL(result.redirect);
      assert.ok(cb.protocol + '//' + cb.host + cb.pathname === redirectUrl);
      assert.ok(cb.searchParams.get('state') === state);
      assert.equal(cb.searchParams.get('iss'), f.origin + '/');
      assert.ok(!cb.hash && !cb.searchParams.has('access_token') && !cb.searchParams.has('refresh_token'));
      return cb.searchParams;
    };
    return { cookie, path, decide, callback };
  }
  const code = async (boardId, role) => {
    const params = await (await consent()).callback({ boardId, role });
    assert.ok(params.has('code') && !params.has('error'));
    return params.get('code');
  };
  const exchange = async value => {
    assert.equal(await run(value), 'AUTHORIZED');
    assert.ok(tokens.access_token && tokens.refresh_token && tokens.access_token !== tokens.refresh_token);
    assert.equal(tokens.token_type.toLowerCase(), 'bearer');
    assert.equal(tokens.scope, 'board');
    assert.ok(tokens.expires_in > 0 && tokens.expires_in <= 3600);
    return tokens;
  };
  const credentials = {
    client_id: client.client_id, ...(client.client_secret ? { client_secret: client.client_secret } : {}),
  };
  const redeem = (code, extra = {}) => {
    const params = {
      ...credentials, grant_type: 'authorization_code', code, code_verifier: verifier,
      redirect_uri: redirectUrl, resource: resource(f), ...extra,
    };
    if (params.redirect_uri === undefined) delete params.redirect_uri;
    return form(f, '/token', params);
  };
  const refresh = (refresh_token, extra = {}) => form(f, '/token', {
    ...credentials, grant_type: 'refresh_token', refresh_token, resource: resource(f), ...extra,
  });
  const revoke = token => form(f, '/revoke', { ...credentials, token });
  return { url, provider, consent, code, exchange, redeem, refresh, revoke };
}

test('MCP discovery and consent grant exactly the selected board to the SDK client', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Allowed', [note('a', 'Read me')]);
  const other = await f.create('Separate');
  const meta = await json(await local(f, '/.well-known/oauth-protected-resource/mcp'));
  assert.equal(meta.resource, resource(f));
  assert.deepEqual(await json(await local(f, '/.well-known/oauth-protected-resource')), meta);
  const as = await json(await local(f, '/.well-known/oauth-authorization-server'));
  assert.ok(meta.authorization_servers.includes(as.issuer));
  assert.equal(new URL(as.issuer).origin, f.origin);
  assert.deepEqual(meta.scopes_supported, ['board']);
  assert.ok(as.scopes_supported.includes('offline_access'));
  assert.equal(as.authorization_response_iss_parameter_supported, true);
  for (const method of ['none', 'client_secret_post', 'client_secret_basic']) {
    assert.ok(as.token_endpoint_auth_methods_supported.includes(method));
  }
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  for (const [name, path] of Object.entries({
    registration: '/register', authorization: '/authorize', token: '/token', revocation: '/revoke',
  })) assert.equal(as[name + '_endpoint'], f.origin + path);

  const app = await oauthClient(f);
  const approval = await app.consent();
  const info = await json(await f.request(approval.cookie, approval.path));
  assert.equal(info.redirectOrigin, 'https://chatgpt.com');
  assert.equal(info.verified, true);
  assert.equal(info.clientName, 'ChatGPT');
  const decision = { boardId: id, role: 'viewer' };
  const cb = await approval.callback(decision);
  const code = cb.get('code');
  assert.ok(code);
  assert.ok(!(await approval.decide(decision)).ok);
  const first = await app.exchange(code);
  const client = await f.connect(first.access_token);
  assert.equal((await read(client)).id, id);
  assert.doesNotMatch((await success(client, 'list_boards')).text, /Separate/);
  assert.equal((await call(client, 'read_board', { board: other.id })).isError, true);
  assert.equal((await call(client, 'add_items', { items: [{ type: 'note' }] })).isError, true);
  const keys = (await f.info(id)).keys;
  assert.equal(keys.length, 1);
  assert.equal(keys[0].role, 'viewer');
  assert.equal(keys[0].oauth, true);
  assert.equal((await f.info(other.id)).keys.length, 0);
  for (const value of [code, first.access_token, first.refresh_token]) {
    assert.ok(!f.logs().includes(value) && !JSON.stringify(keys).includes(value));
  }
  assert.equal((await app.redeem(code)).status, 400);
  await f.api(f.owner, 'boards/' + id + '/agents/' + keys[0].id, 'DELETE');
  assert.equal((await f.rpc(first.access_token)).status, 401);
  assert.equal((await app.refresh(first.refresh_token)).status, 400);
});

test('consent requires the initiating browser, owner permission and an explicit decision', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Owner board');
  const { token } = await f.api(f.owner, 'boards/' + id + '/invites', 'POST', { role: 'editor' });
  const app = await oauthClient(f, loopback);
  const viewer = { boardId: id, role: 'viewer' };
  const guest = await app.consent(f.guest);
  assert.equal((await guest.decide(viewer, { 'x-invite': token })).status, 403);
  const approval = await app.consent();
  const details = await json(await f.request(approval.cookie, approval.path));
  assert.equal(details.verified, false);
  assert.notEqual(details.clientName, 'Untrusted display name');
  assert.ok(!(await f.request(f.owner, approval.path)).ok);
  assert.ok(!(await f.request(f.owner, approval.path, 'POST', viewer, { origin: f.origin })).ok);
  assert.equal((await approval.decide(viewer, { origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await f.request(approval.cookie, approval.path, 'POST', viewer)).status, 403);
  assert.equal((await approval.decide({ boardId: id, role: 'owner' })).status, 400);
  const denied = await (await app.consent()).callback({ deny: true });
  assert.equal(denied.get('error'), 'access_denied');
  assert.ok(!denied.has('code'));
  assert.equal((await f.info(id)).keys.length, 0);
});

test('archiving a board cancels unused authorization codes, even after restoration', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Retired consent');
  const app = await oauthClient(f, loopback);
  const code = await app.code(id, 'editor');
  await f.api(f.owner, 'boards/' + id, 'DELETE');
  await f.api(f.owner, 'archives/' + id + '/restore', 'POST');
  assert.equal((await app.redeem(code)).status, 400);
  assert.equal((await f.info(id)).keys.length, 0);
});

test('only a registered callback with PKCE, valid scope and matching resource can complete authorization', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('One board');
  for (const value of ['http://example.invalid/callback', 'https://example.invalid/#fragment', '/relative']) {
    const res = await local(f, '/register', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [value], token_endpoint_auth_method: 'none' }),
    });
    assert.equal(res.status, 400);
  }
  const app = await oauthClient(f, claude, 'client_secret_post');
  const bad = new URL(app.url);
  bad.searchParams.set('redirect_uri', 'https://elsewhere.invalid/callback');
  const mismatch = await local(f, bad);
  assert.equal(mismatch.status, 400);
  assert.ok(!mismatch.headers.has('location'));
  for (const [field, value] of [['code_challenge_method', 'plain'], ['scope', 'unrelated'], ['resource', f.origin + '/unrelated']]) {
    const invalid = new URL(app.url);
    invalid.searchParams.set(field, value);
    const response = await local(f, invalid);
    if (response.status === 400) continue;
    assert.equal(response.status, 302);
    const denied = new URL(response.headers.get('location'));
    assert.equal(denied.origin + denied.pathname, claude);
    assert.ok(denied.searchParams.has('error') && !denied.searchParams.has('code'));
    assert.equal(denied.searchParams.get('iss'), f.origin + '/');
  }
  for (const fields of [
    { client_secret: 'incorrect' }, { code_verifier: 'incorrect' },
    { resource: f.origin + '/unrelated' }, { redirect_uri: chatgpt },
  ]) {
    const code = await app.code(id, 'suggest');
    assert.ok([400, 401].includes((await app.redeem(code, fields)).status));
  }
  assert.equal((await f.info(id)).keys.length, 0);
  const tokens = await app.exchange(await app.code(id, 'suggest'));
  const client = await f.connect(tokens.access_token);
  await success(client, 'add_items', { items: [{ type: 'note', text: 'Proposal' }] });
  assert.equal((await read(client)).items.length, 0);
  const [change] = (await f.info(id)).changes;
  await f.api(f.owner, 'boards/' + id + '/agents/changes/' + change.id, 'POST', { action: 'approve' });
  assert.equal((await read(client)).items[0].text, 'Proposal');
});

test('OAuth 2.1 token requests may omit the callback but still require the client, PKCE and resource binding', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Single-board access');
  const other = await oauthClient(f);
  for (const method of ['none', 'client_secret_post']) {
    const app = await oauthClient(f, loopback, method, ['http://127.0.0.1/cb']);
    const omitted = { redirect_uri: undefined };
    const code = await app.code(id, 'viewer');
    assert.equal((await other.redeem(code, { ...omitted, code_verifier: app.provider.codeVerifier() })).status, 400);
    assert.equal((await app.redeem(code, { ...omitted, code_verifier: 'Z'.repeat(43) })).status, 400);
    const tokens = await json(await app.redeem(code, omitted));
    assert.equal((await read(await f.connect(tokens.access_token))).id, id);
    assert.equal((await app.redeem(code, omitted)).status, 400);
    for (const mismatch of [{ redirect_uri: '' }, { redirect_uri: 'http://127.0.0.1:50111/cb' }, { ...omitted, resource: f.origin + '/other' }]) {
      assert.equal((await app.redeem(await app.code(id, 'viewer'), mismatch)).status, 400);
    }
  }
  assert.equal((await f.info(id)).keys.length, 2);
});

test('refresh stays bound to the client and resource, rotates after restart, and rejects replay', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Private');
  const app = await oauthClient(f);
  const other = await oauthClient(f, loopback);
  const tokens = await app.exchange(await app.code(id, 'editor'));
  await f.restart();
  assert.equal((await other.refresh(tokens.refresh_token)).status, 400);
  assert.equal((await app.refresh(tokens.refresh_token, { resource: f.origin + '/other' })).status, 400);
  assert.equal((await app.refresh(tokens.refresh_token, { scope: 'unrelated' })).status, 400);
  assert.equal((await app.refresh(tokens.refresh_token, { scope: 'board offline_access' })).status, 400);
  assert.equal((await f.rpc(tokens.access_token)).status, 200);
  const rotated = await app.exchange();
  assert.ok(tokens.access_token !== rotated.access_token && tokens.refresh_token !== rotated.refresh_token);
  assert.equal((await f.rpc(tokens.access_token)).status, 401);
  const client = await f.connect(rotated.access_token);
  await success(client, 'add_items', { items: [{ type: 'note', text: 'Live' }] });
  assert.equal((await read(client)).items[0].text, 'Live');
  assert.equal((await app.refresh(tokens.refresh_token)).status, 400);
  assert.equal((await f.rpc(rotated.access_token)).status, 401);
  assert.equal((await app.refresh(rotated.refresh_token)).status, 400);
});

test('an OAuth client can disconnect via revocation without revoking a different client', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Revocation');
  const app = await oauthClient(f);
  const other = await oauthClient(f, claude, 'client_secret_post');
  const first = await app.exchange(await app.code(id, 'viewer'));
  const second = await other.exchange(await other.code(id, 'viewer'));
  assert.equal((await app.revoke(second.refresh_token)).status, 200);
  assert.equal((await f.rpc(second.access_token)).status, 200);
  assert.equal((await app.revoke(first.access_token)).status, 200);
  assert.equal((await f.rpc(first.access_token)).status, 401);
  assert.equal((await app.refresh(first.refresh_token)).status, 400);
  assert.equal((await other.revoke(second.refresh_token)).status, 200);
  assert.equal((await f.rpc(second.access_token)).status, 401);
  assert.equal((await f.info(id)).keys.length, 0);
});

test('a native SDK transport renews access on 401 and reconnects via Vite', timeout, async t => {
  const f = await fixture(t, { vite: true });
  const { id } = await f.create('Native client');
  const app = await oauthClient(f, 'https://chatgpt.com/connector/oauth/fixture', 'client_secret_basic');
  const first = await app.exchange(await app.code(id, 'viewer'));
  // Simulate the client presenting its last token after expiry. The SDK must
  // follow Brainboard's challenge, rotate the grant and retry initialization.
  first.access_token = 'expired';
  const client = newClient();
  t.after(() => client.close());
  const transport = new StreamableHTTPClientTransport(new URL(resource(f)), {
    authProvider: app.provider, fetch: (target, init) => local(f, target, init),
  });
  await client.connect(transport);
  assert.equal((await read(client)).id, id);
  assert.ok(app.provider.tokens().refresh_token !== first.refresh_token);
  assert.equal((await f.info(id)).keys.length, 1);
});

test('desktop callback consent reflects the selected app URI and the operator can disable OAuth', timeout, async t => {
  const f = await fixture(t, { local: true });
  const { id } = await f.create('Desktop');
  const cursor = 'cursor://anysphere.cursor-mcp/oauth/callback';
  const app = await oauthClient(f, cursor, 'none', [
    'https://www.cursor.com/agents/mcp/oauth/callback', cursor, 'http://localhost:8787/callback',
  ]);
  const pending = await app.consent();
  const selected = await json(await f.request(pending.cookie, pending.path));
  assert.equal(selected.redirectOrigin, 'cursor://anysphere.cursor-mcp');
  assert.equal(selected.verified, false);
  const cb = await pending.callback({ boardId: id, role: 'viewer' });
  const credentials = await app.exchange(cb.get('code'));
  assert.equal((await f.rpc(credentials.access_token)).status, 200);
  await f.restart({ BRAINBOARD_MCP: '0' });
  assert.equal((await f.rpc(credentials.access_token)).status, 403);
  assert.equal((await app.refresh(credentials.refresh_token)).status, 403);
  assert.equal((await local(f, '/.well-known/oauth-protected-resource/mcp')).status, 403);
  await f.api(f.owner, 'boards/' + id + '/agents/' + (await f.info(id)).keys[0].id, 'DELETE');
  assert.equal((await f.info(id)).keys.length, 0);
});

test('Google redirectors and loopback callbacks retain only the selected board with optional offline access', timeout, async t => {
  const f = await fixture(t);
  const { id } = await f.create('Workshop');
  for (const [requested, callback, registered] of [
    ['board offline_access', 'https://oauth-redirect.googleusercontent.com/r/fixture'],
    ['offline_access', 'http://127.0.0.1:50231/callback', 'http://127.0.0.1/callback'],
    ['', 'http://localhost:50232/oauth/callback', 'http://localhost:8000/oauth/callback'],
  ]) {
    const app = await oauthClient(f, callback, 'none', [registered ?? callback]);
    if (requested) app.url.searchParams.set('scope', requested);
    else app.url.searchParams.delete('scope');
    const approval = await app.consent();
    const info = await json(await f.request(approval.cookie, approval.path));
    assert.equal(info.verified, false);
    assert.equal(info.redirectUri, callback);
    const result = await approval.callback({ boardId: id, role: 'viewer' });
    const issued = await json(await app.redeem(result.get('code')));
    assert.equal(issued.scope, requested ? 'board offline_access' : 'board');
    const next = await json(await app.refresh(issued.refresh_token));
    assert.equal(next.scope, issued.scope);
    assert.equal((await read(await f.connect(next.access_token))).id, id);
  }
  const metadata = await json(await local(f, '/register', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      redirect_uris: [claude], token_endpoint_auth_method: 'none', scope: 'board offline_access',
    }),
  }), 201);
  assert.equal(metadata.scope, 'board offline_access');
});
