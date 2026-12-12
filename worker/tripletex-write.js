// tripletex-write.js — orders and invoices in Tripletex with the person's Yes/No first (architect, 2026-12-04).
//
// Why not the MCP connector: through Anthropic's MCP connector a Tripletex call runs at Anthropic before
// VEGR.AI sees it, so nothing could stop a write (decision A, 2026-12-03, keeps connectors read only).
// Here VEGR.AI itself calls Tripletex, and the approval is enforced by this worker, not left to the model:
//
//   1. tripletex_write without approvalId: the plan (tool + arguments) is checked against Tripletex's own
//      schema and STORED here. Nothing is sent to Tripletex. The model shows the plan and asks.
//   2. tripletex_write with approvalId: runs only when
//        - the plan belongs to this person and this chat,
//        - it was made in an EARLIER message than the one being answered now (the person has had the plan
//          in front of them and written back — the model cannot plan and run in one go),
//        - the person's new message reads as a yes (and not as a no),
//        - it is less than 30 minutes old and has not been run before.
//      The stored arguments are what runs; arguments passed with the approval are ignored, so what the
//      person approved is exactly what Tripletex gets. confirm:true (Tripletex's own guard) is set here.
//
// First slice: the invoicing flow Tripletex itself describes — execute_order → invoice_order → send_invoice.

import { CONNECTORS, getAccessToken, mcpSession } from './connectors.js'

export const TRIPLETEX_WRITE_TOOLS = ['execute_order', 'invoice_order', 'send_invoice']
export const APPROVAL_TTL_MS = 30 * 60_000

const YES = /\b(ja|jepp|jo|yes|ok|okay|godkjenn\w*|godtatt|bekreft\w*|publiser\w*|kjør|gjør det|send den|send det|lag den|lag det|go|approved?|confirm\w*|publish)\b/i
const NO = /\b(nei|no|ikke|ikkje|avbryt|stopp|vent|cancel|stop|don'?t|wait)\b/i

/** The person's message in this turn reads as a yes and not as a no. */
export function readsAsYes(text) {
  const t = String(text || '').trim()
  if (!t) return false
  return YES.test(t) && !NO.test(t)
}

export const TRIPLETEX_WRITE = {
  name: 'tripletex_write',
  description: "Create or change a sales order, turn an order into an invoice, or send an invoice in the person's Tripletex — always in two steps. Step 1: call without approvalId; nothing is done in Tripletex, the plan is stored and an approvalId comes back (or the tool's schema when the arguments do not fit). Show the person the whole plan in plain words and ask Yes or No. Step 2: only after their yes in a NEW message, call again with only action and approvalId; the stored plan runs as it was shown. A changed plan is a new step 1.",
  input_schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: TRIPLETEX_WRITE_TOOLS, description: 'execute_order: create or change an order. invoice_order: turn an open order into an invoice (posts to the ledger; can only be reversed with a credit note). send_invoice: send an invoice to the customer (cannot be unsent).' },
      arguments: { type: 'object', description: "The Tripletex tool's own arguments (step 1). Leave out confirm: it is set here after the person's yes." },
      approvalId: { type: 'string', description: "Step 2 only: the approvalId from step 1, after the person's yes in a new message." },
    },
    required: ['action'],
  },
}

export const tripletexWriteRule = `\n- Tripletex: reading goes through the Tripletex connector's read tools. Orders, invoices and sending go ONLY through tripletex_write, in its two steps: first the plan (nothing happens in Tripletex), then — after the person's yes in a new message — the approval. In the plan name the customer, every line (description, quantity, unit price, VAT), the currency, the dates, and for send_invoice the invoice number, send type and address; say that an invoice cannot be deleted (only credited) and a sent invoice cannot be unsent. Look things up with the read tools first (customer, products, VAT types, get_customer_invoice_send_types before sending). One step at a time: creating the order, invoicing it and sending it are three separate yeses. Never send an invoice the person did not ask to send.`

// ── storage ───────────────────────────────────────────────────────────────
const ready = new WeakSet()
async function ensureTable(db) {
  if (ready.has(db)) return
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS tripletex_pending (
       id TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
       tool TEXT NOT NULL, args TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER)`,
  ).run()
  ready.add(db)
}

async function serverTool(fetchFn, token, name) {
  const tools = await mcpSession(fetchFn, CONNECTORS.tripletex.mcpUrl, token, async (call) => {
    const all = []
    let cursor
    for (let page = 0; page < 10; page++) {
      const r = await call('tools/list', cursor ? { cursor } : {})
      all.push(...(Array.isArray(r?.tools) ? r.tools : []))
      cursor = r?.nextCursor
      if (!cursor) break
    }
    return all
  })
  return tools.find((t) => t.name === name) || null
}

const resultText = (r) => {
  const t = (Array.isArray(r?.content) ? r.content : []).filter((c) => c?.type === 'text').map((c) => c.text).join('\n')
  return t || (r?.structuredContent ? JSON.stringify(r.structuredContent) : '(Tripletex returned no text)')
}

/**
 * One tripletex_write call. ctx: { userId, sessionId, turnId, userText }.
 * Returns { ok, text } — text goes back to the model as the tool result.
 */
export async function runTripletexWrite(env, ctx, input, deps = {}) {
  const fetchFn = deps.fetch || fetch
  const now = deps.now ? deps.now() : Date.now()
  const getToken = deps.getToken || ((userId) => getAccessToken(env, userId, 'tripletex', deps))
  const action = String(input?.action || '')
  if (!TRIPLETEX_WRITE_TOOLS.includes(action)) {
    return { ok: false, text: `Not run: action must be one of ${TRIPLETEX_WRITE_TOOLS.join(', ')}. Nothing was done.` }
  }
  await ensureTable(env.DB)
  const token = await getToken(ctx.userId)
  if (!token) return { ok: false, text: 'Tripletex is not connected, or the connection has expired. Nothing was done. Tell the person to connect Tripletex again under Tilkoblinger (vegr.ai/?view=connections).' }

  // ── step 2: run an approved plan ──
  if (input.approvalId) {
    const p = await env.DB.prepare('SELECT * FROM tripletex_pending WHERE id = ?').bind(String(input.approvalId)).first()
    if (!p || p.user_id !== ctx.userId || p.session_id !== ctx.sessionId) {
      return { ok: false, text: 'Not run: no such plan in this chat. Nothing was done. Make the plan again (step 1).' }
    }
    if (p.tool !== action) return { ok: false, text: `Not run: that approval is for ${p.tool}, not ${action}. Nothing was done.` }
    if (p.used_at) return { ok: false, text: 'Not run: this plan has already been carried out once. Nothing more was done. A new action needs a new plan and a new yes.' }
    if (now - Number(p.created_at) > APPROVAL_TTL_MS) return { ok: false, text: 'Not run: the plan is more than 30 minutes old. Nothing was done. Check the facts again and make a new plan.' }
    if (p.turn_id === ctx.turnId) {
      return { ok: false, text: "Not run: the plan was made in this same turn, so the person has not answered it yet. Nothing was done. Show the plan, ask Yes or No, and end your turn; call with the approvalId only after their yes in a new message." }
    }
    if (!readsAsYes(ctx.userText)) {
      return { ok: false, text: "Not run: the person's latest message is not a clear yes. Nothing was done. Ask them plainly whether to go ahead with this plan (Yes / No)." }
    }
    // Claimed before the call, so a retry can never send twice.
    const claim = await env.DB.prepare('UPDATE tripletex_pending SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(now, p.id).run()
    if (claim?.meta && claim.meta.changes === 0) return { ok: false, text: 'Not run: this plan is already being carried out. Nothing more was done.' }
    // All three Tripletex write tools require confirm:true (execute_order too — the live schema has
    // required:["confirm"]; leaving it out was refused 2026-12-04). It is set here, never by the model.
    const args = { ...JSON.parse(p.args), confirm: true }
    try {
      const r = await mcpSession(fetchFn, CONNECTORS.tripletex.mcpUrl, token, (call) => call('tools/call', { name: action, arguments: args }))
      const text = resultText(r)
      console.log(`[tripletex-write] ${action} for user ${ctx.userId}: ${r?.isError ? 'refused' : 'done'}`)
      return { ok: !r?.isError, text: r?.isError ? `Tripletex refused it: ${text}` : `Done in Tripletex (${action}):\n${text}` }
    } catch (e) {
      // Unknown whether Tripletex acted: say so, so nothing is repeated blindly.
      return { ok: false, text: `The call to Tripletex failed (${e?.message || e}). It is NOT known whether ${action} was carried out: check in Tripletex (search_orders / search_invoices) before anything is tried again. This plan cannot be run again.` }
    }
  }

  // ── step 1: check and store the plan ──
  const args = input.arguments && typeof input.arguments === 'object' ? { ...input.arguments } : {}
  delete args.confirm
  const tool = await serverTool(fetchFn, token, action)
  if (!tool) return { ok: false, text: `Tripletex does not offer ${action} to this connection. Nothing was done.` }
  const props = tool.inputSchema?.properties || {}
  const missing = (tool.inputSchema?.required || []).filter((k) => k !== 'confirm' && !(k in args))
  const unknown = Object.keys(args).filter((k) => !(k in props))
  if (missing.length || unknown.length) {
    return {
      ok: false,
      text: `No plan stored: the arguments do not fit ${action}.` +
        (missing.length ? ` Missing: ${missing.join(', ')}.` : '') +
        (unknown.length ? ` Not accepted: ${unknown.join(', ')}.` : '') +
        ` Nothing was done. Tripletex's schema:\n${JSON.stringify(tool.inputSchema)}`,
    }
  }
  const id = crypto.randomUUID()
  await env.DB.prepare('DELETE FROM tripletex_pending WHERE created_at < ?').bind(now - 24 * 3600_000).run()
  await env.DB.prepare('INSERT INTO tripletex_pending (id, user_id, session_id, turn_id, tool, args, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, ctx.userId, ctx.sessionId, ctx.turnId, action, JSON.stringify(args), now).run()
  return {
    ok: true,
    text: `PLAN STORED — nothing has been done in Tripletex yet.\napprovalId: ${id}\naction: ${action}\narguments: ${JSON.stringify(args, null, 2)}\n\nNow show the person this plan in plain words and ask Yes or No, then end your turn. Only after their yes in a new message, call tripletex_write with action "${action}" and approvalId "${id}". The plan is valid for 30 minutes and runs once.`,
  }
}
