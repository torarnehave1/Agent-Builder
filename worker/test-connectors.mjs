// connectors.js (2026-12-03): discovery → registration → PKCE sign-in → encrypted tokens → refresh →
// read-only toolset → disconnect, against a fake Dropbox (fetch) and a real SQLite standing in for D1.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  CONNECTORS, startConnect, finishConnect, connectWithApiKey, getAccessToken, listConnections, disconnect,
  loadActiveConnectors, connectorServers, connectorToolsets, connectorCatalogBlock,
  parseSse, readOnlyTools, safeReturnTo, b64url, accountLabelFrom, connectorVisible,
} from './connectors.js'
import { textifyForeignServerCalls } from './converse-messages.js'

// ── a D1 look-alike over node:sqlite (D1's ?1 placeholders become positional) ──
function d1() {
  const db = new DatabaseSync(':memory:')
  const prep = (sql, args) => {
    const order = []
    const plain = sql.replace(/\?(\d+)/g, (_, n) => { order.push(Number(n) - 1); return '?' })
    const vals = order.length ? order.map((i) => args[i]) : args
    return { st: db.prepare(plain), vals: vals.map((v) => (v === undefined ? null : v)) }
  }
  return {
    raw: db,
    prepare(sql) {
      let args = []
      const api = {
        bind(...a) { args = a; return api },
        async run() { const { st, vals } = prep(sql, args); st.run(...vals); return { success: true } },
        async first() { const { st, vals } = prep(sql, args); return st.get(...vals) ?? null },
        async all() { const { st, vals } = prep(sql, args); return { results: st.all(...vals) } },
      }
      return api
    },
  }
}

// ── a fake Dropbox: MCP server + authorization server ──
const MCP = 'https://mcp.dropbox.com/mcp'
const calls = []
let tokenSeq = 0
let refreshBroken = false
let refreshRevoked = false
const issued = new Map() // access token -> valid
function fakeFetch(url, init = {}) {
  const u = String(url)
  const method = init.method || 'GET'
  calls.push({ u, method, body: init.body, headers: init.headers })
  const json = (o, status = 200, headers = {}) => Promise.resolve(new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', ...headers } }))
  if (u === MCP && method === 'POST') {
    const auth = init.headers?.Authorization || ''
    const tok = auth.replace(/^Bearer /, '')
    if (!tok || !issued.get(tok)) {
      return Promise.resolve(new Response('missing bearer token', { status: 401, headers: { 'www-authenticate': 'Bearer resource_metadata="https://mcp.dropbox.com/.well-known/oauth-protected-resource/mcp"' } }))
    }
    const msg = JSON.parse(init.body)
    if (msg.method === 'initialize') return json({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }, 200, { 'mcp-session-id': 'sess-1' })
    if (!msg.id) return Promise.resolve(new Response(null, { status: 202 }))
    assert.equal(init.headers['Mcp-Session-Id'], 'sess-1', 'session id sent after initialize')
    let result
    if (msg.method === 'tools/list') {
      result = { tools: [
        { name: 'search', description: 'Search files. More text.', annotations: { readOnlyHint: true } },
        { name: 'list_folder', description: 'List a folder.', annotations: { readOnlyHint: true } },
        { name: 'delete', description: 'Delete a file.', annotations: { destructiveHint: true } },
        { name: 'create_shared_link', description: 'Share.' },
      ] }
    } else if (msg.method === 'tools/call') {
      result = { content: [{ type: 'text', text: '{"name":"Test Person","email":"person@example.com"}' }] }
    }
    // Answer as an event stream, the way a Streamable HTTP server may.
    return Promise.resolve(new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
  }
  if (u === MCP && method === 'DELETE') return Promise.resolve(new Response(null, { status: 204 }))
  if (u === 'https://mcp.dropbox.com/.well-known/oauth-protected-resource/mcp') {
    return json({ resource: MCP, authorization_servers: ['https://www.dropbox.com'] })
  }
  if (u === 'https://www.dropbox.com/.well-known/oauth-authorization-server') {
    return json({
      issuer: 'https://www.dropbox.com',
      authorization_endpoint: 'https://www.dropbox.com/oauth2/authorize',
      token_endpoint: 'https://api.dropboxapi.com/oauth2/token',
      revocation_endpoint: 'https://api.dropboxapi.com/2/auth/token/revoke',
      registration_endpoint: 'https://www.dropbox.com/oauth2/register',
      code_challenge_methods_supported: ['plain', 'S256'],
    })
  }
  if (u === 'https://www.dropbox.com/oauth2/register') {
    const reg = JSON.parse(init.body)
    assert.equal(reg.token_endpoint_auth_method, 'none', 'registers as a public client')
    assert.deepEqual(reg.redirect_uris, ['https://agent.vegvisr.org/connectors/callback'])
    return json({ client_id: 'client-abc' }, 201)
  }
  if (u === 'https://api.dropboxapi.com/oauth2/token') {
    const p = new URLSearchParams(init.body)
    if (p.get('grant_type') === 'authorization_code') {
      assert.equal(p.get('code'), 'the-code')
      assert.equal(p.get('client_id'), 'client-abc')
      assert.equal(p.get('client_secret'), expectSecret, 'secret sent only for the pre-registered app')
      assert.ok(p.get('code_verifier'), 'PKCE verifier sent')
      lastVerifier = p.get('code_verifier')
    } else {
      assert.equal(p.get('grant_type'), 'refresh_token')
      assert.equal(p.get('refresh_token'), 'refresh-1')
      if (refreshBroken || refreshRevoked) return json({ error: 'invalid_grant', error_description: 'revoked' }, 400)
    }
    const access = `access-${++tokenSeq}`
    issued.set(access, true)
    return json({ access_token: access, expires_in: 14400, ...(p.get('grant_type') === 'authorization_code' ? { refresh_token: 'refresh-1' } : {}) })
  }
  if (u === 'https://api.dropboxapi.com/2/auth/token/revoke') {
    // Like the real one: the token in the Authorization header, never a form body (HTTP 400).
    const tok = (init.headers?.Authorization || '').replace(/^Bearer /, '')
    if (init.body || !tok) return Promise.resolve(new Response('Error in call to API function "auth/token/revoke": Invalid authorization value in HTTP header/URL parameter', { status: 400 }))
    if (!issued.get(tok)) return json({ error: { '.tag': 'invalid_access_token' } }, 401)
    for (const k of issued.keys()) issued.set(k, false)
    refreshRevoked = true
    return Promise.resolve(new Response('null', { status: 200, headers: { 'content-type': 'application/json' } }))
  }
  throw new Error(`unexpected fetch ${method} ${u}`)
}
let lastVerifier = null
let expectSecret = 'app-secret'

let clock = 1_800_000_000_000
const deps = { fetch: fakeFetch, now: () => clock }
const env = { DB: d1(), INTERNAL_SHARED_SECRET: 'test-secret-for-connectors', DROPBOX_APP_KEY: 'client-abc', DROPBOX_APP_SECRET: 'app-secret' }

// 0. Dropbox uses VEGR.AI's own app (Dropbox refuses registration): without its key, a clear error.
await assert.rejects(startConnect({ ...env, DROPBOX_APP_KEY: undefined }, 'user-1', 'dropbox', null, deps), (e) => e.code === 'config' && /DROPBOX_APP_KEY/.test(e.message))

// 1. Start: registers once, keeps state + verifier on the server, asks for read scopes only.
const { authorizeUrl } = await startConnect(env, 'user-1', 'dropbox', 'https://vegr.ai/?view=keys', deps)
const au = new URL(authorizeUrl)
assert.equal(au.origin + au.pathname, 'https://www.dropbox.com/oauth2/authorize')
assert.equal(au.searchParams.get('client_id'), 'client-abc')
assert.equal(au.searchParams.get('code_challenge_method'), 'S256')
assert.equal(au.searchParams.get('token_access_type'), 'offline')
assert.equal(au.searchParams.get('force_reapprove'), 'true', 'approval page shown on every connect')
assert.equal(au.searchParams.get('resource'), MCP)
assert.ok(!au.searchParams.get('scope').split(' ').some((s) => s.endsWith('.write')), 'no write scope asked for')
assert.ok(!authorizeUrl.includes('user-1'), 'the user id is not in the URL')
const state = au.searchParams.get('state')
assert.ok(state.length >= 40, 'random state')
await startConnect(env, 'user-1', 'dropbox', null, deps)
assert.equal(calls.filter((c) => c.u.endsWith('/oauth2/register')).length, 0, 'pre-registered app: no registration call')
assert.equal(calls.filter((c) => c.u.endsWith('/oauth-protected-resource/mcp')).length, 1, 'endpoints discovered once, reused')
assert.ok(!JSON.stringify(env.DB.raw.prepare('SELECT * FROM mcp_connector_clients').all()).includes('app-secret'), 'app secret not stored in D1')
await assert.rejects(startConnect(env, 'user-1', 'nope', null, deps), /Unknown connector/)

// 2. Callback: unknown state refused; the real one exchanges the code with the verifier, once.
await assert.rejects(finishConnect(env, new URLSearchParams({ state: 'forged', code: 'x' }), deps), /unknown or already used/)
const done = await finishConnect(env, new URLSearchParams({ state, code: 'the-code' }), deps)
assert.equal(done.connectorId, 'dropbox')
assert.equal(done.userId, 'user-1')
assert.equal(done.returnTo, 'https://vegr.ai/?view=keys')
assert.equal(done.accountLabel, 'person@example.com')
const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(lastVerifier)))
assert.equal(challenge, au.searchParams.get('code_challenge'), 'verifier matches the challenge sent')
await assert.rejects(finishConnect(env, new URLSearchParams({ state, code: 'the-code' }), deps), /already used/, 'state is single-use')

// Tokens are not stored in clear text.
const row = env.DB.raw.prepare('SELECT * FROM mcp_connections').get()
assert.ok(!row.ciphertext.includes('access-1') && !JSON.stringify(row).includes('refresh-1'), 'tokens encrypted at rest')

// 3. Status.
const list = await listConnections(env, 'user-1')
assert.deepEqual(list.find((c) => c.id === 'dropbox'), { id: 'dropbox', label: 'Dropbox', readOnly: true, connected: true, status: 'ok', accountLabel: 'person@example.com', connectedAt: list[0].connectedAt, linkedElsewhere: false })
assert.equal((await listConnections(env, 'someone-else'))[0].connected, false, 'another person sees no connection')

// 3b. The same Dropbox account linked to a second VEGR.AI user: both are told, neither learns who.
{
  const ins = (u, label, status = 'ok') => env.DB.raw.prepare("INSERT INTO mcp_connections (user_id, connector_id, iv, ciphertext, account_label, status) VALUES (?, 'dropbox', 'iv', 'ct', ?, ?)").run(u, label, status)
  ins('user-2', 'PERSON@example.com')
  const one = (await listConnections(env, 'user-1')).find((c) => c.id === 'dropbox')
  const two = (await listConnections(env, 'user-2')).find((c) => c.id === 'dropbox')
  assert.equal(one.linkedElsewhere, true, 'user-1 is told the account is linked elsewhere (case ignored)')
  assert.equal(two.linkedElsewhere, true, 'and so is user-2')
  assert.ok(!JSON.stringify(one).includes('user-2'), 'the other user is not named')
  env.DB.raw.prepare("UPDATE mcp_connections SET status = 'expired' WHERE user_id = 'user-2'").run()
  assert.equal((await listConnections(env, 'user-1')).find((c) => c.id === 'dropbox').linkedElsewhere, false, 'an expired link elsewhere does not count')
  env.DB.raw.prepare("DELETE FROM mcp_connections WHERE user_id = 'user-2'").run()
  ins('user-3', 'other@example.com')
  assert.equal((await listConnections(env, 'user-1')).find((c) => c.id === 'dropbox').linkedElsewhere, false, 'a different account does not count')
  env.DB.raw.prepare("DELETE FROM mcp_connections WHERE user_id = 'user-3'").run()
}

// 4. /converse: only read-only tools are enabled; the server gets the person's token.
const conn = await loadActiveConnectors(env, 'user-1', deps)
assert.equal(conn.active.length, 1)
assert.deepEqual(conn.active[0].tools.map((t) => t.name), ['search', 'list_folder'], 'write tools and unannotated tools left out')
assert.deepEqual(connectorServers(conn), [{ type: 'url', url: MCP, name: 'dropbox', authorization_token: 'access-1' }])
assert.deepEqual(connectorToolsets(conn), [{
  type: 'mcp_toolset', mcp_server_name: 'dropbox',
  default_config: { enabled: false, defer_loading: true },
  configs: { search: { enabled: true }, list_folder: { enabled: true } },
}])
const block = connectorCatalogBlock(conn)
assert.match(block, /READ ONLY/)
assert.match(block, /- list_folder: List a folder\./)
assert.ok(!/delete/.test(block.split('READ ONLY')[1].split('Dropbox (MCP')[1]), 'delete not in the catalogue')
assert.deepEqual((await loadActiveConnectors(env, 'someone-else', deps)).active, [], 'nobody else gets the connection')

// 5. Refresh shortly before expiry; a revoked refresh token marks the connection expired.
clock += 14400 * 1000 - 60_000
assert.equal(await getAccessToken(env, 'user-1', 'dropbox', deps), 'access-2', 'refreshed near expiry')
clock += 14400 * 1000
refreshBroken = true
assert.equal(await getAccessToken(env, 'user-1', 'dropbox', deps), null, 'revoked → null')
assert.equal((await listConnections(env, 'user-1'))[0].status, 'expired')
const expired = await loadActiveConnectors(env, 'user-1', deps)
assert.equal(expired.active.length, 0)
assert.deepEqual(expired.problems, [{ id: 'dropbox', label: 'Dropbox', reason: 'expired' }])
assert.match(connectorCatalogBlock(expired), /connect it again/)

// 6. Disconnect deletes; an expired connection has nothing left to revoke.
assert.deepEqual(await disconnect(env, 'user-1', 'dropbox', deps), { removed: true, revoked: false })
assert.equal((await listConnections(env, 'user-1'))[0].connected, false)
assert.deepEqual(await disconnect(env, 'user-1', 'dropbox', deps), { removed: false, revoked: false }, 'nothing to remove twice')

// 6b. A live connection whose access token ran out: refreshed, then revoked with a Bearer header,
// which also kills the refresh token at Dropbox (found live 2026-12-03: a form body got HTTP 400).
refreshBroken = false
const st2 = new URL((await startConnect(env, 'user-1', 'dropbox', null, deps)).authorizeUrl).searchParams.get('state')
await finishConnect(env, new URLSearchParams({ state: st2, code: 'the-code' }), deps)
clock += 14400 * 1000 + 1
const revokesBefore = calls.filter((c) => c.u.endsWith('/token/revoke')).length
assert.deepEqual(await disconnect(env, 'user-1', 'dropbox', deps), { removed: true, revoked: true })
const rev = calls.filter((c) => c.u.endsWith('/token/revoke')).slice(revokesBefore)
assert.equal(rev.length, 1, 'one revoke call')
assert.match(rev[0].headers.Authorization, /^Bearer access-\d+$/, 'token in the Authorization header')
assert.ok(!rev[0].body, 'no form body')
assert.ok(refreshRevoked, 'refresh token dead at Dropbox')
assert.equal((await listConnections(env, 'user-1'))[0].connected, false)
refreshRevoked = false

// 7. Expired sign-in and a denied consent come back with the connector named.
const late = new URL((await startConnect(env, 'user-1', 'dropbox', null, deps)).authorizeUrl).searchParams.get('state')
clock += 11 * 60_000
await assert.rejects(finishConnect(env, new URLSearchParams({ state: late, code: 'x' }), deps), (e) => e.code === 'expired' && e.connectorId === 'dropbox')
const denied = new URL((await startConnect(env, 'user-1', 'dropbox', null, deps)).authorizeUrl).searchParams.get('state')
await assert.rejects(finishConnect(env, new URLSearchParams({ state: denied, error: 'access_denied' }), deps), (e) => e.code === 'access_denied')

// 8. Small pure helpers.
assert.deepEqual(parseSse('event: message\ndata: {"a":1}\n\ndata: {"b":2}\n\n'), [{ a: 1 }, { b: 2 }])
assert.deepEqual(readOnlyTools([{ name: 'a', annotations: { readOnlyHint: true } }, { name: 'b', annotations: { readOnlyHint: false } }, { name: 'c' }]).map((t) => t.name), ['a'])
assert.equal(safeReturnTo('https://evil.example/x'), null)
assert.equal(safeReturnTo('http://vegr.ai/'), null, 'http only for localhost')
assert.equal(safeReturnTo('https://vegr.ai/?view=keys'), 'https://vegr.ai/?view=keys')
assert.equal(accountLabelFrom({ content: [{ type: 'text', text: 'no address' }] }), null)
assert.ok(CONNECTORS.dropbox.scopes.every((s) => s.endsWith('.read')), 'Dropbox: read scopes only')

// 9. A conversation holding Dropbox calls, after Dropbox is disconnected.
const history = [
  { role: 'user', content: 'list' },
  { role: 'assistant', content: [
    { type: 'thinking', thinking: 't', signature: 's' },
    { type: 'mcp_tool_use', id: 'mcptoolu_D', name: 'list_folder', server_name: 'dropbox', input: { path: '' } },
    { type: 'mcp_tool_result', tool_use_id: 'mcptoolu_D', is_error: false, content: [{ type: 'text', text: '/Photos' }] },
    { type: 'mcp_tool_use', id: 'mcptoolu_V', name: 'graph_index', server_name: 'vegr', input: {} },
    { type: 'mcp_tool_result', tool_use_id: 'mcptoolu_V', is_error: false, content: [{ type: 'text', text: 'ok' }] },
  ] },
]
const kept = textifyForeignServerCalls(history, new Set(['vegr', 'dropbox']))
assert.equal(kept, history, 'connected: unchanged')
const gone = textifyForeignServerCalls(history, new Set(['vegr']))
const a = gone[1].content
assert.ok(!a.some((b) => b.type === 'mcp_tool_use' && b.server_name === 'dropbox'), 'dropbox call removed')
assert.ok(a.some((b) => b.type === 'text' && b.text.includes('/Photos')), 'its result kept as text')
assert.ok(a.some((b) => b.id === 'mcptoolu_V') && a.some((b) => b.tool_use_id === 'mcptoolu_V'), 'vegr call untouched')
assert.equal(a[0].type, 'thinking', 'thinking stays first')

// 10. A service that accepts registration (no pre-registered app): registered once as a public client.
{
  const saved = CONNECTORS.dropbox.staticClient
  delete CONNECTORS.dropbox.staticClient
  expectSecret = null
  const env2 = { DB: d1(), INTERNAL_SHARED_SECRET: 'x' }
  const before = calls.filter((c) => c.u.endsWith('/oauth2/register')).length
  const s1 = new URL((await startConnect(env2, 'u2', 'dropbox', null, deps)).authorizeUrl).searchParams.get('state')
  await startConnect(env2, 'u2', 'dropbox', null, deps)
  assert.equal(calls.filter((c) => c.u.endsWith('/oauth2/register')).length - before, 1, 'registered once, reused')
  refreshBroken = false
  const r = await finishConnect(env2, new URLSearchParams({ state: s1, code: 'the-code' }), deps)
  assert.equal(r.userId, 'u2')
  CONNECTORS.dropbox.staticClient = saved
}

// ── Tripletex probe phase (2026-12-04): Superadmin only, and no empty scope sent ──
{
  assert.equal(connectorVisible(CONNECTORS.tripletex, null), false, 'a normal user does not see Tripletex')
  assert.equal(connectorVisible(CONNECTORS.tripletex, 'Superadmin'), true, 'Superadmin sees Tripletex')
  assert.equal(connectorVisible(CONNECTORS.dropbox, null), true, 'everyone sees Dropbox')
  assert.ok(!(await listConnections(env, 'user-1')).some((c) => c.id === 'tripletex'), 'not listed for a normal user')
  assert.ok((await listConnections(env, 'user-1', { role: 'Superadmin' })).some((c) => c.id === 'tripletex'), 'listed for Superadmin')
  await assert.rejects(startConnect(env, 'user-1', 'tripletex', null, deps), /Unknown connector/, 'a normal user cannot start it')
  // Empty scopes: no scope parameter at all (a "scope=" with nothing in it can be refused).
  const saved = CONNECTORS.dropbox.scopes
  CONNECTORS.dropbox.scopes = []
  const u = new URL((await startConnect(env, 'user-1', 'dropbox', null, deps)).authorizeUrl)
  assert.equal(u.searchParams.has('scope'), false, 'no scope parameter when none are asked for')
  CONNECTORS.dropbox.scopes = saved
}

// ── Blotato MCP (2026-12-12): Superadmin probe phase + API key connect ──
{
  assert.equal(connectorVisible(CONNECTORS.blotato, null), false, 'a normal user does not see Blotato')
  assert.equal(connectorVisible(CONNECTORS.blotato, 'Superadmin'), true, 'Superadmin sees Blotato')
  assert.equal(CONNECTORS.blotato.supportsApiKey, true, 'Blotato supports API key')
  const blotatoFetch = async (url, init = {}) => {
    assert.equal(String(url), 'https://mcp.blotato.com/mcp')
    const auth = init.headers?.Authorization || ''
    if (auth !== 'Bearer blotato-test-key') return new Response('Unauthorized', { status: 401 })
    const msg = JSON.parse(init.body || '{}')
    if (msg.method === 'initialize') {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'mcp-session-id': 'blotato-sess-1' },
      })
    }
    if (!msg.id) return new Response(null, { status: 202 })
    if (msg.method === 'tools/list') {
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            { name: 'blotato_list_accounts', description: 'List connected social accounts.', annotations: { readOnlyHint: true } },
            { name: 'blotato_create_post', description: 'Publish a social post.', annotations: { readOnlyHint: false } },
          ],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(null, { status: 204 })
  }
  const blotatoDeps = { fetch: blotatoFetch, now: () => 1_700_000_000_000 }
  await assert.rejects(connectWithApiKey(env, 'user-1', 'blotato', 'blotato-test-key', blotatoDeps), /Unknown connector/, 'normal user cannot connect Blotato')
  await assert.rejects(connectWithApiKey(env, 'user-1', 'blotato', 'bad-key', blotatoDeps, { role: 'Superadmin' }), (e) => e.code === 'unauthorized', 'bad key rejected')
  const connected = await connectWithApiKey(env, 'user-1', 'blotato', 'blotato-test-key', blotatoDeps, { role: 'Superadmin' })
  assert.equal(connected.connected, true)
  assert.equal(connected.toolCount, 2)
  assert.equal(connected.readOnlyCount, 1)
  const listed = (await listConnections(env, 'user-1', { role: 'Superadmin' })).find((c) => c.id === 'blotato')
  assert.equal(listed.connected, true)
  assert.equal(listed.supportsApiKey, true)
  assert.equal(await getAccessToken(env, 'user-1', 'blotato', blotatoDeps), 'blotato-test-key')
  const disc = await disconnect(env, 'user-1', 'blotato', blotatoDeps)
  assert.equal(disc.removed, true)
  assert.equal(disc.revoked, false)
}

// ── 9. Timeout isolation: a hanging connector fails fast and never stalls /converse ──
{
  const fastFetch = async (url, init = {}) => {
    const u = String(url)
    if (u === 'https://mcp.blotato.com/mcp') {
      const msg = JSON.parse(init.body || '{}')
      if (msg.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }), {
          status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'b-1' },
        })
      }
      if (!msg.id) return new Response(null, { status: 202 })
      return new Response(JSON.stringify({
        jsonrpc: '2.0', id: msg.id,
        result: { tools: [{ name: 'blotato_get_user', description: 'Profile.', annotations: { readOnlyHint: true } }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(null, { status: 204 })
  }
  await connectWithApiKey(env, 'user-timeout', 'blotato', 'k-fast', { fetch: fastFetch, now: () => 1_700_000_000_000 }, { role: 'Superadmin' })
  // Simulate a slow/hanging Blotato server on a cold cache
  const hangingFetch = () => new Promise(() => {})
  const t0 = Date.now()
  const res = await loadActiveConnectors(env, 'user-timeout', {
    fetch: hangingFetch,
    now: () => 1_700_000_000_000 + 20 * 60_000,
    discoveryTimeoutMs: 120,
  })
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 1000, `hanging connector must abort quickly (took ${elapsed}ms)`)
  assert.equal(res.active.length, 0)
  assert.deepEqual(res.problems, [{ id: 'blotato', label: 'Blotato', reason: 'unreachable' }])
  await disconnect(env, 'user-timeout', 'blotato', { fetch: fastFetch })
}

console.log('test-connectors: all passed')
