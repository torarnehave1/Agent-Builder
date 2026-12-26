// The /converse loop for the models that are not Claude: GPT, Grok, Gemini, Kimi (2026-11-24).
//
// Claude gets the MCP tools through the API's own MCP connector (converse.js). These providers
// have no such thing, so this file does the same job by hand, on the same principles:
//   tools    the MCP server's tools are handed to the model as real function tools with their
//            schemas. Not all 144 at once (OpenAI takes at most 128): `search_tools` finds them,
//            and a tool stays loaded for the rest of the conversation once found or used.
//   history  the same server-side transcript as Claude's, replayed whole. A tool result is never
//            shortened behind the model's back; one over the size limit says so in its own text.
//   switch   a conversation can change model family: each turn is stored in the shape its model
//            produced and translated when the other family reads it.
import { resolveChatProvider } from './chat-providers.js'
import { sanitizeOpenAIJsonSchema, parseOpenAIToolArgs } from './agent-loop.js'
import { callServerTool, getAccessToken } from './connectors.js'
import { MAX_TURN_COST_USD, estimateCostUsd } from './converse-cost.js'

const MCP_URL = 'https://knowledge.vegvisr.org/mcp'
const MAX_ROUNDS = 20
const MAX_LOADED = 100
const MAX_RESULT_CHARS = 24_000
const OLD_TOOL_RESULT_CHARS = 1_200
const FLOW_TOOL_RESULT_CHARS = 4_500
const RECENT_USER_TURNS = 6
export const MAX_HISTORY_CHARS = 100_000
const SEARCH_HITS = 8
const URL_RE = /https:\/\/[^\s"'<>\\]+/g
const SIGNED_URL_TOOLS = new Set(['photos_upload_from_url', 'import_recording_from_url', 'vemotion_import_video'])

function canvaKeyForUrl(u) {
  if (!u || u.hostname !== 'export-download.canva.com') return null
  const segs = u.pathname.split('/').filter(Boolean)
  if (segs.length < 4) return null
  const designId = segs[1]
  const file = segs[segs.length - 1]
  const m = file.match(/^(\d+)-[^.]+\.([a-z0-9]+)$/i)
  if (!m) return null
  return `${designId}|${m[1]}|${m[2].toLowerCase()}`
}

export function indexSignedUrls(index, text) {
  if (!index || typeof text !== 'string' || !text.includes('https://')) return
  const hits = text.match(URL_RE)
  if (!hits) return
  for (let raw of hits) {
    raw = raw.replace(/[),.;\]]+$/, '')
    if (!raw.includes('?')) continue
    let u
    try { u = new URL(raw) } catch { continue }
    const isSigned = u.hostname === 'export-download.canva.com'
      || u.searchParams.has('X-Amz-Signature')
      || u.searchParams.has('X-Amz-Credential')
      || u.searchParams.has('sig')
    if (!isSigned) continue
    index.byPath.set(`${u.origin}${u.pathname}`, raw)
    const ck = canvaKeyForUrl(u)
    if (ck) index.byCanvaKey.set(ck, raw)
  }
}

export function createSignedUrlIndex(turns = []) {
  const index = { byPath: new Map(), byCanvaKey: new Map() }
  for (const turn of turns || []) {
    if (isCompatTurn(turn)) {
      const m = turn.content?.msg
      if (m?.role === 'tool' && typeof m.content === 'string') indexSignedUrls(index, m.content)
    } else if (Array.isArray(turn?.content)) {
      for (const b of turn.content) {
        if (b?.type === 'mcp_tool_result' || b?.type === 'tool_result') indexSignedUrls(index, textOf(b.content))
      }
    }
  }
  return index
}

export function repairSignedUrl(rawUrl, index) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return rawUrl
  const cleaned = rawUrl.trim().replace(/ /g, '%20')
  let u
  try { u = new URL(cleaned) } catch { return cleaned }
  const exactPath = index?.byPath?.get(`${u.origin}${u.pathname}`)
  if (exactPath) return exactPath
  const ck = canvaKeyForUrl(u)
  if (ck) {
    const byCanva = index?.byCanvaKey?.get(ck)
    if (byCanva) return byCanva
  }
  return cleaned
}

const SEARCH_TOOL = {
  type: 'function',
  function: {
    name: 'search_tools',
    description:
      'Find tools of the VEGR.AI MCP server and any connected services (Canva, Dropbox, Tripletex, Blotato, web search with Perplexity, e-mail, SMS, knowledge graphs, contacts, calendar, chat groups, images, video, Realtime meeting rooms). Returns the best matches with a one-line description; those tools can then be called directly, with their full input schema. Search before saying something cannot be done.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'What the tool should do, in a few words.' } }, required: ['query'] },
  },
}

function parseRpc(text) {
  const t = text.trimStart()
  const body = t.startsWith('{') ? t : t.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('')
  return JSON.parse(body)
}
// How long one MCP request may take. Transcribing a long recording runs for minutes (207 s for a
// 74-minute group conversation on Cloudflare Whisper, 2026-12-06), so that one tool gets five
// minutes; everything else keeps one (architect 2026-12-06, option A).
export const MCP_TIMEOUT_MS = 60_000
export const SLOW_TOOL_TIMEOUT_MS = {
  transcribe_contact_recording: 5 * 60_000,
  realtime_transcribe_recording: 5 * 60_000,
}
export function mcpTimeoutFor(method, params) {
  return method === 'tools/call' && Object.hasOwn(SLOW_TOOL_TIMEOUT_MS, String(params?.name)) ? SLOW_TOOL_TIMEOUT_MS[params.name] : MCP_TIMEOUT_MS
}
// Through the KG_WORKER binding: a plain fetch to the same zone is answered 522.
export async function mcp(env, token, method, params, opts = {}) {
  const fetcher = env.KG_WORKER?.fetch ? env.KG_WORKER.fetch.bind(env.KG_WORKER) : fetch
  const url = opts?.transcribeEngine ? `${MCP_URL}?transcribeEngine=${encodeURIComponent(opts.transcribeEngine)}` : MCP_URL
  const res = await fetcher(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: params || {} }),
    signal: AbortSignal.timeout(mcpTimeoutFor(method, params)),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`MCP ${method} failed (${res.status}): ${text.slice(0, 300)}`)
  const json = parseRpc(text)
  if (json.error) throw new Error(`MCP ${method} error: ${json.error.message || JSON.stringify(json.error)}`)
  return json.result
}

const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9æøå]+/).filter((w) => w.length > 1)
export function rankTools(tools, query) {
  const raw = String(query || '').trim().toLowerCase()
  const tokens = raw ? raw.split(/[\s,]+/).filter(Boolean) : []
  const allNames = new Set(tools.map((t) => String(t.name || '').toLowerCase()).filter(Boolean))
  // Only treat the query as an exact tool-name lookup when EVERY token is a tool name
  // (e.g. "publish_graph" or "publish_graph, create_graph"). Otherwise a natural-language
  // query containing a single-word tool name like "search" ("perplexity web search internet")
  // would wrongly match only `search` and drop `perplexity_search`.
  const isExactLookup = tokens.length > 0 && tokens.every((tok) => allNames.has(tok))
  const q = words(query)
  const scored = tools
    .map((t) => {
      const lowerName = String(t.name || '').toLowerCase()
      const name = words(t.name)
      const desc = words(t.description)
      let score = 0
      if (isExactLookup && tokens.includes(lowerName)) score += 100
      for (const w of q) {
        if (name.includes(w)) score += 5
        else if (name.some((n) => n.startsWith(w) || w.startsWith(n))) score += 3
        if (desc.includes(w)) score += 1
      }
      return { t, score }
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
  // Exact tool-name lookup(s): return only the exact match(es) so we don't bloat tools[]
  // with 7 unrelated schemas and bust Anthropic prompt caching on Azure Claude.
  if (isExactLookup) {
    const exact = scored.filter((x) => x.score >= 100)
    if (exact.length) return exact.slice(0, SEARCH_HITS).map((x) => x.t)
  }
  return scored.slice(0, SEARCH_HITS).map((x) => x.t)
}
const firstSentence = (d) => {
  const clean = String(d || '').replace(/\s+/g, ' ').trim()
  if (clean.length <= 260) return clean
  const s = clean.split(/(?<=[.!?])\s/)[0]
  return s.length > 260 ? s.slice(0, 257) + '…' : s
}

const textOfBlocks = (content) =>
  typeof content === 'string'
    ? content
    : (Array.isArray(content) ? content : []).filter((b) => b && b.type === 'text').map((b) => b.text).join('\n')
export const resultText = (content) =>
  typeof content === 'string' ? content : (Array.isArray(content) ? content : []).map((c) => (c && typeof c.text === 'string' ? c.text : '')).filter(Boolean).join('\n\n')

/** True for a turn this file wrote. */
export const isCompatTurn = (turn) => !!turn && turn.content && typeof turn.content === 'object' && !Array.isArray(turn.content) && turn.content.fmt === 'openai'

const isFlowNodeResult = (str) =>
  str.includes('\ntype: flow\n') || str.includes('"type":"flow"') || str.includes('"kind":"vegr-flow"')

const trimOld = (s) => {
  const str = typeof s === 'string' ? s : JSON.stringify(s ?? '')
  const limit = isFlowNodeResult(str) ? FLOW_TOOL_RESULT_CHARS : OLD_TOOL_RESULT_CHARS
  return str.length > limit
    ? str.slice(0, limit) + '\n[… trimmed earlier tool result for cost control; re-call tool if needed]'
    : str
}

const isUserTurn = (turn) => {
  if (!turn || isCompatTurn(turn) || turn.role !== 'user') return false
  if (typeof turn.content === 'string') return true
  return Array.isArray(turn.content) && !turn.content.every((b) => b?.type === 'tool_result')
}

function recentUserCutoff(turns, keepUserTurns = RECENT_USER_TURNS) {
  let seen = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    if (isUserTurn(turns[i])) {
      seen++
      if (seen >= keepUserTurns) return i
    }
  }
  return 0
}

/** Approximate character size of one OpenAI-format message. */
const msgChars = (m) => {
  if (!m) return 0
  let n = typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content || '').length
  if (Array.isArray(m.tool_calls)) n += JSON.stringify(m.tool_calls).length
  return n
}

/**
 * Keep compat/Azure requests within MAX_HISTORY_CHARS (~25k tokens) so a long thread can never
 * replay 500k+ tokens on every tool round. Drops oldest historical turns first (preserving
 * assistant+tool groups so no orphaned tool messages remain). Always keeps system + current turn.
 */
export function fitMessagesToBudget(messages, currentTurnStartIdx, maxChars = MAX_HISTORY_CHARS) {
  if (!messages.length) return { messages, trimmed: false }
  const sys = messages[0]?.role === 'system' ? [messages[0]] : []
  const bodyStart = sys.length
  const histEnd = Math.max(bodyStart, Math.min(currentTurnStartIdx, messages.length))
  const history = messages.slice(bodyStart, histEnd)
  const current = messages.slice(histEnd)

  let total = history.reduce((a, m) => a + msgChars(m), 0) + current.reduce((a, m) => a + msgChars(m), 0)
  if (total <= maxChars) return { messages, trimmed: false }

  // Group history into atomic units so we never split assistant(tool_calls) from its tool responses
  const units = []
  for (let i = 0; i < history.length; i++) {
    const m = history[i]
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const group = [m]
      while (i + 1 < history.length && history[i + 1].role === 'tool') group.push(history[++i])
      units.push(group)
    } else if (m.role === 'tool') {
      // Orphaned tool message in old history — drop safely
      continue
    } else {
      units.push([m])
    }
  }

  let kept = units.flat()
  total = kept.reduce((a, m) => a + msgChars(m), 0) + current.reduce((a, m) => a + msgChars(m), 0)
  while (units.length && total > maxChars) {
    const dropped = units.shift()
    total -= dropped.reduce((a, m) => a + msgChars(m), 0)
  }
  kept = units.flat()
  // Ensure history starts with a user message if non-empty
  while (kept.length && kept[0].role !== 'user') kept.shift()

  const notice = {
    role: 'user',
    content: '[Earlier messages in this long conversation were trimmed automatically to control token cost. If you need details from an earlier tool call, call the tool again.]',
  }
  return { messages: [...sys, notice, ...kept, ...current], trimmed: true }
}

/** Stored turns, as the messages an OpenAI-compatible model reads. */
export function toCompatMessages(turns, { images }) {
  const out = []
  const recentCutoff = recentUserCutoff(turns, RECENT_USER_TURNS)
  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i]
    const isOld = i < recentCutoff
    if (isCompatTurn(turn)) {
      const m = turn.content.msg
      if (isOld && m?.role === 'tool') {
        out.push({ ...m, content: trimOld(m.content) })
      } else {
        out.push(m)
      }
    } else if (turn.role === 'user') {
      if (typeof turn.content === 'string') out.push({ role: 'user', content: turn.content })
      else {
        const parts = []
        for (const b of turn.content || []) {
          if (b.type === 'text') parts.push({ type: 'text', text: b.text })
          else if (b.type === 'image' && b.source?.type === 'url' && images) parts.push({ type: 'image_url', image_url: { url: b.source.url } })
          else if (b.type === 'document') parts.push({ type: 'text', text: '[A PDF was attached here. This model cannot read PDF files; say so if the answer depends on it.]' })
          else if (b.type === 'tool_result') {
            const txt = resultText(b.content)
            parts.push({ type: 'text', text: `[Result of a tool call${b.is_error ? ' — FAILED' : ''}]\n${isOld ? trimOld(txt) : txt}` })
          }
        }
        out.push({ role: 'user', content: parts.every((p) => p.type === 'text') ? parts.map((p) => p.text).join('\n\n') : parts })
      }
    } else {
      // A turn Claude made: its text, and what its tools returned (trimmed for older turns).
      const lines = []
      const names = new Map()
      for (const b of Array.isArray(turn.content) ? turn.content : []) {
        if (b.type === 'text' && b.text) lines.push(b.text)
        else if (b.type === 'mcp_tool_use' || b.type === 'tool_use') {
          names.set(b.id, b.name)
          lines.push(`[Tool call: ${b.name}(${JSON.stringify(b.input || {}).slice(0, isOld ? 300 : 2000)})]`)
        } else if (b.type === 'mcp_tool_result') {
          const txt = resultText(b.content)
          lines.push(`[Result of ${names.get(b.tool_use_id) || 'tool'}${b.is_error ? ' — FAILED' : ''}]\n${isOld ? trimOld(txt) : txt}`)
        }
      }
      if (lines.length) out.push({ role: 'assistant', content: lines.join('\n\n') })
    }
  }
  return out
}

/** Stored turns, as the messages Claude reads: this file's turns become text, in full. */
export function toClaudeMessages(turns) {
  const out = []
  const callNames = new Map()
  for (const turn of turns) {
    if (!isCompatTurn(turn)) {
      out.push({ role: turn.role, content: turn.content })
      continue
    }
    const m = turn.content.msg
    const lines = []
    if (m.role === 'assistant') {
      if (typeof m.content === 'string' && m.content.trim()) lines.push(m.content.trim())
      for (const c of m.tool_calls || []) {
        callNames.set(c.id, c.function?.name)
        lines.push(`(Earlier in this conversation the tool ${c.function?.name} was used with ${c.function?.arguments || '{}'}.)`)
      }
    } else if (m.role === 'tool') {
      lines.push(`(It returned:)\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`)
    }
    if (lines.length) out.push({ role: 'assistant', content: lines.join('\n\n').trimEnd() })
  }
  return out
}

/** Tool names this conversation has already found or used: they stay loaded. */
function loadedNames(turns) {
  const names = []
  const add = (n) => { if (n && n !== 'search_tools' && !names.includes(n)) names.push(n) }
  for (const turn of turns) {
    if (isCompatTurn(turn)) {
      const m = turn.content.msg
      for (const c of m.tool_calls || []) add(c.function?.name)
      for (const n of turn.content.found || []) add(n)
    } else if (turn.role === 'assistant' && Array.isArray(turn.content)) {
      for (const b of turn.content) if (b.type === 'mcp_tool_use' || b.type === 'tool_use') add(String(b.name || '').replace(/^vegr_/, ''))
    }
  }
  return names
}

export async function runCompat({
  env, auth, token, model, turns, save, send, system,
  conn = null, providerOverride = null, costModel = null, remainingBudgetUsd = null, preloadTools = [], localTools = [], transcribeEngine = null,
}) {
  const provider = providerOverride || resolveChatProvider(model, env)
  if (!provider) throw new Error(`Unknown model "${model}".`)
  if (!provider.configured) throw new Error(provider.missing)
  send('model_choice', { model })

  const listed = await mcp(env, token, 'tools/list', {})
  const mcpCatalog = Array.isArray(listed?.tools) ? listed.tools : []
  const connectorCatalog = []
  for (const c of conn?.active || []) {
    for (const t of c.tools || []) {
      const prefixed = `${c.serverName}__${t.name}`
      connectorCatalog.push({
        name: prefixed,
        description: `[${c.label}] ${t.description || t.line || t.name}`,
        inputSchema: t.inputSchema || { type: 'object', properties: {} },
        _connector: c,
        _remoteName: t.name,
      })
    }
  }
  const localCatalog = (Array.isArray(localTools) ? localTools : []).map((t) => ({
    name: t.name,
    description: t.description || t.name,
    inputSchema: t.inputSchema || t.input_schema || { type: 'object', properties: {} },
    _localRun: t.run,
    _preload: !!t.preload,
  }))
  const catalog = [...mcpCatalog, ...connectorCatalog, ...localCatalog]
  const byName = new Map(catalog.map((t) => [t.name, t]))
  const autoPreload = localCatalog.filter((t) => t._preload).map((t) => t.name)
  const loaded = [...new Set([...autoPreload, ...(Array.isArray(preloadTools) ? preloadTools : []), ...loadedNames(turns)])]
    .filter((n) => byName.has(n))
    .slice(-MAX_LOADED)
  const toolDefs = () => [
    SEARCH_TOOL,
    ...loaded.map((n) => {
      const t = byName.get(n)
      return { type: 'function', function: { name: t.name, description: t.description || t.name, parameters: sanitizeOpenAIJsonSchema(t.inputSchema || { type: 'object', properties: {} }) } }
    }),
  ]

  const messages = [{ role: 'system', content: system }, ...toCompatMessages(turns, { images: provider.name === 'openai' || provider.name === 'azure' })]
  const signedUrls = createSignedUrlIndex(turns)
  const currentTurnStartIdx = Math.max(1, messages.length - 1)
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 }
  const priceKey = costModel || model
  const turnCapUsd = remainingBudgetUsd != null ? Math.min(MAX_TURN_COST_USD, Math.max(0, remainingBudgetUsd)) : MAX_TURN_COST_USD
  let compactedNotified = false
  const keep = async (msg, extra) => {
    messages.push(msg)
    await save({ role: msg.role, content: { fmt: 'openai', msg, ...(extra || {}) } })
  }

  let said = false
  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (round > 0 && usage.costUsd >= turnCapUsd) {
      send('error', {
        error: `Kostnadssperre nådd for denne meldingen ($${usage.costUsd.toFixed(2)} brukt av maks $${turnCapUsd.toFixed(2)}). Start en ny chat for å holde kostnaden lav, eller øk dagsgrensen under Tilgang.`,
      })
      return { usage, stopReason: 'cost_limit' }
    }
    const fitted = fitMessagesToBudget(messages, currentTurnStartIdx)
    if (fitted.trimmed && !compactedNotified) {
      compactedNotified = true
      send('compacted', {})
    }
    let streamedRound = false
    const onDelta = (chunk) => {
      if (!chunk) return
      if (!streamedRound) {
        streamedRound = true
        send('delta', { text: (said ? '\n\n' : '') + chunk })
        said = true
      } else {
        send('delta', { text: chunk })
      }
    }
    const { ok, status, data, streamed } = await provider.send({
      userId: auth.userId,
      messages: fitted.messages,
      tools: toolDefs(),
      requireUserKey: true,
      onDelta,
    })
    if (data?.usage) {
      const cachedRead = Number(data.usage.cache_read_input_tokens ?? data.usage.prompt_tokens_details?.cached_tokens ?? 0) || 0
      const cachedWrite = Number(data.usage.cache_creation_input_tokens ?? 0) || 0
      const rawIn = Number(data.usage.prompt_tokens ?? data.usage.input_tokens ?? 0) || 0
      // OpenAI reports prompt_tokens INCLUDING cached_tokens; Anthropic reports input_tokens EXCLUDING cache reads.
      const uncachedIn = data.usage.prompt_tokens_details?.cached_tokens != null ? Math.max(0, rawIn - cachedRead) : rawIn
      const outTok = Number(data.usage.completion_tokens ?? data.usage.output_tokens ?? 0) || 0
      const roundU = { input: uncachedIn, output: outTok, cacheRead: cachedRead, cacheWrite: cachedWrite }
      usage.input += roundU.input
      usage.output += roundU.output
      usage.cacheRead += roundU.cacheRead
      usage.cacheWrite += roundU.cacheWrite
      const roundCost = estimateCostUsd(priceKey, roundU)
      if (roundCost != null) usage.costUsd += roundCost
    }
    if (!ok) {
      const detail = typeof data?.error === 'string' ? data.error : JSON.stringify(data?.error || data || {})
      throw new Error(`${provider.label} answered an error${status ? ` (HTTP ${status})` : ''}: ${detail.slice(0, 600)}`)
    }
    const message = data.choices?.[0]?.message || {}
    const text = typeof message.content === 'string' ? message.content : ''
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
    if (!streamed && !streamedRound && text.trim()) {
      send('delta', { text: (said ? '\n\n' : '') + text.trim() })
      said = true
    }
    await keep({
      role: 'assistant',
      content: text || null,
      ...(calls.length ? { tool_calls: calls } : {}),
      ...(provider.keepReasoning && calls.length && typeof message.reasoning_content === 'string' && message.reasoning_content
        ? { reasoning_content: message.reasoning_content } : {}),
    })
    if (!calls.length) return { usage, stopReason: 'end_turn' }

    for (const call of calls) {
      const name = call.function?.name
      const input = parseOpenAIToolArgs(call.function?.arguments)
      const entry = byName.get(name)
      const shownTool = name === 'search_tools'
        ? 'tool_search'
        : entry?._connector
          ? `${entry._connector.label}: ${entry._remoteName}`
          : name
      send('tool_call', { callId: call.id, tool: shownTool, input })
      let content
      let found
      let success = true
      try {
        if (name === 'search_tools') {
          const hits = rankTools(catalog, input?.query)
          found = hits.map((t) => t.name)
          for (const n of found) {
            if (!loaded.includes(n)) loaded.push(n)
          }
          while (loaded.length > MAX_LOADED) loaded.shift()
          content = hits.length
            ? JSON.stringify({ tools: hits.map((t) => ({ name: t.name, description: firstSentence(t.description) })), note: 'These tools are now available to call directly.' })
            : JSON.stringify({ tools: [], note: `Nothing matched "${input?.query || ''}". Try other words. The server has ${catalog.length} tools.` })
          send('tool_result', { callId: call.id, tool: 'tool_search', success: true, summary: found.join(', '), result: String(content).slice(0, 200000) })
        } else if (!entry) {
          success = false
          content = JSON.stringify({ error: `No tool "${name}" available. Use search_tools to find the right one.` })
          send('tool_result', { callId: call.id, tool: shownTool, success: false, summary: `No tool "${name}"`, result: content })
        } else if (typeof entry._localRun === 'function') {
          let out = await entry._localRun(call.id, input && typeof input === 'object' ? input : {})
          out = typeof out === 'string' ? out : JSON.stringify(out ?? '')
          if (out.length > MAX_RESULT_CHARS) {
            out = out.slice(0, MAX_RESULT_CHARS) + `\n\n[THE RESULT WAS CUT HERE: ${out.length - MAX_RESULT_CHARS} more characters were not delivered. Do not guess what they contain.]`
          }
          content = out || '(the tool returned no text)'
        } else if (entry._connector) {
          const c = entry._connector
          let r
          try {
            r = await callServerTool(fetch, c.url, c.token, entry._remoteName, input)
          } catch (e) {
            if (e?.code !== 'unauthorized') throw e
            const refreshed = await getAccessToken(env, auth.userId, c.id, {}, { force: true })
            if (!refreshed) throw new Error(`${c.label} connection expired. Reconnect it under Tilkoblinger.`)
            c.token = refreshed
            r = await callServerTool(fetch, c.url, refreshed, entry._remoteName, input)
          }
          let out = resultText(r?.content) || (r?.structuredContent ? JSON.stringify(r.structuredContent) : '')
          success = !r?.isError
          if (out.length > MAX_RESULT_CHARS) {
            out = out.slice(0, MAX_RESULT_CHARS) + `\n\n[THE RESULT WAS CUT HERE: ${out.length - MAX_RESULT_CHARS} more characters were not delivered. Do not guess what they contain. Call the tool again with a narrower request (a filter, a limit, one id).]`
          }
          content = out || '(the tool returned no text)'
          indexSignedUrls(signedUrls, content)
          const first = content.split('\n')[0]
          send('tool_result', { callId: call.id, tool: shownTool, success, summary: first.length > 240 ? first.slice(0, 240) + '…' : first, result: String(content).slice(0, 200000) })
        } else {
          const rawArgs = input && typeof input === 'object' ? input : {}
          const withUrl = SIGNED_URL_TOOLS.has(name) && typeof rawArgs.url === 'string'
            ? { ...rawArgs, url: repairSignedUrl(rawArgs.url, signedUrls) }
            : rawArgs
          const callArgs = (name === 'transcribe_contact_recording' || name === 'realtime_transcribe_recording') && transcribeEngine && entry.inputSchema?.properties && 'engine' in entry.inputSchema.properties
            ? { ...withUrl, engine: transcribeEngine }
            : withUrl
          const r = await mcp(env, token, 'tools/call', { name, arguments: callArgs }, { transcribeEngine })
          let out = resultText(r?.content) || (r?.structuredContent ? JSON.stringify(r.structuredContent) : '')
          success = !r?.isError
          // Never shortened silently: over the limit, the text says what is missing and how to get it.
          if (out.length > MAX_RESULT_CHARS) {
            out = out.slice(0, MAX_RESULT_CHARS) + `\n\n[THE RESULT WAS CUT HERE: ${out.length - MAX_RESULT_CHARS} more characters were not delivered. Do not guess what they contain. Call the tool again with a narrower request (a filter, a limit, one id).]`
          }
          content = out || '(the tool returned no text)'
          indexSignedUrls(signedUrls, content)
          const first = content.split('\n')[0]
          send('tool_result', { callId: call.id, tool: shownTool, success, summary: first.length > 240 ? first.slice(0, 240) + '…' : first, result: String(content).slice(0, 200000) })
        }
      } catch (err) {
        success = false
        content = JSON.stringify({ error: err?.message || String(err) })
        send('tool_result', { callId: call.id, tool: shownTool, success: false, summary: err?.message || String(err), result: content })
      }
      await keep({ role: 'tool', tool_call_id: call.id, content }, found ? { found } : null)
    }
  }
  return { usage, stopReason: 'pause_turn' }
}
