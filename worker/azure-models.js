// azure-models.js — user-managed dynamic Azure AI Foundry / Azure OpenAI chat endpoints.
//
// Each signed-in user can add, edit and delete as many Azure model deployments as they want
// (both Anthropic Claude deployments like `claude-opus-5-5-fast` and OpenAI-compatible
// deployments like `gpt-5.2` / `gpt-4o`). Optional per-endpoint API keys are encrypted at rest
// in D1 (AES-GCM, key derived by HKDF from INTERNAL_SHARED_SECRET). When no per-endpoint key
// is saved, the user's default Azure key from user-keys-worker is used.

export const AZURE_MODEL_PREFIX = 'azure/'

export function isAzureModel(model) {
  return typeof model === 'string' && model.startsWith(AZURE_MODEL_PREFIX) && model.length > AZURE_MODEL_PREFIX.length
}

const ALLOWED_HOST_SUFFIXES = [
  '.azure.com',
  '.azure-api.net',
  '.cognitiveservices.azure.com',
  '.openai.azure.com',
  '.services.ai.azure.com',
  '.models.ai.azure.com',
]

export function validateAzureEndpoint(raw) {
  const s = String(raw || '').trim()
  if (!s) throw new Error('Endpoint URL is required.')
  let u
  try {
    u = new URL(s)
  } catch {
    throw new Error('Endpoint URL must be a valid https:// URL.')
  }
  if (u.protocol !== 'https:') throw new Error('Endpoint URL must use https://.')
  const host = u.hostname.toLowerCase()
  if (!ALLOWED_HOST_SUFFIXES.some((suf) => host.endsWith(suf))) {
    throw new Error('Endpoint URL must be an Azure hostname (*.azure.com, *.services.ai.azure.com, *.openai.azure.com, *.azure-api.net).')
  }
  return u.toString()
}

export function detectApiFormat(endpoint, deployment, explicit) {
  if (explicit === 'anthropic' || explicit === 'openai') return explicit
  if (/\/anthropic(\/|$)/i.test(String(endpoint || '')) || /^claude/i.test(String(deployment || '').trim())) {
    return 'anthropic'
  }
  return 'openai'
}

export function resolveAzureRequestUrl(endpoint, deployment, apiFormat) {
  const u = new URL(endpoint)
  // If the user pasted a Microsoft Foundry project URL (…/api/projects/<project>),
  // strip the project path — model inference endpoints live at the resource root.
  const rawPath = u.pathname.replace(/\/+$/, '')
  const path = /^\/api\/projects\/[^/]+(\/.*)?$/i.test(rawPath) ? '' : rawPath

  if (apiFormat === 'anthropic') {
    if (/\/messages$/i.test(path)) return u.toString()
    if (/\/anthropic\/v1$/i.test(path)) {
      u.pathname = `${path}/messages`
      return u.toString()
    }
    if (/\/anthropic$/i.test(path)) {
      u.pathname = `${path}/v1/messages`
      return u.toString()
    }
    u.pathname = `${path}/anthropic/v1/messages`
    return u.toString()
  }
  // OpenAI-compatible (Azure OpenAI or Azure AI Foundry)
  if (/\/responses$/i.test(path)) return u.toString()
  if (/\/chat\/completions$/i.test(path)) {
    if (/\/models\/chat\/completions$/i.test(path) && !u.searchParams.has('api-version')) {
      u.searchParams.set('api-version', '2024-05-01-preview')
    }
    return u.toString()
  }
  if (/\/models$/i.test(path)) {
    u.pathname = `${path}/chat/completions`
    if (!u.searchParams.has('api-version')) u.searchParams.set('api-version', '2024-05-01-preview')
    return u.toString()
  }
  if (/\/(openai\/v1|v1)$/i.test(path)) {
    u.pathname = `${path}/chat/completions`
    return u.toString()
  }
  if (u.hostname.toLowerCase().endsWith('.openai.azure.com')) {
    u.pathname = `/openai/deployments/${encodeURIComponent(deployment)}/chat/completions`
    if (!u.searchParams.has('api-version')) u.searchParams.set('api-version', '2025-04-01-preview')
    return u.toString()
  }
  u.pathname = `${path}/openai/v1/chat/completions`
  return u.toString()
}

function slugId(raw) {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return s || `az-${crypto.randomUUID().slice(0, 8)}`
}

async function deriveKey(env) {
  const secret = env?.INTERNAL_SHARED_SECRET
  if (!secret) throw new Error('INTERNAL_SHARED_SECRET is not configured.')
  const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('vegr-azure-models-salt'), info: new TextEncoder().encode('vegr-azure-models-v1') },
    raw,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

async function encryptSecret(env, plaintext) {
  const key = await deriveKey(env)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext))
  return { iv: b64(iv), ciphertext: b64(ct) }
}

async function decryptSecret(env, iv, ciphertext) {
  if (!iv || !ciphertext) return null
  const key = await deriveKey(env)
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ciphertext))
  return new TextDecoder().decode(plain)
}

async function ensureTable(db) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS user_azure_models (
        user_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        deployment TEXT NOT NULL,
        api_format TEXT NOT NULL DEFAULT 'openai',
        iv TEXT,
        ciphertext TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (user_id, id)
      )`,
    )
    .run()
}

function toPublicRow(row) {
  return {
    id: row.id,
    modelId: `${AZURE_MODEL_PREFIX}${row.id}`,
    name: row.name,
    endpoint: row.endpoint,
    deployment: row.deployment,
    apiFormat: row.api_format === 'anthropic' ? 'anthropic' : 'openai',
    hasOwnKey: Boolean(row.iv && row.ciphertext),
    updatedAt: row.updated_at || null,
  }
}

export async function listUserAzureModels(env, userId) {
  if (!env?.DB || !userId) return []
  await ensureTable(env.DB)
  const { results } = await env.DB
    .prepare('SELECT id, name, endpoint, deployment, api_format, iv, ciphertext, updated_at FROM user_azure_models WHERE user_id = ?1 ORDER BY updated_at DESC, name ASC')
    .bind(userId)
    .all()
  return (results || []).map(toPublicRow)
}

export async function saveUserAzureModel(env, userId, input) {
  if (!env?.DB) throw new Error('Database not configured.')
  await ensureTable(env.DB)
  const name = String(input?.name || '').trim()
  const deployment = String(input?.deployment || '').trim()
  const endpoint = validateAzureEndpoint(input?.endpoint)
  if (!deployment) throw new Error('Deployment / model name is required.')
  const finalName = name || deployment
  const apiFormat = detectApiFormat(endpoint, deployment, input?.apiFormat)
  const id = input?.id ? slugId(input.id) : slugId(deployment)

  const existing = await env.DB
    .prepare('SELECT iv, ciphertext FROM user_azure_models WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .first()

  let iv = existing?.iv || null
  let ciphertext = existing?.ciphertext || null
  if (input?.clearKey) {
    iv = null
    ciphertext = null
  } else if (typeof input?.apiKey === 'string' && input.apiKey.trim()) {
    const enc = await encryptSecret(env, input.apiKey.trim())
    iv = enc.iv
    ciphertext = enc.ciphertext
  }

  await env.DB
    .prepare(
      `INSERT INTO user_azure_models (user_id, id, name, endpoint, deployment, api_format, iv, ciphertext, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, datetime('now'))
       ON CONFLICT(user_id, id) DO UPDATE SET
         name = excluded.name,
         endpoint = excluded.endpoint,
         deployment = excluded.deployment,
         api_format = excluded.api_format,
         iv = excluded.iv,
         ciphertext = excluded.ciphertext,
         updated_at = datetime('now')`,
    )
    .bind(userId, id, finalName, endpoint, deployment, apiFormat, iv, ciphertext)
    .run()

  const saved = await env.DB
    .prepare('SELECT id, name, endpoint, deployment, api_format, iv, ciphertext, updated_at FROM user_azure_models WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .first()
  return toPublicRow(saved)
}

export async function deleteUserAzureModel(env, userId, id) {
  if (!env?.DB) throw new Error('Database not configured.')
  await ensureTable(env.DB)
  const existing = await env.DB
    .prepare('SELECT id FROM user_azure_models WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .first()
  if (!existing) return { removed: false }
  await env.DB
    .prepare('DELETE FROM user_azure_models WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return { removed: true }
}

/** Copy all of one user's Azure chat models (including their encrypted keys) to another user.
 *  Superadmin only (enforced by caller). Existing models with the same id are updated. */
export async function copyUserAzureModels(env, fromUserId, toUserId) {
  if (!env?.DB) throw new Error('Database not configured.')
  if (!fromUserId || !toUserId) throw new Error('fromUserId and toUserId are required.')
  if (fromUserId === toUserId) throw new Error('Source and target user cannot be the same.')
  await ensureTable(env.DB)
  const { results } = await env.DB
    .prepare('SELECT id, name, endpoint, deployment, api_format, iv, ciphertext FROM user_azure_models WHERE user_id = ?1')
    .bind(fromUserId)
    .all()
  const rows = results || []
  for (const r of rows) {
    await env.DB
      .prepare(
        `INSERT INTO user_azure_models (user_id, id, name, endpoint, deployment, api_format, iv, ciphertext, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, datetime('now'))
         ON CONFLICT(user_id, id) DO UPDATE SET
           name = excluded.name,
           endpoint = excluded.endpoint,
           deployment = excluded.deployment,
           api_format = excluded.api_format,
           iv = excluded.iv,
           ciphertext = excluded.ciphertext,
           updated_at = datetime('now')`,
      )
      .bind(toUserId, r.id, r.name, r.endpoint, r.deployment, r.api_format, r.iv, r.ciphertext)
      .run()
  }
  return { copied: rows.length, models: await listUserAzureModels(env, toUserId) }
}

export async function loadUserAzureModelForRun(env, userId, modelId) {
  if (!env?.DB || !userId || !isAzureModel(modelId)) return null
  await ensureTable(env.DB)
  const id = modelId.slice(AZURE_MODEL_PREFIX.length)
  const row = await env.DB
    .prepare('SELECT id, name, endpoint, deployment, api_format, iv, ciphertext FROM user_azure_models WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .first()
  if (!row) return null
  const ownKey = row.iv && row.ciphertext ? await decryptSecret(env, row.iv, row.ciphertext) : null
  return {
    id: row.id,
    modelId,
    name: row.name,
    endpoint: row.endpoint,
    deployment: row.deployment,
    apiFormat: row.api_format === 'anthropic' ? 'anthropic' : 'openai',
    ownKey,
  }
}

/** Convert OpenAI-format chat messages + tools into an Anthropic Messages API request body. */
export function openAiToAnthropicPayload({ deployment, messages, tools, maxTokens = 8192 }) {
  const systemParts = []
  const out = []
  const push = (role, blocks) => {
    const list = Array.isArray(blocks) ? blocks : [{ type: 'text', text: String(blocks || '') }]
    const clean = list.filter((b) => b && (b.type !== 'text' || b.text))
    if (!clean.length) return
    const prev = out[out.length - 1]
    if (prev && prev.role === role) prev.content.push(...clean)
    else out.push({ role, content: clean })
  }

  for (const m of messages || []) {
    if (m.role === 'system') {
      if (typeof m.content === 'string' && m.content.trim()) systemParts.push(m.content)
      continue
    }
    if (m.role === 'user') {
      if (typeof m.content === 'string') {
        push('user', [{ type: 'text', text: m.content }])
      } else if (Array.isArray(m.content)) {
        const blocks = []
        for (const p of m.content) {
          if (p?.type === 'text' && p.text) blocks.push({ type: 'text', text: p.text })
          else if (p?.type === 'image_url' && p.image_url?.url) {
            blocks.push({ type: 'image', source: { type: 'url', url: p.image_url.url } })
          }
        }
        push('user', blocks)
      }
      continue
    }
    if (m.role === 'assistant') {
      const blocks = []
      if (typeof m.content === 'string' && m.content.trim()) blocks.push({ type: 'text', text: m.content })
      for (const tc of m.tool_calls || []) {
        let input = {}
        try {
          input = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {}
        } catch {
          input = {}
        }
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input: input && typeof input === 'object' ? input : {} })
      }
      push('assistant', blocks)
      continue
    }
    if (m.role === 'tool') {
      push('user', [{
        type: 'tool_result',
        tool_use_id: m.tool_call_id,
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
      }])
    }
  }

  const anthropicTools = (tools || [])
    .filter((t) => t?.type === 'function' && t.function?.name)
    .map((t) => ({
      name: t.function.name,
      description: t.function.description || t.function.name,
      input_schema: t.function.parameters || { type: 'object', properties: {} },
    }))
  if (anthropicTools.length) {
    anthropicTools[anthropicTools.length - 1].cache_control = { type: 'ephemeral' }
  }

  // Mark the last two user messages as cacheable (up to 4 breakpoints total: tools, system,
  // previous user turn, current user turn) so both intra-turn tool rounds and follow-up turns
  // read the prefix from cache (~90% cheaper and avoids UncachedInputTokens quota churn).
  let userMarks = 0
  for (let i = out.length - 1; i >= 0 && userMarks < 2; i--) {
    if (out[i].role === 'user' && Array.isArray(out[i].content) && out[i].content.length) {
      const lastBlock = out[i].content[out[i].content.length - 1]
      out[i].content[out[i].content.length - 1] = { ...lastBlock, cache_control: { type: 'ephemeral' } }
      userMarks++
    }
  }

  return {
    model: deployment,
    max_tokens: maxTokens,
    ...(systemParts.length
      ? { system: [{ type: 'text', text: systemParts.join('\n\n'), cache_control: { type: 'ephemeral' } }] }
      : {}),
    messages: out,
    ...(anthropicTools.length ? { tools: anthropicTools } : {}),
  }
}

/** Convert an Anthropic Messages API response back into OpenAI chat-completion shape for runCompat. */
export function anthropicToOpenAiResponse(data) {
  const blocks = Array.isArray(data?.content) ? data.content : []
  const text = blocks.filter((b) => b?.type === 'text' && b.text).map((b) => b.text).join('\n\n')
  const toolCalls = blocks
    .filter((b) => b?.type === 'tool_use')
    .map((b) => ({
      id: b.id,
      type: 'function',
      function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
    }))
  return {
    choices: [{
      message: {
        role: 'assistant',
        content: text || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
    }],
    usage: {
      prompt_tokens: Number(data?.usage?.input_tokens) || 0,
      completion_tokens: Number(data?.usage?.output_tokens) || 0,
      cache_read_input_tokens: Number(data?.usage?.cache_read_input_tokens) || 0,
      cache_creation_input_tokens: Number(data?.usage?.cache_creation_input_tokens) || 0,
    },
  }
}

/** Parse an Anthropic Messages SSE stream into the OpenAI-shaped response, forwarding text deltas live. */
async function readAnthropicStream(res, onDelta) {
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let text = ''
  const blocks = new Map()
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const handle = (raw) => {
    let data = ''
    for (const line of raw.split(/\r?\n/)) {
      if (line.startsWith('data:')) data += line.slice(5).trimStart()
    }
    if (!data || data === '[DONE]') return
    let ev
    try { ev = JSON.parse(data) } catch { return }
    if (ev.type === 'message_start' && ev.message?.usage) {
      const u = ev.message.usage
      usage.input_tokens = Number(u.input_tokens) || usage.input_tokens
      usage.cache_read_input_tokens = Number(u.cache_read_input_tokens) || usage.cache_read_input_tokens
      usage.cache_creation_input_tokens = Number(u.cache_creation_input_tokens) || usage.cache_creation_input_tokens
    } else if (ev.type === 'content_block_start' && ev.content_block) {
      const b = ev.content_block
      if (b.type === 'tool_use') {
        blocks.set(ev.index, { type: 'tool_use', id: b.id, name: b.name, json: '', input: b.input })
      } else if (b.type === 'text') {
        blocks.set(ev.index, { type: 'text' })
        if (b.text) { text += b.text; onDelta?.(b.text) }
      }
    } else if (ev.type === 'content_block_delta' && ev.delta) {
      if (ev.delta.type === 'text_delta' && ev.delta.text) {
        text += ev.delta.text
        onDelta?.(ev.delta.text)
      } else if (ev.delta.type === 'input_json_delta' && ev.delta.partial_json) {
        const cur = blocks.get(ev.index)
        if (cur && cur.type === 'tool_use') cur.json += ev.delta.partial_json
      }
    } else if (ev.type === 'message_delta' && ev.usage) {
      const u = ev.usage
      if (u.output_tokens != null) usage.output_tokens = Number(u.output_tokens) || usage.output_tokens
      if (u.input_tokens != null) usage.input_tokens = Number(u.input_tokens) || usage.input_tokens
      if (u.cache_read_input_tokens != null) usage.cache_read_input_tokens = Number(u.cache_read_input_tokens) || usage.cache_read_input_tokens
      if (u.cache_creation_input_tokens != null) usage.cache_creation_input_tokens = Number(u.cache_creation_input_tokens) || usage.cache_creation_input_tokens
    }
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let cut
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      handle(buf.slice(0, cut))
      buf = buf.slice(cut + 2)
    }
  }
  if (buf.trim()) handle(buf)
  const toolCalls = [...blocks.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, b]) => b)
    .filter((b) => b.type === 'tool_use')
    .map((b) => {
      let args = b.json.trim()
      if (!args) args = JSON.stringify(b.input && typeof b.input === 'object' ? b.input : {})
      return { id: b.id, type: 'function', function: { name: b.name, arguments: args } }
    })
  return {
    choices: [{ message: { role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } }],
    usage: {
      prompt_tokens: usage.input_tokens,
      completion_tokens: usage.output_tokens,
      cache_read_input_tokens: usage.cache_read_input_tokens,
      cache_creation_input_tokens: usage.cache_creation_input_tokens,
    },
  }
}

/** Parse an OpenAI chat-completions SSE stream into the standard response shape, forwarding text deltas live. */
async function readOpenAiStream(res, onDelta) {
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let text = ''
  const calls = new Map()
  let usage = null
  const handle = (raw) => {
    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') continue
      let chunk
      try { chunk = JSON.parse(data) } catch { continue }
      if (chunk.usage) usage = chunk.usage
      const delta = chunk.choices?.[0]?.delta
      if (!delta) continue
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content
        onDelta?.(delta.content)
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number(tc.index ?? 0)
          const cur = calls.get(idx) || { id: '', type: 'function', function: { name: '', arguments: '' } }
          if (tc.id) cur.id = tc.id
          if (tc.function?.name) cur.function.name += tc.function.name
          if (tc.function?.arguments) cur.function.arguments += tc.function.arguments
          calls.set(idx, cur)
        }
      }
    }
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let cut
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      handle(buf.slice(0, cut))
      buf = buf.slice(cut + 2)
    }
  }
  if (buf.trim()) handle(buf)
  const toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c)
  return {
    choices: [{ message: { role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } }],
    ...(usage ? { usage } : {}),
  }
}

/** Convert OpenAI chat messages + tools into an OpenAI Responses API (/v1/responses) body. */
export function openAiToResponsesPayload({ deployment, messages, tools, maxTokens = 8192 }) {
  const instructions = []
  const input = []
  let callCounter = 0

  for (const m of messages || []) {
    if (m.role === 'system') {
      if (typeof m.content === 'string' && m.content.trim()) instructions.push(m.content)
      continue
    }
    if (m.role === 'user') {
      if (typeof m.content === 'string') {
        if (m.content) input.push({ role: 'user', content: [{ type: 'input_text', text: m.content }] })
      } else if (Array.isArray(m.content)) {
        const content = []
        for (const p of m.content) {
          if (p?.type === 'text' && p.text) content.push({ type: 'input_text', text: p.text })
          else if (p?.type === 'image_url' && p.image_url?.url) content.push({ type: 'input_image', image_url: p.image_url.url })
        }
        if (content.length) input.push({ role: 'user', content })
      }
      continue
    }
    if (m.role === 'assistant') {
      if (typeof m.content === 'string' && m.content) {
        input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: m.content }] })
      }
      for (const tc of m.tool_calls || []) {
        const callId = tc.id || `call_${++callCounter}`
        const args = typeof tc.function?.arguments === 'string'
          ? tc.function.arguments
          : JSON.stringify(tc.function?.arguments || {})
        input.push({ type: 'function_call', call_id: callId, name: tc.function?.name || '', arguments: args })
      }
      continue
    }
    if (m.role === 'tool') {
      const output = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
      input.push({ type: 'function_call_output', call_id: m.tool_call_id || `call_${++callCounter}`, output })
    }
  }

  const respTools = (tools || [])
    .map((t) => ({
      type: 'function',
      name: t.function?.name || t.name,
      description: t.function?.description || t.description || '',
      parameters: t.function?.parameters || t.parameters || { type: 'object', properties: {} },
    }))
    .filter((t) => t.name)

  return {
    model: deployment,
    ...(instructions.length ? { instructions: instructions.join('\n\n') } : {}),
    input,
    ...(respTools.length ? { tools: respTools, tool_choice: 'auto' } : {}),
    max_output_tokens: maxTokens,
    store: false,
    reasoning: { effort: 'low' },
  }
}

/** Convert an OpenAI Responses API JSON body into the OpenAI Chat Completions shape used by runCompat. */
export function responsesToOpenAiResponse(data) {
  let text = ''
  const toolCalls = []
  for (const item of data?.output || []) {
    if (item?.type === 'message') {
      for (const c of item.content || []) {
        if ((c?.type === 'output_text' || c?.type === 'text') && typeof c.text === 'string') text += c.text
      }
    } else if (item?.type === 'function_call') {
      toolCalls.push({
        id: item.call_id || item.id || `call_${toolCalls.length + 1}`,
        type: 'function',
        function: {
          name: item.name || '',
          arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {}),
        },
      })
    }
  }
  if (!text && typeof data?.output_text === 'string') text = data.output_text
  const u = data?.usage || {}
  const cached = Number(u.input_tokens_details?.cached_tokens || 0)
  return {
    choices: [{ message: { role: 'assistant', content: text || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) } }],
    usage: {
      prompt_tokens: Number(u.input_tokens || 0),
      completion_tokens: Number(u.output_tokens || 0),
      ...(cached ? { prompt_tokens_details: { cached_tokens: cached } } : {}),
    },
  }
}

/** Parse an OpenAI Responses API SSE stream into the standard response shape, forwarding text deltas live. */
async function readResponsesStream(res, onDelta) {
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let text = ''
  const calls = new Map()
  let finalResponse = null
  let streamError = null

  const handle = (raw) => {
    for (const line of raw.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') continue
      let d
      try { d = JSON.parse(data) } catch { continue }
      if (d.type === 'response.output_text.delta' && typeof d.delta === 'string' && d.delta) {
        text += d.delta
        onDelta?.(d.delta)
      } else if (d.type === 'response.output_item.added' && d.item?.type === 'function_call') {
        const idx = Number(d.output_index ?? calls.size)
        calls.set(idx, {
          id: d.item.call_id || d.item.id || '',
          type: 'function',
          function: { name: d.item.name || '', arguments: d.item.arguments || '' },
        })
      } else if (d.type === 'response.function_call_arguments.delta') {
        const idx = Number(d.output_index ?? 0)
        const cur = calls.get(idx) || { id: '', type: 'function', function: { name: '', arguments: '' } }
        if (typeof d.delta === 'string') cur.function.arguments += d.delta
        calls.set(idx, cur)
      } else if (d.type === 'response.function_call_arguments.done') {
        const idx = Number(d.output_index ?? 0)
        const cur = calls.get(idx) || { id: '', type: 'function', function: { name: '', arguments: '' } }
        if (typeof d.arguments === 'string') cur.function.arguments = d.arguments
        calls.set(idx, cur)
      } else if (d.type === 'response.output_item.done' && d.item?.type === 'function_call') {
        const idx = Number(d.output_index ?? calls.size)
        calls.set(idx, {
          id: d.item.call_id || d.item.id || `call_${idx + 1}`,
          type: 'function',
          function: {
            name: d.item.name || '',
            arguments: typeof d.item.arguments === 'string' ? d.item.arguments : JSON.stringify(d.item.arguments || {}),
          },
        })
      } else if (d.type === 'response.completed' || d.type === 'response.incomplete' || d.type === 'response.done') {
        if (d.response) finalResponse = d.response
      } else if (d.type === 'response.failed') {
        streamError = d.response?.error || d.error || { message: 'Azure Responses stream failed.' }
      } else if (d.type === 'error') {
        streamError = d.error || d
      }
    }
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let cut
    while ((cut = buf.indexOf('\n\n')) >= 0) {
      handle(buf.slice(0, cut))
      buf = buf.slice(cut + 2)
    }
  }
  if (buf.trim()) handle(buf)
  if (streamError) return { error: streamError }
  const converted = finalResponse ? responsesToOpenAiResponse(finalResponse) : null
  const streamedCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c)
  const finalCalls = streamedCalls.length ? streamedCalls : (converted?.choices?.[0]?.message?.tool_calls || [])
  const finalText = text || converted?.choices?.[0]?.message?.content || null
  return {
    data: {
      choices: [{ message: { role: 'assistant', content: finalText, ...(finalCalls.length ? { tool_calls: finalCalls } : {}) } }],
      ...(converted?.usage ? { usage: converted.usage } : {}),
    },
  }
}

/** Build a runCompat-compatible provider for a user's dynamic Azure model. */
export function createAzureProvider(modelCfg, apiKey, fetchFn = fetch) {
  const url = resolveAzureRequestUrl(modelCfg.endpoint, modelCfg.deployment, modelCfg.apiFormat)
  const usesResponsesApi = modelCfg.apiFormat !== 'anthropic'
    && (/\/responses(\?|$)/i.test(url) || /^gpt-6/i.test(modelCfg.deployment))
  const responsesUrl = usesResponsesApi
    ? url
      .replace(/\/openai\/deployments\/[^/]+\/chat\/completions(\?.*)?$/i, '/openai/v1/responses')
      .replace(/\/chat\/completions(\?.*)?$/i, '/responses$1')
    : url
  return {
    name: 'azure',
    label: `Azure (${modelCfg.name})`,
    prefix: AZURE_MODEL_PREFIX,
    providerModel: modelCfg.deployment,
    keepReasoning: false,
    configured: Boolean(apiKey),
    missing: 'Ingen Azure API-nøkkel funnet. Legg inn nøkkel på modellen eller under Mine nøkler → Azure.',
    async send({ messages, tools, onDelta }) {
      const wantStream = typeof onDelta === 'function'
      if (modelCfg.apiFormat === 'anthropic') {
        const payload = openAiToAnthropicPayload({ deployment: modelCfg.deployment, messages, tools, maxTokens: 8192 })
        if (wantStream) payload.stream = true
        const res = await fetchFn(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify(payload),
        })
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          return { ok: false, status: res.status, data }
        }
        const ct = String(res.headers?.get?.('content-type') || '').toLowerCase()
        if (wantStream && res.body && ct.includes('text/event-stream')) {
          return { ok: true, status: res.status, data: await readAnthropicStream(res, onDelta), streamed: true }
        }
        const data = await res.json().catch(() => ({}))
        return { ok: true, status: res.status, data: anthropicToOpenAiResponse(data) }
      }

      // OpenAI Responses API (/v1/responses) — required by Azure reasoning models like gpt-6*
      // when using function tools (Azure rejects function tools on /v1/chat/completions unless
      // reasoning_effort='none', and gpt-6.3-astra does not support 'none').
      if (usesResponsesApi) {
        const payload = openAiToResponsesPayload({ deployment: modelCfg.deployment, messages, tools, maxTokens: 8192 })
        if (wantStream) payload.stream = true
        const res = await fetchFn(responsesUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-key': apiKey,
          },
          body: JSON.stringify(payload),
        })
        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          return { ok: false, status: res.status, data }
        }
        const ct = String(res.headers?.get?.('content-type') || '').toLowerCase()
        if (wantStream && res.body && ct.includes('text/event-stream')) {
          const parsed = await readResponsesStream(res, onDelta)
          if (parsed.error) return { ok: false, status: 502, data: { error: parsed.error } }
          return { ok: true, status: res.status, data: parsed.data, streamed: true }
        }
        const data = await res.json().catch(() => ({}))
        return { ok: true, status: res.status, data: responsesToOpenAiResponse(data) }
      }

      // OpenAI-compatible Azure Chat Completions endpoint (gpt-5*, o1/o3/o4 require max_completion_tokens)
      const usesCompletionTokens = /^(gpt-5|gpt-6|o1|o3|o4)/i.test(modelCfg.deployment)
      const makeBody = (withStreamOpts) => {
        const b = {
          model: modelCfg.deployment,
          messages,
          ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
          ...(usesCompletionTokens ? { max_completion_tokens: 8192 } : { max_tokens: 8192 }),
        }
        if (tools?.length && /^gpt-5\.6/i.test(modelCfg.deployment)) b.reasoning_effort = 'none'
        if (wantStream) {
          b.stream = true
          if (withStreamOpts) b.stream_options = { include_usage: true }
        }
        return b
      }
      let res = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-key': apiKey,
        },
        body: JSON.stringify(makeBody(true)),
      })
      if (!res.ok && wantStream && res.status === 400) {
        const errData = await res.json().catch(() => ({}))
        if (/stream_options/i.test(JSON.stringify(errData))) {
          res = await fetchFn(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'api-key': apiKey,
            },
            body: JSON.stringify(makeBody(false)),
          })
        } else {
          return { ok: false, status: res.status, data: errData }
        }
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        return { ok: false, status: res.status, data }
      }
      const ct = String(res.headers?.get?.('content-type') || '').toLowerCase()
      if (wantStream && res.body && ct.includes('text/event-stream')) {
        return { ok: true, status: res.status, data: await readOpenAiStream(res, onDelta), streamed: true }
      }
      const data = await res.json().catch(() => ({}))
      return { ok: true, status: res.status, data }
    },
  }
}
