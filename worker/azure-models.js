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

  // Mark the last block of the last user message as cacheable so multi-round tool loops
  // read the prefix from cache (~90% cheaper and doesn't burn UncachedInputTokens quota).
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role === 'user' && Array.isArray(out[i].content) && out[i].content.length) {
      const lastBlock = out[i].content[out[i].content.length - 1]
      out[i].content[out[i].content.length - 1] = { ...lastBlock, cache_control: { type: 'ephemeral' } }
      break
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

/** Build a runCompat-compatible provider for a user's dynamic Azure model. */
export function createAzureProvider(modelCfg, apiKey, fetchFn = fetch) {
  const url = resolveAzureRequestUrl(modelCfg.endpoint, modelCfg.deployment, modelCfg.apiFormat)
  return {
    name: 'azure',
    label: `Azure (${modelCfg.name})`,
    prefix: AZURE_MODEL_PREFIX,
    providerModel: modelCfg.deployment,
    keepReasoning: false,
    configured: Boolean(apiKey),
    missing: 'Ingen Azure API-nøkkel funnet. Legg inn nøkkel på modellen eller under Mine nøkler → Azure.',
    async send({ messages, tools }) {
      if (modelCfg.apiFormat === 'anthropic') {
        const payload = openAiToAnthropicPayload({ deployment: modelCfg.deployment, messages, tools, maxTokens: 8192 })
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
        const data = await res.json().catch(() => ({}))
        if (!res.ok) return { ok: false, status: res.status, data }
        return { ok: true, status: res.status, data: anthropicToOpenAiResponse(data) }
      }

      // OpenAI-compatible Azure endpoint
      const usesCompletionTokens = /^(gpt-5|o1|o3|o4)/i.test(modelCfg.deployment)
      const body = {
        model: modelCfg.deployment,
        messages,
        ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
        ...(usesCompletionTokens ? { max_completion_tokens: 8192 } : { max_tokens: 8192 }),
      }
      if (tools?.length && /^gpt-5\.6/i.test(modelCfg.deployment)) body.reasoning_effort = 'none'
      const res = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-key': apiKey,
        },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      return { ok: res.ok, status: res.status, data }
    },
  }
}
