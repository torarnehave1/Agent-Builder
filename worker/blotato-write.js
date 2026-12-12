// blotato-write.js — publishing and media uploads in Blotato with the person's Yes/No first (2026-12-12).
//
// Follows the exact two-step worker-enforced approval model of tripletex-write.js:
//   1. blotato_write without approvalId: checks the arguments against Blotato's live MCP schema and
//      STORES the plan in D1. Nothing is sent to Blotato. The model shows the full post/plan and asks.
//   2. blotato_write with approvalId: runs only when
//        - the plan belongs to this person and this chat,
//        - it was made in an EARLIER message than the one being answered now,
//        - the person's new message reads as a yes (and not as a no),
//        - it is less than 30 minutes old and has not been run before.
//      The stored arguments are what runs; arguments passed with the approval are ignored, so what the
//      person approved is exactly what Blotato publishes.

import { CONNECTORS, getAccessToken, mcpSession } from './connectors.js'
import { readsAsYes, APPROVAL_TTL_MS } from './tripletex-write.js'

export const BLOTATO_WRITE_TOOLS = ['blotato_create_post', 'blotato_upload_media']

export const BLOTATO_WRITE = {
  name: 'blotato_write',
  description:
    "Publish/schedule a social media post or upload media in the person's Blotato account — always in two steps. Step 1: call without approvalId; nothing is sent to Blotato, the plan is checked against Blotato's schema, stored, and an approvalId comes back (or Blotato's schema when arguments do not fit). Show the person the exact platform, account/page, text, media URLs, and schedule/visibility in plain words and ask Yes or No. Step 2: only after their yes in a NEW message, call again with only action and approvalId; the stored plan runs exactly as shown. Any change requires a new step 1.",
  input_schema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: BLOTATO_WRITE_TOOLS,
        description:
          'blotato_create_post: publish or schedule a post to a connected social account. blotato_upload_media: upload a media asset URL to Blotato for use in posts.',
      },
      arguments: {
        type: 'object',
        description: "The Blotato MCP tool's own arguments (step 1). Call blotato_list_accounts first to get valid accountId, platform, and requiredFields.",
      },
      approvalId: {
        type: 'string',
        description: "Step 2 only: the approvalId from step 1, after the person's yes in a new message.",
      },
    },
    required: ['action'],
  },
}

export const blotatoWriteRule =
  '\n- Blotato: reading accounts and status goes through the Blotato connector\'s read tools (start with blotato_list_accounts). Publishing, scheduling posts, and uploading media go ONLY through blotato_write, in its two steps: first the plan (nothing is sent to Blotato), then — after the person\'s yes in a new message — the approval. In the plan clearly show the target platform, account name and ID (plus pageId/boardId/mediaType/privacyStatus when applicable), the exact post text, any media URLs, and whether it publishes immediately or at a scheduled time. Never publish or schedule a post the person did not explicitly approve.' +
  '\n- VEmotion → Blotato Reels / video: to publish a VEmotion composition to any Blotato account (Instagram Reel, YouTube, Facebook, LinkedIn, Pinterest), first pick or save the composition (vemotion_list_compositions / vemotion_save_composition), queue an MP4 render with render_vemotion_for_instagram (passing compositionId and omitting accountId so it renders to the "vemotion-reels" album), and give the person the returned renderUrl to open in VEmotion. Once rendered, call get_vemotion_render to get the public MP4 outputUrl, then stage the post via blotato_write (action "blotato_create_post" with mediaUrls: [outputUrl], mediaType: "reel" for Instagram, or platform-specific requiredFields from blotato_list_accounts; use blotato_upload_media first if Blotato requires re-hosting). Always show the rendered video URL, target account, caption, and schedule for Yes/No confirmation before publishing.'

// ── storage ───────────────────────────────────────────────────────────────
const ready = new WeakSet()
async function ensureTable(db) {
  if (ready.has(db)) return
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS blotato_pending (
       id TEXT PRIMARY KEY, user_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
       tool TEXT NOT NULL, args TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER)`,
  ).run()
  ready.add(db)
}

async function listBlotatoTools(fetchFn, token) {
  return mcpSession(fetchFn, CONNECTORS.blotato.mcpUrl, token, async (call) => {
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
}

const resultText = (r) => {
  const t = (Array.isArray(r?.content) ? r.content : []).filter((c) => c?.type === 'text').map((c) => c.text).join('\n')
  return t || (r?.structuredContent ? JSON.stringify(r.structuredContent) : '(Blotato returned no text)')
}

/**
 * One blotato_write call. ctx: { userId, sessionId, turnId, userText }.
 * Returns { ok, text } — text goes back to the model as the tool result.
 */
export async function runBlotatoWrite(env, ctx, input, deps = {}) {
  const fetchFn = deps.fetch || fetch
  const now = deps.now ? deps.now() : Date.now()
  const getToken = deps.getToken || ((userId) => getAccessToken(env, userId, 'blotato', deps))
  const action = String(input?.action || '')
  if (!BLOTATO_WRITE_TOOLS.includes(action)) {
    return { ok: false, text: `Not run: action must be one of ${BLOTATO_WRITE_TOOLS.join(', ')}. Nothing was done.` }
  }
  await ensureTable(env.DB)
  const token = await getToken(ctx.userId)
  if (!token) {
    return {
      ok: false,
      text: 'Blotato is not connected, or the connection has expired. Nothing was done. Tell the person to connect Blotato again under Tilkoblinger (vegr.ai/?view=connections).',
    }
  }

  // ── step 2: run an approved plan ──
  if (input.approvalId) {
    const p = await env.DB.prepare('SELECT * FROM blotato_pending WHERE id = ?').bind(String(input.approvalId)).first()
    if (!p || p.user_id !== ctx.userId || p.session_id !== ctx.sessionId) {
      return { ok: false, text: 'Not run: no such plan in this chat. Nothing was done. Make the plan again (step 1).' }
    }
    if (p.tool !== action) {
      return { ok: false, text: `Not run: that approval is for ${p.tool}, not ${action}. Nothing was done.` }
    }
    if (p.used_at) {
      return { ok: false, text: 'Not run: this plan has already been carried out once. Nothing more was done. A new action needs a new plan and a new yes.' }
    }
    if (now - Number(p.created_at) > APPROVAL_TTL_MS) {
      return { ok: false, text: 'Not run: the plan is more than 30 minutes old. Nothing was done. Check the facts again and make a new plan.' }
    }
    if (p.turn_id === ctx.turnId) {
      return {
        ok: false,
        text: 'Not run: the plan was made in this same turn, so the person has not answered it yet. Nothing was done. Show the plan, ask Yes or No, and end your turn; call with the approvalId only after their yes in a new message.',
      }
    }
    if (!readsAsYes(ctx.userText)) {
      return {
        ok: false,
        text: "Not run: the person's latest message is not a clear yes. Nothing was done. Ask them plainly whether to go ahead with this plan (Yes / No).",
      }
    }
    // Claimed before the call, so a retry can never post twice.
    const claim = await env.DB.prepare('UPDATE blotato_pending SET used_at = ? WHERE id = ? AND used_at IS NULL').bind(now, p.id).run()
    if (claim?.meta && claim.meta.changes === 0) {
      return { ok: false, text: 'Not run: this plan is already being carried out. Nothing more was done.' }
    }
    const args = JSON.parse(p.args)
    try {
      const r = await mcpSession(fetchFn, CONNECTORS.blotato.mcpUrl, token, (call) => call('tools/call', { name: action, arguments: args }))
      const text = resultText(r)
      console.log(`[blotato-write] ${action} for user ${ctx.userId}: ${r?.isError ? 'refused' : 'done'}`)
      return { ok: !r?.isError, text: r?.isError ? `Blotato refused it: ${text}` : `Done in Blotato (${action}):\n${text}` }
    } catch (e) {
      return {
        ok: false,
        text: `The call to Blotato failed (${e?.message || e}). It is NOT known whether ${action} was carried out: check in Blotato before anything is tried again. This plan cannot be run again.`,
      }
    }
  }

  // ── step 1: check and store the plan ──
  const args = input.arguments && typeof input.arguments === 'object' ? { ...input.arguments } : {}
  const tools = await listBlotatoTools(fetchFn, token)
  const tool = tools.find((t) => t.name === action) || null
  if (!tool) {
    const names = tools.map((t) => t.name).filter(Boolean).join(', ')
    return { ok: false, text: `Blotato does not offer ${action} to this connection (available: ${names || 'none'}). Nothing was done.` }
  }
  const props = tool.inputSchema?.properties || {}
  const missing = (tool.inputSchema?.required || []).filter((k) => !(k in args))
  const unknown = Object.keys(props).length ? Object.keys(args).filter((k) => !(k in props)) : []
  if (missing.length || unknown.length) {
    return {
      ok: false,
      text:
        `No plan stored: the arguments do not fit ${action}.` +
        (missing.length ? ` Missing: ${missing.join(', ')}.` : '') +
        (unknown.length ? ` Not accepted: ${unknown.join(', ')}.` : '') +
        ` Nothing was done. Blotato's schema:\n${JSON.stringify(tool.inputSchema)}`,
    }
  }
  const id = crypto.randomUUID()
  await env.DB.prepare('DELETE FROM blotato_pending WHERE created_at < ?').bind(now - 24 * 3600_000).run()
  await env.DB.prepare('INSERT INTO blotato_pending (id, user_id, session_id, turn_id, tool, args, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, ctx.userId, ctx.sessionId, ctx.turnId, action, JSON.stringify(args), now).run()
  return {
    ok: true,
    text: `PLAN STORED — nothing has been sent to Blotato yet.\napprovalId: ${id}\naction: ${action}\narguments: ${JSON.stringify(args, null, 2)}\n\nNow show the person this plan in plain words (platform, account, exact text, media, schedule) and ask Yes or No, then end your turn. Only after their yes in a new message, call blotato_write with action "${action}" and approvalId "${id}". The plan is valid for 30 minutes and runs once.`,
  }
}
