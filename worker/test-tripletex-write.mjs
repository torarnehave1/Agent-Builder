// tripletex-write.js (2026-12-04): a plan is stored, and runs only after the person's yes in a NEW
// message — against a fake Tripletex MCP server and a real SQLite standing in for D1.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { runTripletexWrite, readsAsYes, TRIPLETEX_WRITE_TOOLS, APPROVAL_TTL_MS } from './tripletex-write.js'

function d1() {
  const db = new DatabaseSync(':memory:')
  return {
    prepare(sql) {
      let args = []
      const api = {
        bind(...a) { args = a.map((v) => (v === undefined ? null : v)); return api },
        async run() { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: r.changes } } },
        async first() { return db.prepare(sql).get(...args) ?? null },
        async all() { return { results: db.prepare(sql).all(...args) } },
      }
      return api
    },
  }
}

// ── fake Tripletex MCP ──
const MCP = 'https://mcp.tripletex.no'
const toolCalls = []
let failNextCall = false
const SCHEMAS = {
  execute_order: { type: 'object', properties: { customerName: { type: 'string' }, currency: { type: 'string' }, lines: { type: 'array' }, orderId: { type: 'integer' }, confirm: { type: 'boolean', const: true } }, required: ['confirm'], additionalProperties: {} },
  invoice_order: { type: 'object', properties: { orderId: { type: 'integer' }, invoiceDate: { type: 'string' }, confirm: { type: 'boolean', const: true } }, required: ['orderId', 'confirm'], additionalProperties: {} },
  send_invoice: { type: 'object', properties: { invoiceId: { type: 'integer' }, sendType: { type: 'string' }, confirm: { type: 'boolean', const: true } }, required: ['invoiceId', 'sendType', 'confirm'], additionalProperties: {} },
}
async function fakeFetch(url, init = {}) {
  const u = String(url)
  if (u !== MCP) throw new Error(`unexpected fetch ${u}`)
  if ((init.method || 'GET') === 'DELETE') return new Response(null, { status: 204 })
  assert.equal(init.headers.Authorization, 'Bearer tt-token', "the person's Tripletex token is used")
  const msg = JSON.parse(init.body)
  if (msg.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18' } })
  if (!msg.id) return new Response(null, { status: 202 })
  if (msg.method === 'tools/list') {
    return Response.json({ jsonrpc: '2.0', id: msg.id, result: { tools: Object.entries(SCHEMAS).map(([name, inputSchema]) => ({ name, inputSchema })) } })
  }
  if (msg.method === 'tools/call') {
    toolCalls.push(msg.params)
    if (failNextCall) { failNextCall = false; throw new Error('network gone') }
    return Response.json({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `ok ${msg.params.name}` }] } })
  }
  throw new Error(`unexpected method ${msg.method}`)
}

let clock = 1_800_000_000_000
const deps = { fetch: fakeFetch, now: () => clock, getToken: async (userId) => (userId === 'nobody' ? null : 'tt-token') }
const env = { DB: d1() }
const ctx = (turnId, userText, over = {}) => ({ userId: 'u1', sessionId: 's1', turnId, userText, ...over })

// readsAsYes
assert.ok(readsAsYes('Ja'))
assert.ok(readsAsYes('ja, send den'))
assert.ok(readsAsYes('OK'))
assert.ok(readsAsYes('Yes please'))
assert.ok(!readsAsYes('Nei'))
assert.ok(!readsAsYes('ja, men ikke send ennå'), 'a yes with a no in it is not a yes')
assert.ok(!readsAsYes('hva betyr dette?'))
assert.ok(!readsAsYes(''))

// unknown action / not connected
assert.equal((await runTripletexWrite(env, ctx('t1', ''), { action: 'delete_order' }, deps)).ok, false)
assert.match((await runTripletexWrite(env, ctx('t1', '', { userId: 'nobody' }), { action: 'execute_order' }, deps)).text, /not connected/)
assert.deepEqual(TRIPLETEX_WRITE_TOOLS, ['execute_order', 'invoice_order', 'send_invoice'])

// step 1: bad arguments → schema back, nothing stored or called
let r = await runTripletexWrite(env, ctx('t1', 'lag faktura'), { action: 'invoice_order', arguments: { order: 5 } }, deps)
assert.equal(r.ok, false)
assert.match(r.text, /Missing: orderId/)
assert.match(r.text, /Not accepted: order/)
assert.equal(toolCalls.length, 0, 'nothing sent to Tripletex in step 1')

// step 1: a good plan is stored; confirm passed by the model is dropped
r = await runTripletexWrite(env, ctx('t1', 'fakturer ordre 5'), { action: 'invoice_order', arguments: { orderId: 5, confirm: true } }, deps)
assert.equal(r.ok, true)
assert.match(r.text, /PLAN STORED — nothing has been done/)
assert.ok(!/"confirm"/.test(r.text), 'confirm is not part of the stored plan')
const id = /approvalId: (\S+)/.exec(r.text)[1]
assert.equal(toolCalls.length, 0)

// step 2 in the SAME turn is refused, even with a yes
r = await runTripletexWrite(env, ctx('t1', 'ja'), { action: 'invoice_order', approvalId: id }, deps)
assert.equal(r.ok, false)
assert.match(r.text, /same turn/)
// a new message that is not a yes is refused
r = await runTripletexWrite(env, ctx('t2', 'nei, vent'), { action: 'invoice_order', approvalId: id }, deps)
assert.match(r.text, /not a clear yes/)
// another chat or person, or another action, is refused
assert.match((await runTripletexWrite(env, ctx('t2', 'ja', { sessionId: 's2' }), { action: 'invoice_order', approvalId: id }, deps)).text, /no such plan/)
assert.match((await runTripletexWrite(env, ctx('t2', 'ja', { userId: 'u2' }), { action: 'invoice_order', approvalId: id }, deps)).text, /no such plan/)
assert.match((await runTripletexWrite(env, ctx('t2', 'ja'), { action: 'send_invoice', approvalId: id }, deps)).text, /for invoice_order/)
assert.equal(toolCalls.length, 0, 'still nothing sent')

// yes in a new message: the STORED arguments run, with confirm:true; arguments passed now are ignored
r = await runTripletexWrite(env, ctx('t2', 'Ja'), { action: 'invoice_order', approvalId: id, arguments: { orderId: 999 } }, deps)
assert.equal(r.ok, true, r.text)
assert.equal(toolCalls.length, 1)
assert.deepEqual(toolCalls[0], { name: 'invoice_order', arguments: { orderId: 5, confirm: true } })
// only once
r = await runTripletexWrite(env, ctx('t3', 'ja'), { action: 'invoice_order', approvalId: id }, deps)
assert.match(r.text, /already been carried out/)
assert.equal(toolCalls.length, 1, 'never twice')

// execute_order also gets confirm:true (the live schema requires it; refused without it 2026-12-04)
r = await runTripletexWrite(env, ctx('t4', 'lag ordre'), { action: 'execute_order', arguments: { customerName: 'Kunde AS', currency: 'NOK', lines: [{ description: 'Konsulent', count: 1 }] } }, deps)
const id2 = /approvalId: (\S+)/.exec(r.text)[1]
r = await runTripletexWrite(env, ctx('t5', 'ok'), { action: 'execute_order', approvalId: id2 }, deps)
assert.equal(r.ok, true)
assert.equal(toolCalls[1].arguments.confirm, true)

// expired plan
r = await runTripletexWrite(env, ctx('t6', 'send'), { action: 'send_invoice', arguments: { invoiceId: 7, sendType: 'EMAIL' } }, deps)
const id3 = /approvalId: (\S+)/.exec(r.text)[1]
clock += APPROVAL_TTL_MS + 1
assert.match((await runTripletexWrite(env, ctx('t7', 'ja'), { action: 'send_invoice', approvalId: id3 }, deps)).text, /more than 30 minutes/)
assert.equal(toolCalls.length, 2)

// a failed call is never retried by the same plan, and says the outcome is unknown
r = await runTripletexWrite(env, ctx('t8', 'send'), { action: 'send_invoice', arguments: { invoiceId: 7, sendType: 'EMAIL' } }, deps)
const id4 = /approvalId: (\S+)/.exec(r.text)[1]
failNextCall = true
r = await runTripletexWrite(env, ctx('t9', 'ja'), { action: 'send_invoice', approvalId: id4 }, deps)
assert.equal(r.ok, false)
assert.match(r.text, /NOT known whether send_invoice was carried out/)
assert.match((await runTripletexWrite(env, ctx('t10', 'ja'), { action: 'send_invoice', approvalId: id4 }, deps)).text, /already been carried out/)

console.log('test-tripletex-write: all passed')
