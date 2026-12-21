// connectors.js — remote MCP servers a person connects to their own account (architect, 2026-12-03).
//
// What: the same thing as a connector in Claude. The person signs in at the service (Dropbox first),
// we keep their OAuth tokens, and /converse hands the service's MCP server to the model next to the
// VEGR.AI server (Anthropic's MCP connector: one more mcp_servers entry + its own mcp_toolset).
//
// Decision A (architect, 2026-12-03): READ ONLY. The MCP connector runs the calls at Anthropic, so no
// Yes/No can stop a write before it happens. Two locks hold that:
//   1. only tools the server itself marks readOnlyHint:true are enabled (allowlist; a tool with no
//      annotation stays off), and
//   2. only read scopes are asked for at sign-in, so the service refuses a write even if a tool slipped
//      through.
//
// Protocol (MCP authorization spec): the server's 401 names its protected-resource metadata (RFC 9728),
// that names the authorization server, whose metadata (RFC 8414) gives the endpoints. VEGR.AI registers
// itself there once per service (Dynamic Client Registration, RFC 7591) as a public client, and every
// sign-in uses PKCE S256 with a random state kept here on the server (never a userId in the URL).
//
// Storage: tokens are encrypted at rest (AES-GCM, key derived by HKDF from INTERNAL_SHARED_SECRET for
// this purpose only). Nothing here logs a token.

export const CALLBACK_PATH = '/connectors/callback'
export const CLIENT_METADATA_PATH = '/connectors/client-metadata.json'
export const PENDING_TTL_MS = 10 * 60_000
export const TOOLS_TTL_MS = 10 * 60_000
export const TOOLS_STALE_MS = 60 * 60_000
export const CONNECTOR_DISCOVERY_TIMEOUT_MS = 4_000
const CONNECTOR_CALL_TIMEOUT_MS = 25_000
const REFRESH_MARGIN_MS = 2 * 60_000
const PROTOCOL_VERSION = '2025-06-18'
const CLIENT_INFO = { name: 'vegr-ai', version: '1.0.0' }

export const CONNECTORS = {
  dropbox: {
    id: 'dropbox',
    label: 'Dropbox',
    serverName: 'dropbox',
    mcpUrl: 'https://mcp.dropbox.com/mcp',
    // Read scopes only (decision A). Dropbox lists these in its protected-resource metadata.
    scopes: ['account_info.read', 'files.metadata.read', 'files.content.read', 'sharing.read', 'file_requests.read'],
    // Dropbox gives a refresh token only for offline access. force_reapprove: show Dropbox's
    // approval page (app name, icon, read-only permissions) on every connect, not only the first;
    // otherwise a person who approved before is sent straight back (architect, 2026-12-03).
    authorizeParams: { token_access_type: 'offline', force_reapprove: 'true' },
    // Read-only tool whose answer names the account; shown as "Koblet til som …".
    whoAmITool: 'who_am_i',
    // Dropbox refuses Dynamic Client Registration ("Only pre-registered MCP trusted partners are
    // allowed", HTTP 403, 2026-12-03), so VEGR.AI signs in with its own Dropbox app (architect,
    // 2026-12-03, A). Key and secret are worker secrets, never stored in D1.
    staticClient: { idEnv: 'DROPBOX_APP_KEY', secretEnv: 'DROPBOX_APP_SECRET' },
    // Dropbox's /2/auth/token/revoke is not RFC 7009: it takes the access token in the
    // Authorization header (a form body gets HTTP 400), and disables that token's refresh token
    // with it. Found 2026-12-03: the RFC 7009 call failed silently on every disconnect.
    revoke: 'bearer',
  },
  // Tripletex MCP (beta), probe phase (architect 2026-12-04, "A, sjekk først"): Superadmin only, so
  // only the architect's own account connects while we see what the server offers. Tripletex accepts
  // Dynamic Client Registration (registration_endpoint, token auth "none", PKCE S256, refresh_token,
  // revocation) and names no scopes in its metadata, so none are asked for: decision A then rests on
  // lock 1 alone (readOnlyHint allowlist). The company's admin must first turn on "Tripletex MCP (beta)"
  // under Selskap > Mitt abonnement. No whoAmITool until /connectors/tools shows which one names the user.
  // Probe result 2026-12-04: connected (DCR ok); 297 tools, 168 with readOnlyHint — only those are enabled here.
  // Decision B (architect 2026-12-04): access is granted as "Read & write" at Tripletex; the connector stays
  // read only, and orders/invoices/sending go only through tripletex_write (tripletex-write.js), whose Yes/No
  // approval this worker enforces. First real order created that way on test customer 10086, 2026-12-04.
  tripletex: {
    id: 'tripletex',
    label: 'Tripletex',
    serverName: 'tripletex',
    mcpUrl: 'https://mcp.tripletex.no',
    scopes: [],
    superadminOnly: true,
  },
  // Blotato MCP (2026-12-12): social media publishing & account management at https://mcp.blotato.com/mcp.
  // Supports both OAuth 2.1 (Supabase DCR + PKCE S256) and API key (Authorization: Bearer <key>).
  // Probe phase: Superadmin only until /connectors/tools?connector=blotato verifies its tools & annotations.
  blotato: {
    id: 'blotato',
    label: 'Blotato',
    serverName: 'blotato',
    mcpUrl: 'https://mcp.blotato.com/mcp',
    scopes: ['openid', 'email', 'offline_access'],
    supportsApiKey: true,
    superadminOnly: true,
  },
  // Canva Connect MCP (2026-12-14): app-scoped remote MCP server at https://api.canva.com/connect/v1/mcp.
  // Uses VEGR.AI's own Canva Developer Portal app (CANVA_CLIENT_ID / CANVA_CLIENT_SECRET worker secrets,
  // like Dropbox) with PKCE S256 and read-only scopes first (decision A). Visible to all users.
  canva: {
    id: 'canva',
    label: 'Canva',
    serverName: 'canva',
    mcpUrl: 'https://api.canva.com/connect/v1/mcp',
    staticClient: { idEnv: 'CANVA_CLIENT_ID', secretEnv: 'CANVA_CLIENT_SECRET' },
    supportsCustomOAuth: true,
    scopes: [
      'profile:read',
      'design:meta:read',
      'design:content:read',
      'folder:read',
      'brandtemplate:content:read',
      'brandtemplate:meta:read',
      'comment:read',
      'asset:read',
      'brandkit:read',
    ],
  },
}

/** Who may see and connect a connector. superadminOnly = probe phase. */
export const connectorVisible = (connector, role) => !!connector && (!connector.superadminOnly || role === 'Superadmin')

export class ConnectorError extends Error {
  constructor(message, code = 'connector_error') {
    super(message)
    this.code = code
  }
}

// ── small helpers ─────────────────────────────────────────────────────────
const enc = new TextEncoder()
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
export const b64url = (buf) => b64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)))

export async function pkcePair() {
  const verifier = randomToken(32)
  const challenge = b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)))
  return { verifier, challenge }
}

async function tokenKey(env) {
  if (!env.INTERNAL_SHARED_SECRET) throw new ConnectorError('INTERNAL_SHARED_SECRET is not configured.', 'config')
  const base = await crypto.subtle.importKey('raw', enc.encode(env.INTERNAL_SHARED_SECRET), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode('mcp-connector-tokens-v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
}
export async function seal(env, value) {
  const key = await tokenKey(env)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value)))
  return { iv: b64(iv), ciphertext: b64(data) }
}
export async function unseal(env, row) {
  const key = await tokenKey(env)
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(row.iv) }, key, unb64(row.ciphertext))
  return JSON.parse(new TextDecoder().decode(data))
}

/** Where the callback may send the browser back to: a vegr.ai or vegvisr.org page (localhost while developing). */
export function safeReturnTo(raw) {
  if (!raw || typeof raw !== 'string') return null
  try {
    const u = new URL(raw)
    if (!/^https?:$/.test(u.protocol)) return null
    if (!/^(?:localhost|127\.0\.0\.1|(?:[\w-]+\.)*vegvisr\.org|(?:[\w-]+\.)*vegr\.ai)$/i.test(u.hostname)) return null
    if (u.protocol === 'http:' && !/^(?:localhost|127\.0\.0\.1)$/.test(u.hostname)) return null
    return u.toString()
  } catch { return null }
}

export function redirectUri(env) {
  return `${(env.AGENT_PUBLIC_ORIGIN || 'https://agent.vegvisr.org').replace(/\/+$/, '')}${CALLBACK_PATH}`
}

export function clientMetadataUri(env) {
  return `${(env.AGENT_PUBLIC_ORIGIN || 'https://agent.vegvisr.org').replace(/\/+$/, '')}${CLIENT_METADATA_PATH}`
}

// ── schema ────────────────────────────────────────────────────────────────
const readyDbs = new WeakSet() // per D1 binding, created once per isolate
export async function ensureTables(db) {
  if (readyDbs.has(db)) return
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS mcp_connector_clients (
       connector_id TEXT PRIMARY KEY, redirect_uri TEXT NOT NULL, client_id TEXT NOT NULL,
       secret_iv TEXT, secret_ct TEXT,
       authorization_endpoint TEXT NOT NULL, token_endpoint TEXT NOT NULL, revocation_endpoint TEXT,
       resource TEXT NOT NULL, registered_at TEXT DEFAULT CURRENT_TIMESTAMP)`,
  ).run()
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS mcp_oauth_pending (
       state TEXT PRIMARY KEY, user_id TEXT NOT NULL, connector_id TEXT NOT NULL,
       code_verifier TEXT NOT NULL, return_to TEXT, created_at INTEGER NOT NULL)`,
  ).run()
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS mcp_connections (
       user_id TEXT NOT NULL, connector_id TEXT NOT NULL, iv TEXT NOT NULL, ciphertext TEXT NOT NULL,
       account_label TEXT, status TEXT NOT NULL DEFAULT 'ok',
       connected_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (user_id, connector_id))`,
  ).run()
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS mcp_user_oauth_clients (
       user_id TEXT NOT NULL, connector_id TEXT NOT NULL, client_id TEXT NOT NULL,
       secret_iv TEXT NOT NULL, secret_ct TEXT NOT NULL,
       updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (user_id, connector_id))`,
  ).run()
  readyDbs.add(db)
}

// ── discovery + registration ─────────────────────────────────────────────
export function parseResourceMetadataUrl(wwwAuthenticate) {
  const m = /resource_metadata="([^"]+)"/i.exec(wwwAuthenticate || '')
  return m ? m[1] : null
}

async function getJson(fetchFn, url) {
  const r = await fetchFn(url, { headers: { Accept: 'application/json' } })
  if (!r.ok) throw new ConnectorError(`${url} answered HTTP ${r.status}`, 'discovery')
  return r.json()
}

/** The authorization server's endpoints for an MCP server, found the way the MCP spec describes. */
export async function discover(fetchFn, mcpUrl, { needRegistration = true } = {}) {
  const probe = await fetchFn(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO } }),
  })
  let prmUrl = parseResourceMetadataUrl(probe.headers.get('www-authenticate'))
  if (!prmUrl) {
    const u = new URL(mcpUrl)
    prmUrl = `${u.origin}/.well-known/oauth-protected-resource${u.pathname === '/' ? '' : u.pathname}`
  }
  const prm = await getJson(fetchFn, prmUrl)
  const issuer = Array.isArray(prm.authorization_servers) ? prm.authorization_servers[0] : null
  if (!issuer || !/^https:\/\//.test(issuer)) throw new ConnectorError('The server names no https authorization server.', 'discovery')
  const iu = new URL(issuer)
  const suffix = iu.pathname === '/' ? '' : iu.pathname.replace(/\/+$/, '')
  let as = null
  for (const wk of ['oauth-authorization-server', 'openid-configuration']) {
    try {
      as = await getJson(fetchFn, `${iu.origin}/.well-known/${wk}${suffix}`)
      if (as?.authorization_endpoint && as?.token_endpoint) break
    } catch { as = null }
  }
  if (!as?.authorization_endpoint || !as?.token_endpoint) throw new ConnectorError('No authorization server metadata found.', 'discovery')
  if (needRegistration && !as.registration_endpoint) throw new ConnectorError('The authorization server does not accept new clients (no registration endpoint).', 'discovery')
  const methods = as.code_challenge_methods_supported
  if (Array.isArray(methods) && !methods.includes('S256')) throw new ConnectorError('The authorization server does not support PKCE S256.', 'discovery')
  return {
    resource: prm.resource || mcpUrl,
    authorizationEndpoint: as.authorization_endpoint,
    tokenEndpoint: as.token_endpoint,
    registrationEndpoint: as.registration_endpoint,
    revocationEndpoint: as.revocation_endpoint || null,
  }
}

/** Save a user's own OAuth Client ID + Client Secret (encrypted at rest) for a connector like Canva. */
export async function saveUserOAuthClient(env, userId, connectorId, { clientId, clientSecret }, { role = null } = {}) {
  const connector = CONNECTORS[connectorId]
  if (!connectorVisible(connector, role)) throw new ConnectorError(`Unknown connector "${connectorId}".`, 'unknown')
  if (!connector.supportsCustomOAuth) throw new ConnectorError(`${connector.label} does not support custom OAuth credentials.`, 'unsupported')
  const cid = String(clientId || '').trim()
  const csec = String(clientSecret || '').trim()
  if (!cid || !csec) throw new ConnectorError('Both Client ID and Client Secret are required.', 'invalid_input')
  await ensureTables(env.DB)
  const sealed = await seal(env, csec)
  await env.DB.prepare(
    `INSERT INTO mcp_user_oauth_clients (user_id, connector_id, client_id, secret_iv, secret_ct, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, connector_id) DO UPDATE SET client_id = ?3, secret_iv = ?4, secret_ct = ?5, updated_at = CURRENT_TIMESTAMP`,
  ).bind(userId, connector.id, cid, sealed.iv, sealed.ciphertext).run()
  return { ok: true, connectorId: connector.id, clientId: cid }
}

/** VEGR.AI's client at the service: registered once, reused by every person (or overridden per user). */
export async function ensureClient(env, connector, deps = {}, { userId = null } = {}) {
  const fetchFn = deps.fetch || fetch
  await ensureTables(env.DB)
  const redirect = redirectUri(env)
  const row = await env.DB.prepare('SELECT * FROM mcp_connector_clients WHERE connector_id = ?').bind(connector.id).first()
  if (userId && connector.supportsCustomOAuth) {
    const uRow = await env.DB.prepare('SELECT client_id, secret_iv, secret_ct FROM mcp_user_oauth_clients WHERE user_id = ? AND connector_id = ?')
      .bind(userId, connector.id).first()
    if (uRow?.client_id && uRow?.secret_ct) {
      const clientSecret = await unseal(env, { iv: uRow.secret_iv, ciphertext: uRow.secret_ct })
      if (row && row.redirect_uri === redirect) {
        return {
          ...row,
          client_id: uRow.client_id,
          client_secret: clientSecret,
        }
      }
      const d = await discover(fetchFn, connector.mcpUrl, { needRegistration: false })
      return {
        connector_id: connector.id, redirect_uri: redirect, client_id: uRow.client_id, client_secret: clientSecret,
        authorization_endpoint: d.authorizationEndpoint, token_endpoint: d.tokenEndpoint,
        revocation_endpoint: d.revocationEndpoint, resource: d.resource,
      }
    }
  }
  if (connector.staticClient) {
    // A pre-registered app: only the endpoints are discovered (and kept); the key comes from env.
    const clientId = env[connector.staticClient.idEnv]
    if (!clientId) throw new ConnectorError(`${connector.label} is not set up on VEGR.AI yet (the app key ${connector.staticClient.idEnv} is missing).`, 'config')
    const clientSecret = env[connector.staticClient.secretEnv] || null
    if (row && row.redirect_uri === redirect && row.client_id === clientId) return { ...row, client_secret: clientSecret }
    const d = await discover(fetchFn, connector.mcpUrl, { needRegistration: false })
    await env.DB.prepare(
      `INSERT INTO mcp_connector_clients (connector_id, redirect_uri, client_id, secret_iv, secret_ct, authorization_endpoint, token_endpoint, revocation_endpoint, resource, registered_at)
       VALUES (?1, ?2, ?3, NULL, NULL, ?4, ?5, ?6, ?7, CURRENT_TIMESTAMP)
       ON CONFLICT(connector_id) DO UPDATE SET redirect_uri = ?2, client_id = ?3, secret_iv = NULL, secret_ct = NULL,
         authorization_endpoint = ?4, token_endpoint = ?5, revocation_endpoint = ?6, resource = ?7, registered_at = CURRENT_TIMESTAMP`,
    ).bind(connector.id, redirect, clientId, d.authorizationEndpoint, d.tokenEndpoint, d.revocationEndpoint, d.resource).run()
    return {
      connector_id: connector.id, redirect_uri: redirect, client_id: clientId, client_secret: clientSecret,
      authorization_endpoint: d.authorizationEndpoint, token_endpoint: d.tokenEndpoint,
      revocation_endpoint: d.revocationEndpoint, resource: d.resource,
    }
  }
  if (connector.useClientMetadata) {
    const clientId = clientMetadataUri(env)
    if (row && row.redirect_uri === redirect && row.client_id === clientId) return { ...row, client_secret: null }
    const d = await discover(fetchFn, connector.mcpUrl, { needRegistration: false })
    await env.DB.prepare(
      `INSERT INTO mcp_connector_clients (connector_id, redirect_uri, client_id, secret_iv, secret_ct, authorization_endpoint, token_endpoint, revocation_endpoint, resource, registered_at)
       VALUES (?1, ?2, ?3, NULL, NULL, ?4, ?5, ?6, ?7, CURRENT_TIMESTAMP)
       ON CONFLICT(connector_id) DO UPDATE SET redirect_uri = ?2, client_id = ?3, secret_iv = NULL, secret_ct = NULL,
         authorization_endpoint = ?4, token_endpoint = ?5, revocation_endpoint = ?6, resource = ?7, registered_at = CURRENT_TIMESTAMP`,
    ).bind(connector.id, redirect, clientId, d.authorizationEndpoint, d.tokenEndpoint, d.revocationEndpoint, d.resource).run()
    return {
      connector_id: connector.id, redirect_uri: redirect, client_id: clientId, client_secret: null,
      authorization_endpoint: d.authorizationEndpoint, token_endpoint: d.tokenEndpoint,
      revocation_endpoint: d.revocationEndpoint, resource: d.resource,
    }
  }
  if (row && row.redirect_uri === redirect) {
    const secret = row.secret_ct ? await unseal(env, { iv: row.secret_iv, ciphertext: row.secret_ct }) : null
    return { ...row, client_secret: secret }
  }
  const d = await discover(fetchFn, connector.mcpUrl)
  const res = await fetchFn(d.registrationEndpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'VEGR.AI',
      client_uri: 'https://vegr.ai',
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      ...(connector.scopes.length ? { scope: connector.scopes.join(' ') } : {}),
    }),
  })
  const reg = await res.json().catch(() => ({}))
  if (!res.ok || !reg.client_id) {
    throw new ConnectorError(`Registration at ${connector.label} failed: HTTP ${res.status} ${reg.error_description || reg.error || ''}`.trim(), 'registration')
  }
  const sealed = reg.client_secret ? await seal(env, reg.client_secret) : null
  await env.DB.prepare(
    `INSERT INTO mcp_connector_clients (connector_id, redirect_uri, client_id, secret_iv, secret_ct, authorization_endpoint, token_endpoint, revocation_endpoint, resource, registered_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, CURRENT_TIMESTAMP)
     ON CONFLICT(connector_id) DO UPDATE SET redirect_uri = ?2, client_id = ?3, secret_iv = ?4, secret_ct = ?5,
       authorization_endpoint = ?6, token_endpoint = ?7, revocation_endpoint = ?8, resource = ?9, registered_at = CURRENT_TIMESTAMP`,
  ).bind(connector.id, redirect, reg.client_id, sealed?.iv || null, sealed?.ciphertext || null,
    d.authorizationEndpoint, d.tokenEndpoint, d.revocationEndpoint, d.resource).run()
  return {
    connector_id: connector.id, redirect_uri: redirect, client_id: reg.client_id, client_secret: reg.client_secret || null,
    authorization_endpoint: d.authorizationEndpoint, token_endpoint: d.tokenEndpoint,
    revocation_endpoint: d.revocationEndpoint, resource: d.resource,
  }
}

// ── sign-in ───────────────────────────────────────────────────────────────
/** Step 1: returns the URL the browser goes to. The state and PKCE verifier stay here. */
export async function startConnect(env, userId, connectorId, returnTo, deps = {}, { role = null } = {}) {
  const connector = CONNECTORS[connectorId]
  if (!connectorVisible(connector, role)) throw new ConnectorError(`Unknown connector "${connectorId}".`, 'unknown')
  const client = await ensureClient(env, connector, deps, { userId })
  const now = deps.now ? deps.now() : Date.now()
  await env.DB.prepare('DELETE FROM mcp_oauth_pending WHERE created_at < ?').bind(now - PENDING_TTL_MS).run()
  const state = randomToken(32)
  const { verifier, challenge } = await pkcePair()
  await env.DB.prepare('INSERT INTO mcp_oauth_pending (state, user_id, connector_id, code_verifier, return_to, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(state, userId, connector.id, verifier, safeReturnTo(returnTo), now).run()
  const u = new URL(client.authorization_endpoint)
  const p = {
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: client.redirect_uri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    ...(connector.scopes.length ? { scope: connector.scopes.join(' ') } : {}),
    resource: client.resource,
    ...(connector.authorizeParams || {}),
  }
  for (const [k, v] of Object.entries(p)) u.searchParams.set(k, v)
  return { authorizeUrl: u.toString() }
}

async function tokenRequest(fetchFn, client, params) {
  const body = new URLSearchParams({ ...params, client_id: client.client_id })
  if (client.client_secret) body.set('client_secret', client.client_secret)
  const res = await fetchFn(client.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok || j.error || !j.access_token) {
    throw new ConnectorError(j.error_description || j.error || `Token endpoint answered HTTP ${res.status}`, j.error || 'token')
  }
  return j
}

const toStored = (j, now, previous = {}) => ({
  access_token: j.access_token,
  refresh_token: j.refresh_token || previous.refresh_token || null,
  expires_at: j.expires_in ? now + Number(j.expires_in) * 1000 : null,
  scope: j.scope || previous.scope || null,
})

async function saveTokens(env, userId, connectorId, tokens, accountLabel) {
  const s = await seal(env, tokens)
  await env.DB.prepare(
    `INSERT INTO mcp_connections (user_id, connector_id, iv, ciphertext, account_label, status, connected_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 'ok', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id, connector_id) DO UPDATE SET iv = ?3, ciphertext = ?4,
       account_label = COALESCE(?5, account_label), status = 'ok', updated_at = CURRENT_TIMESTAMP`,
  ).bind(userId, connectorId, s.iv, s.ciphertext, accountLabel ?? null).run()
}

/** Step 2: the service sent the browser back with ?code&state (or ?error). */
export async function finishConnect(env, params, deps = {}) {
  const fetchFn = deps.fetch || fetch
  const now = deps.now ? deps.now() : Date.now()
  await ensureTables(env.DB)
  const state = params.get('state') || ''
  const pending = state ? await env.DB.prepare('SELECT * FROM mcp_oauth_pending WHERE state = ?').bind(state).first() : null
  if (!pending) throw new ConnectorError('This sign-in link is unknown or already used. Start again from Tilkoblinger.', 'state')
  await env.DB.prepare('DELETE FROM mcp_oauth_pending WHERE state = ?').bind(state).run()
  const out = { connectorId: pending.connector_id, returnTo: pending.return_to }
  if (now - Number(pending.created_at) > PENDING_TTL_MS) throw Object.assign(new ConnectorError('The sign-in took more than 10 minutes. Start again.', 'expired'), out)
  if (params.get('error')) throw Object.assign(new ConnectorError(params.get('error_description') || params.get('error'), params.get('error')), out)
  const code = params.get('code')
  if (!code) throw Object.assign(new ConnectorError('The service sent no code.', 'no_code'), out)
  const connector = CONNECTORS[pending.connector_id]
  if (!connector) throw Object.assign(new ConnectorError('Unknown connector.', 'unknown'), out)
  const client = await ensureClient(env, connector, deps, { userId: pending.user_id })
  const j = await tokenRequest(fetchFn, client, {
    grant_type: 'authorization_code', code, redirect_uri: client.redirect_uri,
    code_verifier: pending.code_verifier, resource: client.resource,
  })
  const tokens = toStored(j, now)
  let label = null
  if (connector.whoAmITool) {
    try {
      const r = await mcpSession(fetchFn, connector.mcpUrl, tokens.access_token, (call) => call('tools/call', { name: connector.whoAmITool, arguments: {} }))
      label = accountLabelFrom(r)
    } catch (e) { console.error(`[connectors] ${connector.id} who_am_i failed`, e?.message || e) }
  }
  await saveTokens(env, pending.user_id, connector.id, tokens, label)
  forgetTools(pending.user_id, connector.id)
  return { ...out, accountLabel: label, userId: pending.user_id }
}

/** Connect a service that accepts a static API key as Bearer token (e.g. Blotato). */
export async function connectWithApiKey(env, userId, connectorId, apiKey, deps = {}, { role = null } = {}) {
  const fetchFn = deps.fetch || fetch
  const connector = CONNECTORS[connectorId]
  if (!connectorVisible(connector, role)) throw new ConnectorError(`Unknown connector "${connectorId}".`, 'unknown')
  if (!connector.supportsApiKey) throw new ConnectorError(`${connector.label} does not support API key connections.`, 'invalid_input')
  const key = String(apiKey || '').trim()
  if (!key) throw new ConnectorError('API key is required.', 'invalid_input')
  await ensureTables(env.DB)
  const tools = await listServerTools(fetchFn, connector.mcpUrl, key)
  let label = null
  if (connector.whoAmITool) {
    try {
      const r = await mcpSession(fetchFn, connector.mcpUrl, key, (call) => call('tools/call', { name: connector.whoAmITool, arguments: {} }))
      label = accountLabelFrom(r)
    } catch (e) { console.error(`[connectors] ${connector.id} who_am_i failed`, e?.message || e) }
  }
  await saveTokens(env, userId, connector.id, { access_token: key, refresh_token: null, expires_at: null, scope: 'api_key' }, label)
  forgetTools(userId, connector.id)
  return {
    connectorId: connector.id,
    connected: true,
    accountLabel: label,
    toolCount: tools.length,
    readOnlyCount: readOnlyTools(tools).length,
  }
}

/** An e-mail address in a who_am_i answer, else nothing. */
export function accountLabelFrom(result) {
  const text = [
    ...(Array.isArray(result?.content) ? result.content.filter((c) => c?.type === 'text').map((c) => c.text) : []),
    result?.structuredContent ? JSON.stringify(result.structuredContent) : '',
  ].join('\n')
  const m = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(text)
  return m ? m[0].slice(0, 120) : null
}

// ── tokens in use ─────────────────────────────────────────────────────────
async function markStatus(env, userId, connectorId, status) {
  await env.DB.prepare("UPDATE mcp_connections SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND connector_id = ?")
    .bind(status, userId, connectorId).run()
}

/** A valid access token, refreshed when it is about to expire. null = the person must connect again. */
export async function getAccessToken(env, userId, connectorId, deps = {}, { force = false } = {}) {
  const fetchFn = deps.fetch || fetch
  const now = deps.now ? deps.now() : Date.now()
  await ensureTables(env.DB)
  const row = await env.DB.prepare('SELECT * FROM mcp_connections WHERE user_id = ? AND connector_id = ?').bind(userId, connectorId).first()
  if (!row || row.status !== 'ok') return null
  const tokens = await unseal(env, row)
  const fresh = tokens.expires_at == null || tokens.expires_at - REFRESH_MARGIN_MS > now
  if (fresh && !force) return tokens.access_token
  if (!tokens.refresh_token) {
    await markStatus(env, userId, connectorId, 'expired')
    return null
  }
  const connector = CONNECTORS[connectorId]
  const client = await ensureClient(env, connector, deps, { userId })
  try {
    const j = await tokenRequest(fetchFn, client, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, resource: client.resource })
    const next = toStored(j, now, tokens)
    await saveTokens(env, userId, connectorId, next, null)
    return next.access_token
  } catch (e) {
    if (e?.code === 'invalid_grant' || e?.code === 'invalid_client') {
      await markStatus(env, userId, connectorId, 'expired')
      return null
    }
    throw e
  }
}

export async function listConnections(env, userId, { role = null } = {}) {
  await ensureTables(env.DB)
  const { results } = await env.DB.prepare('SELECT connector_id, account_label, status, connected_at FROM mcp_connections WHERE user_id = ?').bind(userId).all()
  const byId = new Map((results || []).map((r) => [r.connector_id, r]))
  const { results: customRows } = await env.DB.prepare('SELECT connector_id, client_id FROM mcp_user_oauth_clients WHERE user_id = ?').bind(userId).all()
  const customById = new Map((customRows || []).map((r) => [r.connector_id, r.client_id]))
  const maskId = (v) => (v && v.length > 8 ? `${v.slice(0, 6)}…${v.slice(-3)}` : v || null)
  // Same service account linked to another VEGR.AI user (2026-12-04): the service links the account
  // signed in in that browser, so an admin connecting for someone else, or two people on one
  // computer, links the wrong one. Only a yes/no comes back — never who the other user is.
  const shared = new Set()
  for (const r of results || []) {
    if (!r.account_label) continue
    const other = await env.DB.prepare(
      "SELECT 1 AS x FROM mcp_connections WHERE connector_id = ? AND lower(account_label) = lower(?) AND user_id <> ? AND status = 'ok' LIMIT 1",
    ).bind(r.connector_id, r.account_label, userId).first()
    if (other) shared.add(r.connector_id)
  }
  return Object.values(CONNECTORS).filter((c) => connectorVisible(c, role) || byId.has(c.id)).map((c) => {
    const r = byId.get(c.id)
    const customId = customById.get(c.id) || null
    return {
      id: c.id,
      label: c.label,
      readOnly: true,
      ...(c.supportsApiKey ? { supportsApiKey: true } : {}),
      ...(c.supportsCustomOAuth ? { supportsCustomOAuth: true, hasCustomOAuth: Boolean(customId), customClientId: maskId(customId) } : {}),
      connected: !!r && r.status === 'ok',
      status: r ? r.status : 'none',
      accountLabel: r?.account_label || null,
      connectedAt: r?.connected_at || null,
      linkedElsewhere: shared.has(c.id),
    }
  })
}

export async function disconnect(env, userId, connectorId, deps = {}) {
  const fetchFn = deps.fetch || fetch
  await ensureTables(env.DB)
  const row = await env.DB.prepare('SELECT * FROM mcp_connections WHERE user_id = ? AND connector_id = ?').bind(userId, connectorId).first()
  if (!row) return { removed: false, revoked: false }
  const connector = CONNECTORS[connectorId]
  let revoked = false
  try {
    const stored = await unseal(env, row).catch(() => null)
    const isApiKey = stored?.scope === 'api_key'
    const client = !isApiKey && connector ? await env.DB.prepare('SELECT * FROM mcp_connector_clients WHERE connector_id = ?').bind(connectorId).first() : null
    if (client?.revocation_endpoint) {
      if (connector.revoke === 'bearer') {
        // A fresh access token (refreshed if it ran out); an expired connection has none, and its
        // refresh token is already dead at the service.
        const access = await getAccessToken(env, userId, connectorId, deps).catch(() => null)
        if (access) {
          const r = await fetchFn(client.revocation_endpoint, { method: 'POST', headers: { Authorization: `Bearer ${access}` } })
          revoked = r.ok
          if (!r.ok) console.error(`[connectors] revoke ${connectorId} HTTP ${r.status}`, (await r.text().catch(() => '')).slice(0, 200))
        }
      } else {
        const tokens = await unseal(env, row)
        const sent = [tokens.refresh_token, tokens.access_token].filter(Boolean)
        let ok = sent.length > 0
        for (const t of sent) {
          const r = await fetchFn(client.revocation_endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ token: t, client_id: client.client_id }).toString(),
          })
          if (!r.ok) { ok = false; console.error(`[connectors] revoke ${connectorId} HTTP ${r.status}`, (await r.text().catch(() => '')).slice(0, 200)) }
        }
        revoked = ok
      }
    }
  } catch (e) { console.error(`[connectors] revoke ${connectorId} failed`, e?.message || e) }
  if (revoked) console.log(`[connectors] revoked ${connectorId} for user ${userId}`)
  // Removed on our side whatever the service answered: the person asked to be disconnected.
  await env.DB.prepare('DELETE FROM mcp_connections WHERE user_id = ? AND connector_id = ?').bind(userId, connectorId).run()
  forgetTools(userId, connectorId)
  return { removed: true, revoked }
}

// ── a minimal MCP client (Streamable HTTP) ───────────────────────────────
export function parseSse(text) {
  const out = []
  for (const block of String(text || '').split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n')
    if (!data) continue
    try { out.push(JSON.parse(data)) } catch { /* not JSON */ }
  }
  return out
}

function withTimeout(promise, ms, label = 'MCP request') {
  if (!Number.isFinite(ms) || ms <= 0) return promise
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ConnectorError(`${label} timed out after ${ms} ms`, 'timeout')), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

async function rpc(fetchFn, url, headers, msg, timeoutMs = CONNECTOR_CALL_TIMEOUT_MS) {
  const signal = typeof AbortSignal?.timeout === 'function' && Number.isFinite(timeoutMs) && timeoutMs > 0
    ? AbortSignal.timeout(timeoutMs)
    : undefined
  const res = await withTimeout(
    fetchFn(url, { method: 'POST', headers, body: JSON.stringify(msg), ...(signal ? { signal } : {}) }),
    timeoutMs,
    `MCP ${msg?.method || 'rpc'}`,
  )
  if (res.status === 401 || res.status === 403) throw new ConnectorError(`MCP server answered HTTP ${res.status}`, 'unauthorized')
  const text = await withTimeout(res.text(), timeoutMs, 'MCP response body')
  if (!res.ok) throw new ConnectorError(`MCP server answered HTTP ${res.status}: ${text.slice(0, 200)}`, 'mcp_http')
  const ct = res.headers.get('content-type') || ''
  let msgs
  try { msgs = ct.includes('text/event-stream') ? parseSse(text) : [JSON.parse(text)] } catch { msgs = [] }
  const hit = msgs.flat().find((m) => m && m.id === msg.id)
  if (!hit) throw new ConnectorError('MCP server sent no answer to the request.', 'mcp_protocol')
  if (hit.error) throw new ConnectorError(`MCP error: ${hit.error.message || JSON.stringify(hit.error)}`, 'mcp_error')
  return { result: hit.result, sessionId: res.headers.get('mcp-session-id') }
}

/** Opens one MCP session, runs `work(call)`, closes it. */
export async function mcpSession(fetchFn, url, token, work, { timeoutMs = CONNECTOR_CALL_TIMEOUT_MS } = {}) {
  const base = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` }
  const init = await rpc(fetchFn, url, base, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO } }, timeoutMs)
  const headers = {
    ...base,
    'MCP-Protocol-Version': init.result?.protocolVersion || PROTOCOL_VERSION,
    ...(init.sessionId ? { 'Mcp-Session-Id': init.sessionId } : {}),
  }
  await withTimeout(
    fetchFn(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }),
    timeoutMs,
    'MCP initialized notification',
  ).catch(() => {})
  let id = 1
  try {
    return await work(async (method, params) => (await rpc(fetchFn, url, headers, { jsonrpc: '2.0', id: ++id, method, params }, timeoutMs)).result)
  } finally {
    if (init.sessionId) fetchFn(url, { method: 'DELETE', headers }).catch(() => {})
  }
}

export async function listServerTools(fetchFn, url, token, { timeoutMs = CONNECTOR_DISCOVERY_TIMEOUT_MS } = {}) {
  return mcpSession(fetchFn, url, token, async (call) => {
    const all = []
    let cursor
    for (let page = 0; page < 5; page++) {
      const r = await call('tools/list', cursor ? { cursor } : {})
      all.push(...(Array.isArray(r?.tools) ? r.tools : []))
      cursor = r?.nextCursor
      if (!cursor) break
    }
    return all
  }, { timeoutMs })
}

/** Call a single tool on a connected remote MCP server (used by non-Claude / Azure chat loops). */
export async function callServerTool(fetchFn, url, token, name, args) {
  return mcpSession(fetchFn, url, token, (call) =>
    call('tools/call', { name, arguments: args && typeof args === 'object' ? args : {} }),
  )
}

/**
 * Every tool the person's connected server offers, with its annotations and whether decision A
 * enables it. For checking a new connector before it is opened to everyone (2026-12-04).
 */
export async function describeServerTools(env, userId, connectorId, deps = {}, { full = [] } = {}) {
  const fetchFn = deps.fetch || fetch
  const c = CONNECTORS[connectorId]
  if (!c) throw new ConnectorError(`Unknown connector "${connectorId}".`, 'unknown')
  let token = await getAccessToken(env, userId, c.id, deps)
  if (!token) throw new ConnectorError(`${c.label} is not connected (or has expired).`, 'not_connected')
  let tools
  try { tools = await listServerTools(fetchFn, c.mcpUrl, token) } catch (e) {
    if (e?.code !== 'unauthorized') throw e
    token = await getAccessToken(env, userId, c.id, deps, { force: true })
    if (!token) throw new ConnectorError(`${c.label} has expired.`, 'not_connected')
    tools = await listServerTools(fetchFn, c.mcpUrl, token)
  }
  const on = new Set(readOnlyTools(tools).map((t) => t.name))
  const wanted = new Set(full)
  return tools.map((t) => ({
    name: t.name, enabled: on.has(t.name), annotations: t.annotations || null, line: shortLine(t.description),
    ...(wanted.has(t.name) ? { description: t.description || '', inputSchema: t.inputSchema || null } : {}),
  }))
}

/** Decision A: only what the server itself marks read-only. No annotation = off. */
export const readOnlyTools = (tools) => (Array.isArray(tools) ? tools : []).filter((t) => t?.name && t?.annotations?.readOnlyHint === true)

const shortLine = (d) => {
  const first = String(d || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0] || ''
  return first.length > 110 ? first.slice(0, 107) + '…' : first
}

// ── what /converse uses ──────────────────────────────────────────────────
const toolsCache = new Map() // `${userId}:${connectorId}` -> { at, tools }
const toolsInflight = new Map() // `${userId}:${connectorId}` -> Promise
function forgetTools(userId, connectorId) {
  toolsCache.delete(`${userId}:${connectorId}`)
  toolsInflight.delete(`${userId}:${connectorId}`)
}

/**
 * The person's connected services for this turn: { active: [{id, label, serverName, url, token, tools}],
 * problems: [{id, label, reason}] }. Services load in parallel with a bounded discovery timeout so
 * one slow external MCP server never stalls chat or live-voice turns.
 */
export async function loadActiveConnectors(env, userId, deps = {}) {
  const fetchFn = deps.fetch || fetch
  const now = deps.now ? deps.now() : Date.now()
  const timeoutMs = Number.isFinite(deps.discoveryTimeoutMs) ? deps.discoveryTimeoutMs : CONNECTOR_DISCOVERY_TIMEOUT_MS
  const active = []
  const problems = []
  let rows = []
  try {
    await ensureTables(env.DB)
    rows = (await env.DB.prepare('SELECT connector_id, status FROM mcp_connections WHERE user_id = ?').bind(userId).all()).results || []
  } catch (e) {
    console.error('[connectors] list failed', e?.message || e)
    return { active, problems }
  }

  const refreshConnector = (c, token, key, ts) => {
    const existing = toolsInflight.get(key)
    if (existing) return existing
    const p = (async () => {
      let curToken = token
      let tools
      try {
        tools = await listServerTools(fetchFn, c.mcpUrl, curToken, { timeoutMs })
      } catch (e) {
        if (e?.code !== 'unauthorized') throw e
        curToken = await getAccessToken(env, userId, c.id, deps, { force: true })
        if (!curToken) return { expired: true }
        tools = await listServerTools(fetchFn, c.mcpUrl, curToken, { timeoutMs })
      }
      const hit = {
        at: ts,
        tools: readOnlyTools(tools).map((t) => ({
          name: t.name,
          line: shortLine(t.description),
          description: t.description || t.name,
          inputSchema: t.inputSchema || { type: 'object', properties: {} },
        })),
      }
      toolsCache.set(key, hit)
      return { hit, token: curToken }
    })().finally(() => { toolsInflight.delete(key) })
    toolsInflight.set(key, p)
    return p
  }

  const results = await Promise.all(rows.map(async (row) => {
    const c = CONNECTORS[row.connector_id]
    if (!c) return null
    if (row.status !== 'ok') return { problem: { id: c.id, label: c.label, reason: 'expired' } }
    try {
      let token = await getAccessToken(env, userId, c.id, deps)
      if (!token) return { problem: { id: c.id, label: c.label, reason: 'expired' } }
      const key = `${userId}:${c.id}`
      let hit = toolsCache.get(key)
      const age = hit ? now - hit.at : Infinity
      if (hit && age <= TOOLS_TTL_MS) {
        // fresh cache hit (0 ms)
      } else if (hit && age <= TOOLS_STALE_MS && deps.ctx?.waitUntil) {
        // Stale-while-revalidate when a Worker ctx is available: return immediately, refresh in background
        deps.ctx.waitUntil(refreshConnector(c, token, key, now).catch((e) => {
          console.error(`[connectors] background refresh ${c.id} failed`, e?.message || e)
        }))
      } else {
        const refreshed = await refreshConnector(c, token, key, now)
        if (refreshed?.expired) return { problem: { id: c.id, label: c.label, reason: 'expired' } }
        hit = refreshed.hit
        token = refreshed.token || token
      }
      if (!hit?.tools?.length) return { problem: { id: c.id, label: c.label, reason: 'no_read_tools' } }
      return { active: { id: c.id, label: c.label, serverName: c.serverName, url: c.mcpUrl, token, tools: hit.tools } }
    } catch (e) {
      console.error(`[connectors] ${c.id} unavailable`, e?.message || e)
      return { problem: { id: c.id, label: c.label, reason: 'unreachable' } }
    }
  }))

  for (const r of results) {
    if (!r) continue
    if (r.active) active.push(r.active)
    else if (r.problem) problems.push(r.problem)
  }
  return { active, problems }
}

export const connectorServers = (conn) =>
  conn.active.map((c) => ({ type: 'url', url: c.url, name: c.serverName, authorization_token: c.token }))

/** Allowlist: everything off, then each read-only tool on (defer_loading comes from default_config). */
export const connectorToolsets = (conn) =>
  conn.active.map((c) => ({
    type: 'mcp_toolset',
    mcp_server_name: c.serverName,
    default_config: { enabled: false, defer_loading: true },
    configs: Object.fromEntries(c.tools.map((t) => [t.name, { enabled: true }])),
  }))

const PROBLEM_TEXT = {
  expired: 'the connection has expired: tell the person to connect it again under Tilkoblinger (vegr.ai/?view=connections)',
  unreachable: 'the service could not be reached this turn: say so if the person asks for it',
  no_read_tools: 'the service offers no read-only tools',
}

export function connectorCatalogBlock(conn) {
  if (!conn.active.length && !conn.problems.length) return ''
  let s = '\n\nConnected services — the person\'s own accounts at other services, connected by them. READ ONLY in VEGR.AI: only reading tools are enabled and only read access was granted. If the person asks to change, move, delete, share, upload or create something there, say that the connection is read-only in VEGR.AI for now; do not try another way — unless a rule below names a write tool for that service (Tripletex orders and invoices: tripletex_write; Blotato posting: blotato_write).'
  for (const c of conn.active) {
    s += `\n\n${c.label} (MCP server "${c.serverName}"), ${c.tools.length} tools. Load one by its exact name with the tool search, e.g. ^(${c.serverName}_)?${c.tools[0].name}$. When a ${c.label} tool and a VEGR.AI tool share a name, use the one from "${c.serverName}" for ${c.label} content.\n`
    s += c.tools.map((t) => `- ${t.name}${t.line ? `: ${t.line}` : ''}`).join('\n')
  }
  for (const p of conn.problems) s += `\n\n${p.label}: ${PROBLEM_TEXT[p.reason] || p.reason}.`
  return s
}

/** For models on the OpenAI-compatible /converse loop (OpenAI, Azure, Grok, Gemini, Kimi):
 *  connected services are exposed as prefixed function tools (`<serverName>__<toolName>`) via search_tools. */
export function connectorCompatCatalogBlock(conn) {
  if (!conn || (!conn.active?.length && !conn.problems?.length)) return ''
  let s = '\n\nConnected services — the person\'s own accounts at other services, connected by them. READ ONLY in VEGR.AI: only reading tools are enabled. Load any tool below with search_tools before calling it (their names are prefixed with `<service>__`).'
  for (const c of conn.active || []) {
    s += `\n\n${c.label} (${c.tools.length} tools, prefix "${c.serverName}__"):\n`
    s += c.tools.map((t) => `- ${c.serverName}__${t.name}${t.line ? `: ${t.line}` : ''}`).join('\n')
  }
  for (const p of conn.problems || []) s += `\n\n${p.label}: ${PROBLEM_TEXT[p.reason] || p.reason}.`
  return s
}

/** Legacy fallback note (kept exported for compatibility). */
export function connectorCompatNote(conn) {
  if (!conn.active.length) return ''
  return `\n\nThe person has connected ${conn.active.map((c) => c.label).join(', ')}, but connected services work only with the Claude models in this chat. If they ask for it, tell them to switch the model to a Claude model.`
}
