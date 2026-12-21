// One MCP request from the chat gets 60 s; transcribing a recording gets five minutes. Seen
// 2026-12-06: a repeated transcribe_contact_recording call in vegr.ai chat was cut at 60 s
// ("The operation was aborted due to timeout") and no graph was made.
import assert from 'node:assert/strict'
import { mcp, mcpTimeoutFor, MCP_TIMEOUT_MS } from './converse-compat.js'

assert.equal(MCP_TIMEOUT_MS, 60_000)
assert.equal(mcpTimeoutFor('tools/call', { name: 'transcribe_contact_recording' }), 300_000, 'transcription: five minutes')
assert.equal(mcpTimeoutFor('tools/call', { name: 'realtime_transcribe_recording' }), 300_000, 'realtime transcription: five minutes')
assert.equal(mcpTimeoutFor('tools/call', { name: 'get_graph' }), 60_000, 'another tool: one minute')
assert.equal(mcpTimeoutFor('tools/list', {}), 60_000, 'listing tools: one minute')
assert.equal(mcpTimeoutFor('tools/list', { name: 'transcribe_contact_recording' }), 60_000, 'only a call gets the long limit')
assert.equal(mcpTimeoutFor('tools/call', { name: 'constructor' }), 60_000, 'an inherited property name is not a slow tool')

// The request really carries the limit: the signal handed to fetch is not yet aborted, and the
// call goes through with the tool's own name and arguments.
let seen = null
const env = { KG_WORKER: { fetch: async (url, init) => { seen = init; return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'ok' }] } }), { status: 200 }) } } }
const r = await mcp(env, 'tok', 'tools/call', { name: 'transcribe_contact_recording', arguments: { recordingId: 'rec_1' } })
assert.equal(r.content[0].text, 'ok')
assert.ok(seen.signal instanceof AbortSignal && !seen.signal.aborted)
assert.equal(JSON.parse(seen.body).params.name, 'transcribe_contact_recording')
console.log('test-mcp-timeout: ok')
