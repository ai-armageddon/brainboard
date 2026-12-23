// Dynamic registration for native MCP clients. Never use a caller-supplied
// client_name, logo or website as proof of the app receiving an authorization.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RequestHandler } from 'express';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import { InvalidClientMetadataError, TooManyRequestsError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { DATA_DIR } from './store.ts';

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const googleRedirectors = new Set([
  'oauth-redirect.googleusercontent.com',
  'oauth-redirect-sandbox.googleusercontent.com',
  'oauth-redirect-test.googleusercontent.com',
]);
const cursorCallback = 'cursor://anysphere.cursor-mcp/oauth/callback';
export const authMethods = ['client_secret_basic', 'client_secret_post', 'none'];
export const oauthScopes = ['board', 'offline_access'];
export const registrationLifetime = 180 * 86400;

/** The SDK checks the registered URI (including the native loopback port rule).
 * Apply the same additional restrictions to both registration and authorization. */
export function callbackIdentity(uri: string) {
  const invalid = () => new InvalidClientMetadataError('Choose an HTTPS or local application callback.');
  if (typeof uri !== 'string' || uri.length > 2048 || /[\s\\#]/.test(uri) || !URL.canParse(uri)) throw invalid();
  const url = new URL(uri);
  const loopback = localHosts.has(url.hostname);
  if (url.username || url.password || url.href !== uri ||
      (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:') && uri !== cursorCallback)) throw invalid();
  for (const name of ['code', 'state', 'error', 'iss', 'access_token', 'refresh_token']) {
    if (url.searchParams.has(name)) throw invalid();
  }
  const redirectOrigin = uri === cursorCallback ? 'cursor://anysphere.cursor-mcp' : url.origin;
  const details = { redirectOrigin, redirectUri: redirectOrigin + url.pathname };
  if (uri === 'https://chatgpt.com/connector_platform_oauth_redirect' ||
      /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(uri)) {
    return { ...details, clientName: 'ChatGPT', verified: true };
  }
  if (uri === 'https://claude.ai/api/mcp/auth_callback') return { ...details, clientName: 'Claude', verified: true };
  if (uri === 'https://www.cursor.com/agents/mcp/oauth/callback') return { ...details, clientName: 'Cursor', verified: true };
  // A shared Google redirector, a custom scheme, or a loopback URL does not
  // establish which app owns a particular route or is listening on a port.
  let clientName = loopback ? 'Local app' : url.host;
  if (uri === cursorCallback) clientName = 'Cursor desktop';
  if (googleRedirectors.has(url.hostname) && /^\/(r|a)\/.+/.test(url.pathname)) clientName = 'Google OAuth redirect';
  return { ...details, clientName, verified: false };
}

let db: DatabaseSync | undefined;
function clients() {
  if (db) return db;
  const dir = path.join(DATA_DIR, 'accounts');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filename = path.join(dir, 'mcp-clients.sqlite');
  closeSync(openSync(filename, 'a', 0o600));
  const connection = new DatabaseSync(filename);
  connection.exec('CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY, origin TEXT, expires INTEGER, metadata TEXT)');
  db = connection;
  return db;
}

// The SDK generates a high-entropy secret and compares credentials at the
// token/revoke endpoints. Feed it the digest on both sides of that comparison.
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');

export function clientStore(origin: string): OAuthRegisteredClientsStore {
  return {
    registerClient(metadata) {
      const method = metadata.token_endpoint_auth_method ?? 'client_secret_basic';
      const scopes = metadata.scope?.split(' ').filter(Boolean) ?? [];
      if (!authMethods.includes(method) || metadata.grant_types?.some(t => !['authorization_code', 'refresh_token'].includes(t)) ||
          metadata.response_types?.some(t => t !== 'code') || scopes.some(scope => !oauthScopes.includes(scope))) {
        throw new InvalidClientMetadataError('Use authorization_code with PKCE and the board scope.');
      }
      const uris = metadata.redirect_uris;
      if (!uris.length || uris.length > 10) throw new InvalidClientMetadataError('Register one to ten callback URLs.');
      const callbacks = uris.map(callbackIdentity);
      const now = Math.floor(Date.now() / 1000);
      const client: OAuthClientInformationFull = {
        client_id: randomUUID(), client_id_issued_at: now, redirect_uris: uris, client_name: callbacks[0].clientName,
        token_endpoint_auth_method: method, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
        scope: scopes.includes('offline_access') ? 'board offline_access' : 'board',
        ...(metadata.client_secret ? { client_secret: metadata.client_secret, client_secret_expires_at: now + registrationLifetime } : {}),
      };
      const store = clients();
      store.prepare('DELETE FROM clients WHERE expires <= ?').run(now);
      if (Number(store.prepare('SELECT count(*) AS n FROM clients').get()?.n) >= 20000) {
        throw new TooManyRequestsError('Client registrations are temporarily full.');
      }
      const saved = { ...client, client_secret: client.client_secret && digest(client.client_secret) };
      store.prepare('INSERT INTO clients VALUES(?, ?, ?, ?)').run(client.client_id, origin, now + registrationLifetime, JSON.stringify(saved));
      return client;
    },
    getClient(id) {
      if (!/^[a-f\d-]{36}$/.test(id)) return undefined;
      const row = clients().prepare('SELECT metadata FROM clients WHERE id = ? AND origin = ? AND expires > ?')
        .get(id, origin, Math.floor(Date.now() / 1000));
      return row ? JSON.parse(String(row.metadata)) as OAuthClientInformationFull : undefined;
    },
  };
}

const decode = (part: string) => decodeURIComponent(part.replace(/\+/g, ' '));

/** RFC 6749 client_secret_basic plus the SDK's native post and public-client methods. */
export const clientCredentials: RequestHandler = (req, res, next) => {
  if (req.method !== 'POST') return next();
  const invalid = () => res.status(400).json({ error: 'invalid_client' });
  const form = req.body;
  if (!form || typeof form !== 'object') return invalid();
  if (req.headers.authorization !== undefined) {
    const basic = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(req.headers.authorization);
    if (!basic || form.client_secret !== undefined) return invalid();
    const [user, password, extra] = Buffer.from(basic[1], 'base64').toString('utf8').split(':');
    if (!user || !password || extra !== undefined) return invalid();
    try {
      const id = decode(user);
      if (form.client_id !== undefined && form.client_id !== id) return invalid();
      form.client_id = id;
      form.client_secret = decode(password);
    } catch { return invalid(); }
  }
  if (form.client_secret !== undefined) {
    if (typeof form.client_secret !== 'string') return invalid();
    form.client_secret = digest(form.client_secret);
  }
  next();
};
