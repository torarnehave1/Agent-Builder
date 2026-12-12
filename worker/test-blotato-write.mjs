// test-blotato-write.mjs — two-step Yes/No approval for Blotato publishing and media uploads.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { runBlotatoWrite, BLOTATO_WRITE } from './blotato-write.js'

function d1() {
  const db = new DatabaseSync(':memory:')
  return {
    prepare(sql) {
      let args = []
      const api = {
        bind(...a) { args = a; return api },
        async run() {
          const r = db.prepare(sql).run(...args)
          return { success: true, meta: { changes: r.changes } }
        },
        async first() { return db.prepare(sql).get(...args) ?? null },
        async all() { return { results: db.prepare(sql).all(...args) } },
      }
      return api
    },
  }
}

const called = []
let now = 1_700_000_000_000
const fakeFetch = async (url, init = {}) => {
  assert.equal(String(url), 'https://mcp.blotato.com/mcp')
  assert.equal(init.headers?.Authorization, 'Bearer blotato-key')
  const msg = JSON.parse(init.body || '{}')
  if (msg.method === 'initialize') {
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {} } }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'mcp-session-id': 'bs-1' },
    })
  }
  if (!msg.id) return new Response(null, { status: 202 })
  if (msg.method === 'tools/list') {
    return new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [
          {
            name: 'blotato_create_post',
            description: 'Publish or schedule a social post.',
            inputSchema: {
              type: 'object',
              required: ['accountId', 'platform', 'text'],
              properties: {
                accountId: { type: 'string' },
                platform: { type: 'string' },
                text: { type: 'string' },
                mediaUrls: { type: 'array' },
              },
            },
          },
          {
            name: 'blotato_upload_media',
            description: 'Upload media.',
            inputSchema: {
              type: 'object',
              required: ['url'],
              properties: { url: { type: 'string' } },
            },
          },
        ],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (msg.method === 'tools/call') {
    called.push(msg.params)
    return new Response(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: JSON.stringify({ postSubmissionId: 'sub_123' }) }] },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return new Response(null, { status: 204 })
}

const env = { DB: d1() }
const deps = { fetch: fakeFetch, now: () => now, getToken: async () => 'blotato-key' }

// 1. Unknown action rejected.
{
  const r = await runBlotatoWrite(env, { userId: 'u1', sessionId: 's1', turnId: 't1', userText: 'post' }, { action: 'blotato_delete_account' }, deps)
  assert.equal(r.ok, false)
  assert.equal(called.length, 0)
}

// 2. Missing required fields rejected with Blotato's schema returned.
{
  const r = await runBlotatoWrite(env, { userId: 'u1', sessionId: 's1', turnId: 't1', userText: 'post' }, { action: 'blotato_create_post', arguments: { platform: 'linkedin' } }, deps)
  assert.equal(r.ok, false)
  assert.match(r.text, /Missing: accountId, text/)
  assert.equal(called.length, 0)
}

// 3. Step 1 stores the plan without calling Blotato.
const plan = await runBlotatoWrite(
  env,
  { userId: 'u1', sessionId: 's1', turnId: 't1', userText: 'Post this to LinkedIn' },
  { action: 'blotato_create_post', arguments: { accountId: '20697', platform: 'linkedin', text: 'Hello from VEGR.AI' } },
  deps,
)
assert.equal(plan.ok, true)
assert.equal(called.length, 0, 'step 1 never calls Blotato')
const approvalId = /approvalId: ([0-9a-f-]+)/.exec(plan.text)?.[1]
assert.ok(approvalId)

// 4. Cannot approve in the same turn.
{
  const r = await runBlotatoWrite(env, { userId: 'u1', sessionId: 's1', turnId: 't1', userText: 'ja' }, { action: 'blotato_create_post', approvalId }, deps)
  assert.equal(r.ok, false)
  assert.match(r.text, /same turn/)
  assert.equal(called.length, 0)
}

// 5. Cannot approve when user says no.
{
  const r = await runBlotatoWrite(env, { userId: 'u1', sessionId: 's1', turnId: 't2', userText: 'nei, vent litt' }, { action: 'blotato_create_post', approvalId }, deps)
  assert.equal(r.ok, false)
  assert.equal(called.length, 0)
}

// 6. Another user cannot approve.
{
  const r = await runBlotatoWrite(env, { userId: 'u2', sessionId: 's1', turnId: 't2', userText: 'ja' }, { action: 'blotato_create_post', approvalId }, deps)
  assert.equal(r.ok, false)
  assert.equal(called.length, 0)
}

// 7. New turn + clear yes runs the EXACT stored arguments (ignores tampered arguments).
{
  const r = await runBlotatoWrite(
    env,
    { userId: 'u1', sessionId: 's1', turnId: 't2', userText: 'Ja, publiser den!' },
    { action: 'blotato_create_post', approvalId, arguments: { accountId: '999', platform: 'x', text: 'TAMPERED' } },
    deps,
  )
  assert.equal(r.ok, true)
  assert.equal(called.length, 1)
  assert.deepEqual(called[0], {
    name: 'blotato_create_post',
    arguments: { accountId: '20697', platform: 'linkedin', text: 'Hello from VEGR.AI' },
  })
  assert.match(r.text, /sub_123/)
}

// 8. Cannot replay the same approvalId.
{
  const r = await runBlotatoWrite(env, { userId: 'u1', sessionId: 's1', turnId: 't3', userText: 'ja' }, { action: 'blotato_create_post', approvalId }, deps)
  assert.equal(r.ok, false)
  assert.match(r.text, /already been carried out/)
  assert.equal(called.length, 1)
}

assert.equal(BLOTATO_WRITE.name, 'blotato_write')
console.log('test-blotato-write: all passed')
