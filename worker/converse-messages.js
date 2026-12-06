// Repairs a stored /converse transcript before it is sent back to the Messages API. Kept apart
// from converse.js so it can be tested in Node (converse.js imports cloudflare: modules).

// A server-run call (mcp_tool_use, server_tool_use) carries its result in an assistant turn: the
// same one, or — when the model also called one of this worker's own tools in that response — the
// next assistant turn, after the tool_result round (the API pauses for the direct call and delivers
// the MCP result when it resumes; seen 2026-11-28, graph_index in turn 9, its result in turn 11).
// A turn cut off at max_tokens can end with such a call and no result anywhere, and the API then
// refuses every later request in the conversation (HTTP 400 "… was found without a corresponding
// mcp_tool_result block", 2026-11-28). Only a call whose result is nowhere later is dropped, and a
// line in its place tells the model it was never carried out.
const isServerCall = (b) => b && (b.type === 'mcp_tool_use' || b.type === 'server_tool_use')
const isServerResult = (b) => b && b.type !== 'tool_result' && typeof b.tool_use_id === 'string'

export function dropUnansweredServerCalls(m, answered = null) {
  if (m.role !== 'assistant' || !Array.isArray(m.content)) return m
  const has = answered || new Set(m.content.filter(isServerResult).map((b) => b.tool_use_id))
  const dangling = m.content.filter((b) => isServerCall(b) && !has.has(b.id))
  if (!dangling.length) return m
  const gone = new Set(dangling.map((b) => b.id))
  const content = m.content.filter((b) => !(isServerCall(b) && gone.has(b.id)))
  const names = dangling.map((b) => b.name || 'tool').join(', ')
  content.push({ type: 'text', text: `[Cut off at the length limit before this call was carried out: ${names}. It was not run. Call it again if it is still needed, with less input in one call.]` })
  return { ...m, content }
}

// The reverse guard: a server result whose call is not in this or an earlier assistant turn (the
// call was dropped, or the turn holding it was lost) is refused by the API with "unexpected
// tool_use_id found in mcp_tool_result blocks" (HTTP 400, 2026-11-28). Such a result is dropped.
function dropOrphanResults(m, called) {
  if (m.role !== 'assistant' || !Array.isArray(m.content)) return m
  if (!m.content.some((b) => isServerResult(b) && !called.has(b.tool_use_id))) return m
  return { ...m, content: m.content.filter((b) => !(isServerResult(b) && !called.has(b.tool_use_id))) }
}

// A stored assistant turn may end in tool calls that never got their results (the turn was cut
// off, or was made before this worker ran such calls). The API refuses a conversation like that,
// so each one gets a result saying it was not run.
export function closeDanglingCalls(messages) {
  // Server results from turn i onward: a call in turn i is answered if its result is among them.
  const later = new Array(messages.length + 1)
  later[messages.length] = new Set()
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    const s = new Set(later[i + 1])
    if (m && m.role === 'assistant' && Array.isArray(m.content)) for (const b of m.content) if (isServerResult(b)) s.add(b.tool_use_id)
    later[i] = s
  }
  const called = new Set()
  const out = []
  for (let i = 0; i < messages.length; i++) {
    let m = dropUnansweredServerCalls(messages[i], later[i])
    if (m.role === 'assistant' && Array.isArray(m.content)) for (const b of m.content) if (isServerCall(b)) called.add(b.id)
    m = dropOrphanResults(m, called)
    out.push(m)
    if (m.role !== 'assistant' || !Array.isArray(m.content)) continue
    const calls = m.content.filter((b) => b && b.type === 'tool_use')
    if (!calls.length) continue
    const next = messages[i + 1]
    const answered = new Set(
      next && next.role === 'user' && Array.isArray(next.content) ? next.content.filter((b) => b && b.type === 'tool_result').map((b) => b.tool_use_id) : [],
    )
    const missing = calls.filter((c) => !answered.has(c.id))
    if (missing.length)
      out.push({ role: 'user', content: missing.map((c) => ({ type: 'tool_result', tool_use_id: c.id, is_error: true, content: 'Not run: the turn ended before this tool call was carried out. Call it again if it is still needed.' })) })
  }
  return out
}

// save_message_text (2026-11-28): text the person wrote — a pasted transcript, an article — is put
// into a node word for word by the worker, from the stored conversation. The model names the
// message and the part; it never retypes the text. Retyping ~100k characters into one tool call
// ran past the 32000-token output limit and the node was never made.
const personText = (m) => {
  if (!m || m.role !== 'user') return null
  if (typeof m.content === 'string') return m.content
  if (!Array.isArray(m.content) || m.content.some((b) => b && b.type === 'tool_result')) return null
  const t = m.content.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n')
  return t || null
}
export function pickMessageText(messages, { contains, from, to } = {}) {
  const needle = String(contains || '').trim()
  if (!needle) return { error: 'contains is required: a short phrase copied from the message that holds the text.' }
  let text = null
  for (let i = messages.length - 1; i >= 0; i--) {
    const t = personText(messages[i])
    if (t && t.includes(needle)) { text = t; break }
  }
  if (text === null) return { error: `No message from the person contains "${needle.slice(0, 80)}". Copy a phrase exactly as it stands in their message.` }
  let start = 0
  if (from) {
    start = text.indexOf(from)
    if (start < 0) return { error: `The message has no "${String(from).slice(0, 80)}" to start from. Copy the start exactly.` }
  }
  let end = text.length
  if (to) {
    const at = text.indexOf(to, start + (from ? from.length : 0))
    if (at < 0) return { error: `The message has no "${String(to).slice(0, 80)}" after the start. Copy the end exactly, or leave it out to take the rest.` }
    end = at + to.length
  }
  const part = text.slice(start, end).trim()
  if (!part) return { error: 'That part of the message is empty.' }
  return { text: part }
}

// Connectors (2026-12-03): a conversation may hold calls to a service the person has since
// disconnected (mcp_tool_use with server_name "dropbox"). The API needs every server named in the
// history to be in mcp_servers, and a disconnected one cannot be, so those calls and their results
// become plain text that says what was read. Calls to servers that are connected stay as they are.
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : (Array.isArray(content) ? content : []).filter((b) => b && b.type === 'text').map((b) => b.text).join('\n')

export function textifyForeignServerCalls(messages, serverNames) {
  const known = serverNames instanceof Set ? serverNames : new Set(serverNames)
  const foreign = new Map() // call id -> "server.tool"
  for (const m of messages) {
    if (m?.role !== 'assistant' || !Array.isArray(m.content)) continue
    for (const b of m.content) if (b?.type === 'mcp_tool_use' && b.server_name && !known.has(b.server_name)) foreign.set(b.id, `${b.server_name}.${b.name}`)
  }
  if (!foreign.size) return messages
  return messages.map((m) => {
    if (m?.role !== 'assistant' || !Array.isArray(m.content)) return m
    if (!m.content.some((b) => (b?.type === 'mcp_tool_use' && foreign.has(b.id)) || (b?.type === 'mcp_tool_result' && foreign.has(b.tool_use_id)))) return m
    const content = m.content.map((b) => {
      if (b?.type === 'mcp_tool_use' && foreign.has(b.id)) {
        return { type: 'text', text: `[Earlier call to ${foreign.get(b.id)} with ${JSON.stringify(b.input || {}).slice(0, 500)} — that service is not connected now.]` }
      }
      if (b?.type === 'mcp_tool_result' && foreign.has(b.tool_use_id)) {
        const t = textOf(b.content)
        return { type: 'text', text: `[Result of ${foreign.get(b.tool_use_id)}${b.is_error ? ' — FAILED' : ''}]\n${t.length > 4000 ? t.slice(0, 4000) + '…' : t}` }
      }
      return b
    })
    return { ...m, content }
  })
}

// A direct call is written by the model without the tool's schema in front of it, and some models
// then write every value as text: "true", "30", '{"graphId":"…"}'. The server refuses those
// ("expected boolean, received string"; seen 2026-12-07, run_flow refused three times in a row and
// the flow never ran). Here a text value is turned into the type the schema asks for, when the
// text says exactly that and the schema does not also accept text. Anything else is left as it
// is, so the server still refuses what is really wrong.
export function fitArgsToSchema(input, schema) {
  const props = schema?.properties
  if (!input || typeof input !== 'object' || Array.isArray(input) || !props) return input
  const typesOf = (s) => {
    if (!s || typeof s !== 'object') return []
    const alts = [s, ...(Array.isArray(s.anyOf) ? s.anyOf : []), ...(Array.isArray(s.oneOf) ? s.oneOf : [])]
    return alts.flatMap((a) => (Array.isArray(a?.type) ? a.type : a?.type ? [a.type] : []))
  }
  const out = { ...input }
  for (const [k, v] of Object.entries(input)) {
    if (typeof v !== 'string' || !Object.prototype.hasOwnProperty.call(props, k)) continue
    const types = typesOf(props[k])
    if (!types.length || types.includes('string')) continue
    const t = v.trim()
    if (types.includes('boolean') && (t === 'true' || t === 'false')) { out[k] = t === 'true'; continue }
    if ((types.includes('number') || types.includes('integer')) && /^-?\d+(\.\d+)?$/.test(t)) {
      const n = Number(t)
      if (types.includes('number') || Number.isInteger(n)) { out[k] = n; continue }
    }
    if ((types.includes('object') && t.startsWith('{')) || (types.includes('array') && t.startsWith('['))) {
      try {
        const p = JSON.parse(t)
        if (p && typeof p === 'object' && Array.isArray(p) === t.startsWith('[')) out[k] = p
      } catch { /* not JSON: left as text, the server says what is wrong */ }
    }
  }
  return out
}
