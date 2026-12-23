// OAuth 2.1 authorization server and consent for the single /mcp resource.
// The SDK handles protocol parsing and S256 PKCE. Only explicit, same-origin
// approval by the board owner can turn a pending request into a short-lived code.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import express from 'express';
import { z } from 'zod';
import { createOAuthMetadata, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { metadataHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/metadata.js';
import { InvalidGrantError, InvalidRequestError, InvalidScopeError, InvalidTokenError, TooManyRequestsError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AgentRole } from '../src/agent-types.ts';
import { limited } from './accounts.ts';
import { clientIp, cookie, ownsKey, principal, setCookie } from './auth.ts';
import { SECURE_COOKIES } from './config.ts';
import { authMethods, callbackIdentity, clientCredentials, clientStore, oauthScopes, registrationLifetime } from './connector-clients.ts';
import { agentFailure, readAgentBody, sendAgentJson, trustedAgentOrigin } from './agent-http.ts';
import { AgentError, boardConsent, issueBoardGrant, refreshBoardGrant, revokeBoardGrant, withAgent } from './agent-keys.ts';
import { forgetChanges } from './agent-changes.ts';
import { agentRoom, keepBoard } from './realtime.ts';
import { getOwner } from './sharing.ts';
import { requireSiteAction } from './site-controls.ts';
import { boardExists, isValidId } from './store.ts';

const random = () => randomBytes(32).toString('base64url');
const protectedPath = '/.well-known/oauth-protected-resource';
const metadataPath = '/.well-known/oauth-authorization-server';
const consentPath = '/api/connector/';
const endpoints = new Set(['/authorize', '/register', '/token', '/revoke', protectedPath, protectedPath + '/mcp', metadataPath]);
export const isConnectorRoute = (path: string) => endpoints.has(path) || path.startsWith(consentPath);
export const mcpChallenge = (origin: string) =>
  'Bearer resource_metadata="' + origin + protectedPath + '/mcp", scope="board"';

interface Request {
  clientId: string;
  resource: string;
  browser: string;
  params: AuthorizationParams;
  expires: number;
}
interface Code extends Request {
  owner: string | null;
  board: string;
  consent: string;
  role: AgentRole;
}

const pending = new Map<string, Request>();
const codes = new Map<string, Code>();
const browserCookie = SECURE_COOKIES ? '__Host-bb_connector' : 'bb_connector';
const opaque = /^[A-Za-z0-9_-]{43}$/;
function prune() {
  for (const map of [pending, codes]) {
    for (const [id, entry] of map) if (entry.expires <= Date.now()) map.delete(id);
  }
}

function lookupCode(id: string, client: string, resource: string) {
  const entry = codes.get(id);
  if (!entry || entry.expires <= Date.now() || entry.clientId !== client || entry.resource !== resource) {
    throw new InvalidGrantError('The authorization code is invalid or expired.');
  }
  return entry;
}

function validateScopes(scopes?: string[]) {
  if (scopes?.some(value => value && !oauthScopes.includes(value))) {
    throw new InvalidScopeError('This connection supports one board.');
  }
}

function notify(board: string) {
  void agentRoom(board).then(room => room.notify()).catch(() => { /* board closed */ });
}

function revoked(board: string, keyId: string) {
  forgetChanges(board, keyId);
  notify(board);
}

function providerFor(origin: string): OAuthServerProvider {
  const resource = origin + '/mcp';
  return {
    clientsStore: clientStore(origin),
    async authorize(client, params, res) {
      callbackIdentity(params.redirectUri);
      validateScopes(params.scopes);
      if (!opaque.test(params.codeChallenge) || (params.state?.length ?? 0) > 4096 ||
          (params.resource && params.resource.href !== resource)) {
        throw new InvalidRequestError('Invalid PKCE challenge, state or board resource.');
      }
      prune();
      if (pending.size + codes.size >= 1024) throw new TooManyRequestsError('Try again shortly.');
      const id = random();
      const existing = cookie(res.req, browserCookie);
      const browser = existing && opaque.test(existing) ? existing : random();
      setCookie(res, browserCookie, browser, 600);
      pending.set(id, { clientId: client.client_id, resource, browser, params, expires: Date.now() + 600_000 });
      res.redirect(origin + '/connect/?request=' + id);
    },
    async challengeForAuthorizationCode(client, id) {
      return lookupCode(id, client.client_id, resource).params.codeChallenge;
    },
    async exchangeAuthorizationCode(client, id, _verifier, redirect, audience) {
      const code = lookupCode(id, client.client_id, resource);
      codes.delete(id); // single use, even across simultaneous requests
      // OAuth 2.1 omits redirect_uri at /token. Legacy clients that include
      // it must echo the exact authorized URI, even the chosen loopback port.
      if ((redirect !== undefined && redirect !== code.params.redirectUri) || (audience && audience.href !== resource)) {
        throw new InvalidGrantError('Authorization parameters changed.');
      }
      await requireSiteAction('invites');
      try {
        const tokens = await issueBoardGrant({
          board: code.board, role: code.role, owner: code.owner, consent: code.consent,
          clientId: code.clientId, name: callbackIdentity(code.params.redirectUri).clientName,
          resource, scope: 'board', offline: code.params.scopes?.includes('offline_access'),
        }, getOwner);
        notify(code.board);
        return tokens;
      } catch (err) {
        if (err instanceof AgentError) throw new InvalidGrantError('Unable to connect this board. Check permissions and active connections.');
        throw err;
      }
    },
    async exchangeRefreshToken(client, token, scopes, audience) {
      validateScopes(scopes);
      if (audience && audience.href !== resource) throw new InvalidGrantError('Invalid board resource.');
      const scope = scopes?.includes('offline_access') ? 'board offline_access' : scopes?.includes('board') ? 'board' : undefined;
      try { return await refreshBoardGrant(client.client_id, resource, token, getOwner, scope, revoked); }
      catch (err) {
        if (err instanceof AgentError) throw new InvalidGrantError('Reconnect Brainboard.');
        throw err;
      }
    },
    async revokeToken(client, { token }) {
      const result = await revokeBoardGrant(client.client_id, token);
      if (result) revoked(result.board, result.keyId);
    },
    async verifyAccessToken(token) {
      return withAgent('Bearer ' + token, getOwner, (_, __, grant) => {
        if (!grant) throw new InvalidTokenError('Invalid access token.');
        return {
          token, scopes: ['board'], resource: new URL(resource),
          clientId: grant.clientId, expiresAt: Math.floor(grant.accessExpires / 1000),
        };
      }, false, resource).catch(() => { throw new InvalidTokenError('Invalid access token.'); });
    },
  };
}

const decision = z.union([
  z.strictObject({ deny: z.literal(true) }),
  z.strictObject({ boardId: z.string().min(1).max(64), role: z.enum(['viewer', 'suggest', 'editor']) }),
]);

async function consent(req: IncomingMessage, res: ServerResponse, origin: string, id: string) {
  prune();
  const entry = pending.get(id);
  if (!entry || entry.resource !== origin + '/mcp' || entry.browser !== cookie(req, browserCookie)) {
    throw new AgentError(403, 'This connection request is unavailable. Start again from your AI app.');
  }
  const identity = callbackIdentity(entry.params.redirectUri);
  if (req.method === 'GET') return sendAgentJson(res, 200, identity);
  if (req.method !== 'POST') throw new AgentError(405, 'Use POST.');
  if (req.headers.origin !== origin) throw new AgentError(403, 'Confirm this request on Brainboard.');
  const input = decision.safeParse(await readAgentBody(req, 2048));
  if (!input.success) throw new AgentError(400, 'Choose a board and permission or cancel.');
  const callback = new URL(entry.params.redirectUri);
  callback.searchParams.set('iss', origin + '/');
  if (entry.params.state !== undefined) callback.searchParams.set('state', entry.params.state);
  let approved: Pick<Code, 'board' | 'role' | 'owner' | 'consent'> | undefined;
  if ('boardId' in input.data) {
    const { boardId: board, role } = input.data;
    if (!isValidId(board)) throw new AgentError(400, 'Invalid board.');
    const marker = boardConsent(board);
    const owner = await getOwner(board);
    if (!ownsKey(principal(req), owner) || !await boardExists(board)) throw new AgentError(403, 'Choose a board you own.');
    await requireSiteAction('invites');
    await keepBoard(board);
    approved = { board, role, owner, consent: marker };
  }
  if (!pending.delete(id) || entry.expires <= Date.now()) throw new AgentError(409, 'Restart this connection from your AI app.');
  if (approved) {
    const code = random();
    codes.set(code, { ...entry, ...approved, expires: Date.now() + 60_000 });
    callback.searchParams.set('code', code);
  } else callback.searchParams.set('error', 'access_denied');
  return sendAgentJson(res, 200, { redirect: callback.href });
}

function buildRouter(origin: string) {
  const options = {
    provider: providerFor(origin), issuerUrl: new URL(origin), resourceServerUrl: new URL(origin + '/mcp'),
    resourceName: 'Brainboard', scopesSupported: ['board'],
  };
  const app = express();
  app.disable('x-powered-by');
  // Advertise the Basic adapter in addition to the SDK's form and public methods.
  app.use(metadataPath, metadataHandler({
    ...createOAuthMetadata(options), scopes_supported: oauthScopes, token_endpoint_auth_methods_supported: authMethods,
    revocation_endpoint_auth_methods_supported: authMethods, authorization_response_iss_parameter_supported: true,
  }));
  app.use('/register', express.json({ limit: '24kb', inflate: false }));
  app.use(['/authorize', '/token', '/revoke'], express.urlencoded({ extended: false, limit: '16kb', inflate: false }));
  app.use(['/token', '/revoke'], clientCredentials);
  app.use('/token', (req, res, next) => {
    const verifier = req.body?.code_verifier;
    if (req.body?.grant_type === 'authorization_code' &&
        (typeof verifier !== 'string' || !/^[A-Za-z0-9_.~-]{43,128}$/.test(verifier))) {
      res.status(400).json({ error: 'invalid_grant' });
      return;
    }
    next();
  });
  app.use('/authorize', (req, res, next) => {
    // Ensure SDK-generated error redirects include the issuer too (RFC 9207).
    const location = res.location.bind(res);
    res.location = address => {
      const dest = new URL(address);
      if (dest.searchParams.has('error')) dest.searchParams.set('iss', options.issuerUrl.href);
      return location(dest.href);
    };
    const redirect = (req.method === 'GET' ? req.query : req.body)?.redirect_uri;
    if (redirect !== undefined) {
      try { callbackIdentity(redirect); }
      catch { res.status(400).json({ error: 'invalid_request' }); return; }
    }
    next();
  });
  // Rate limits apply before the body parsers, using the same proxy policy as the board API.
  const rateLimit = false;
  app.use(mcpAuthRouter({
    ...options, authorizationOptions: { rateLimit }, tokenOptions: { rateLimit }, revocationOptions: { rateLimit },
    clientRegistrationOptions: { rateLimit, clientSecretExpirySeconds: registrationLifetime },
  }));
  app.use((_req, res) => res.status(404).json({ error: 'invalid_request' }));
  const fail: express.ErrorRequestHandler = (_err, _req, res, _next) => {
    if (!res.headersSent) res.status(400).json({ error: 'invalid_request' });
    else res.end();
  };
  app.use(fail);
  return app;
}

const routers = new Map<string, ReturnType<typeof buildRouter>>();
export async function handleConnectorAuth(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const path = url.pathname;
  if (!isConnectorRoute(path)) return false;
  const isConsent = path.startsWith(consentPath);
  try {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    // Clients must be able to discover, register and start authorization from
    // outside Brainboard. Only consent reads browser identity or grants access.
    const origin = trustedAgentOrigin(req, isConsent);
    if (!origin || process.env.BRAINBOARD_MCP === '0') throw new AgentError(403, 'MCP is unavailable at this address.');
    const key = isConsent ? 'consent' : path;
    const max = path === '/register' ? 40 : 240;
    if (limited('oauth:' + key + ':' + clientIp(req), max, 60_000)) throw new AgentError(429, 'Try again later.');
    if (isConsent) {
      await consent(req, res, origin, path.slice(consentPath.length));
    } else {
      let router = routers.get(origin);
      if (!router) {
        router = buildRouter(origin);
        if (routers.size >= 8) routers.delete(routers.keys().next().value!);
        routers.set(origin, router);
      }
      if (path === protectedPath) req.url = protectedPath + '/mcp';
      router(req, res);
    }
  } catch (error) {
    agentFailure(res, error);
  }
  return true;
}
