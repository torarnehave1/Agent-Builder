// Tests for:
// 1. Dynamic Azure Foundry / Azure OpenAI models (CRUD, encryption, URL normalization, Anthropic & OpenAI adapters)
// 2. Non-Claude /converse loop (runCompat) calling connected MCP services (Canva, Dropbox, etc.) directly
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {
  isAzureModel, validateAzureEndpoint, detectApiFormat, resolveAzureRequestUrl,
  listUserAzureModels, saveUserAzureModel, deleteUserAzureModel, copyUserAzureModels, loadUserAzureModelForRun,
  openAiToAnthropicPayload, anthropicToOpenAiResponse, createAzureProvider,
} from './azure-models.js'
import { connectorCompatCatalogBlock } from './connectors.js'
import { fitMessagesToBudget, toCompatMessages } from './converse-compat.js'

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

// 1. Endpoint validation & URL normalization
assert.equal(isAzureModel('azure/claude-opus-5-5-fast'), true)
assert.equal(isAzureModel('openai/gpt-5.6-sol'), false)
assert.equal(isAzureModel('azure/'), false)

assert.throws(() => validateAzureEndpoint('http://vegraichat.openai.azure.com'), /https/)
assert.throws(() => validateAzureEndpoint('https://evil.example.com/anthropic'), /Azure hostname/)
assert.equal(
  validateAzureEndpoint('https://vegrai-proj.services.ai.azure.com/anthropic/v1/messages'),
  'https://vegrai-proj.services.ai.azure.com/anthropic/v1/messages',
)

assert.equal(detectApiFormat('https://vegrai.services.ai.azure.com/anthropic', 'claude-opus-5-5-fast'), 'anthropic')
assert.equal(detectApiFormat('https://vegrai.services.ai.azure.com', 'claude-opus-5-5-fast'), 'anthropic')
assert.equal(detectApiFormat('https://vegraichat.openai.azure.com', 'gpt-5.2'), 'openai')
assert.equal(detectApiFormat('https://vegraichat.openai.azure.com', 'custom-name', 'anthropic'), 'anthropic')

assert.equal(
  resolveAzureRequestUrl('https://vegrai.services.ai.azure.com/anthropic', 'claude-opus-5-5-fast', 'anthropic'),
  'https://vegrai.services.ai.azure.com/anthropic/v1/messages',
)
assert.equal(
  resolveAzureRequestUrl('https://vegrai.services.ai.azure.com/anthropic/v1/messages', 'claude-opus-5-5-fast', 'anthropic'),
  'https://vegrai.services.ai.azure.com/anthropic/v1/messages',
)
assert.equal(
  resolveAzureRequestUrl('https://vegraichat.openai.azure.com', 'gpt-5.2', 'openai'),
  'https://vegraichat.openai.azure.com/openai/deployments/gpt-5.2/chat/completions?api-version=2025-04-01-preview',
)
assert.equal(
  resolveAzureRequestUrl('https://vegrai.services.ai.azure.com/openai/v1', 'gpt-5.2', 'openai'),
  'https://vegrai.services.ai.azure.com/openai/v1/chat/completions',
)
assert.equal(
  resolveAzureRequestUrl('https://vegrai.services.ai.azure.com/api/projects/VegrAI-proj', 'claude-opus-5-5-fast', 'anthropic'),
  'https://vegrai.services.ai.azure.com/anthropic/v1/messages',
)
assert.equal(
  resolveAzureRequestUrl('https://vegrai.services.ai.azure.com/models/chat/completions', 'gpt-5.2', 'openai'),
  'https://vegrai.services.ai.azure.com/models/chat/completions?api-version=2024-05-01-preview',
)

// 2. CRUD & encryption at rest in D1
const env = { DB: d1(), INTERNAL_SHARED_SECRET: 'test-secret-for-azure-models' }
const saved = await saveUserAzureModel(env, 'user-1', {
  name: 'Claude Opus 5.5 Fast (Azure)',
  endpoint: 'https://vegrai.services.ai.azure.com/anthropic/v1/messages',
  deployment: 'claude-opus-5-5-fast',
  apiKey: 'az-secret-key-123',
})
assert.equal(saved.id, 'claude-opus-5-5-fast')
assert.equal(saved.modelId, 'azure/claude-opus-5-5-fast')
assert.equal(saved.apiFormat, 'anthropic')
assert.equal(saved.hasOwnKey, true)
assert.ok(!('apiKey' in saved), 'apiKey never returned to UI')

// Verify key is encrypted in D1
const rawRow = env.DB.raw.prepare('SELECT * FROM user_azure_models').get()
assert.ok(!JSON.stringify(rawRow).includes('az-secret-key-123'), 'key encrypted at rest')

// Reload for run decrypts the key
const forRun = await loadUserAzureModelForRun(env, 'user-1', 'azure/claude-opus-5-5-fast')
assert.equal(forRun.ownKey, 'az-secret-key-123')
assert.equal(await loadUserAzureModelForRun(env, 'other-user', 'azure/claude-opus-5-5-fast'), null, 'user isolated')

// Updating without apiKey preserves the existing key
const updated = await saveUserAzureModel(env, 'user-1', {
  id: 'claude-opus-5-5-fast',
  name: 'Opus Fast Azure',
  endpoint: 'https://vegrai.services.ai.azure.com/anthropic',
  deployment: 'claude-opus-5-5-fast',
})
assert.equal(updated.hasOwnKey, true)
assert.equal((await loadUserAzureModelForRun(env, 'user-1', 'azure/claude-opus-5-5-fast')).ownKey, 'az-secret-key-123')

// Add a second OpenAI-format Azure endpoint without its own key (uses default Azure key)
const saved2 = await saveUserAzureModel(env, 'user-1', {
  name: 'GPT-5.2 EU',
  endpoint: 'https://vegraichat.openai.azure.com',
  deployment: 'gpt-5.2',
})
assert.equal(saved2.apiFormat, 'openai')
assert.equal(saved2.hasOwnKey, false)
assert.equal((await listUserAzureModels(env, 'user-1')).length, 2)

// 3. Anthropic adapter translation & live mock fetch
const payload = openAiToAnthropicPayload({
  deployment: 'claude-opus-5-5-fast',
  messages: [
    { role: 'system', content: 'You are helpful.' },
    { role: 'user', content: 'Export Canva design' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'canva__export_design', arguments: '{"designId":"DAFbebK4twQ"}' } }] },
    { role: 'tool', tool_call_id: 'tc_1', content: '{"url":"https://export.canva.com/file.pdf"}' },
  ],
  tools: [{ type: 'function', function: { name: 'canva__export_design', description: 'Export', parameters: { type: 'object', properties: { designId: { type: 'string' } } } } }],
})
assert.equal(payload.system[0].text, 'You are helpful.')
assert.deepEqual(payload.system[0].cache_control, { type: 'ephemeral' }, 'system prompt cached')
assert.deepEqual(payload.tools[0].cache_control, { type: 'ephemeral' }, 'tools cached')
assert.equal(payload.messages.length, 3)
assert.equal(payload.messages[1].content[0].type, 'tool_use')
assert.deepEqual(payload.messages[1].content[0].input, { designId: 'DAFbebK4twQ' })
assert.equal(payload.messages[2].content[0].type, 'tool_result')
assert.deepEqual(payload.messages[2].content[0].cache_control, { type: 'ephemeral' }, 'last user/tool_result cached')
assert.equal(payload.tools[0].name, 'canva__export_design')

const back = anthropicToOpenAiResponse({
  content: [
    { type: 'text', text: 'Done!' },
    { type: 'tool_use', id: 'tu_2', name: 'search_tools', input: { query: 'canva' } },
  ],
  usage: { input_tokens: 120, output_tokens: 45, cache_read_input_tokens: 50000, cache_creation_input_tokens: 2000 },
})
assert.equal(back.choices[0].message.content, 'Done!')
assert.equal(back.choices[0].message.tool_calls[0].function.name, 'search_tools')
assert.equal(back.usage.prompt_tokens, 120)
assert.equal(back.usage.completion_tokens, 45)
assert.equal(back.usage.cache_read_input_tokens, 50000)
assert.equal(back.usage.cache_creation_input_tokens, 2000)

// Mock Azure Anthropic fetch
let captured = null
const azureProvider = createAzureProvider(forRun, 'az-secret-key-123', async (url, init) => {
  captured = { url, headers: init.headers, body: JSON.parse(init.body) }
  return new Response(JSON.stringify({
    content: [{ type: 'text', text: 'Hei fra Azure Claude!' }],
    usage: { input_tokens: 10, output_tokens: 5 },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
})
const res = await azureProvider.send({ messages: [{ role: 'user', content: 'Hei' }], tools: [] })
assert.equal(res.ok, true)
assert.equal(captured.url, 'https://vegrai.services.ai.azure.com/anthropic/v1/messages')
assert.equal(captured.headers['x-api-key'], 'az-secret-key-123')
assert.equal(res.data.choices[0].message.content, 'Hei fra Azure Claude!')

// 4. Copy to another user (Superadmin sharing) & delete
const copied = await copyUserAzureModels(env, 'user-1', 'user-stine')
assert.equal(copied.copied, 2)
assert.equal(copied.models.length, 2)
const stineRun = await loadUserAzureModelForRun(env, 'user-stine', 'azure/claude-opus-5-5-fast')
assert.equal(stineRun.ownKey, 'az-secret-key-123', 'encrypted key copied cleanly to target user')
assert.deepEqual(await deleteUserAzureModel(env, 'user-1', 'gpt-5.2'), { removed: true })
assert.equal((await listUserAzureModels(env, 'user-1')).length, 1)
assert.equal((await listUserAzureModels(env, 'user-stine')).length, 2, 'deleting on source keeps target intact')

// 5. connectorCompatCatalogBlock exposes prefixed tool names for OpenAI/Azure models
const compatBlock = connectorCompatCatalogBlock({
  active: [{
    id: 'canva', label: 'Canva', serverName: 'canva',
    tools: [{ name: 'export_design', line: 'Export a Canva design.' }],
  }],
  problems: [],
})
assert.match(compatBlock, /canva__export_design/)
assert.match(compatBlock, /READ ONLY/)

// 6. Cost control: old tool results trimmed + hard sliding window cap in converse-compat
const hugeTurns = []
for (let i = 0; i < 10; i++) {
  hugeTurns.push({ role: 'user', content: `Turn ${i}` })
  hugeTurns.push({
    role: 'assistant',
    content: [
      { type: 'mcp_tool_use', id: `t_${i}`, name: 'search-designs', input: { query: 'x' } },
      { type: 'mcp_tool_result', tool_use_id: `t_${i}`, content: [{ type: 'text', text: 'A'.repeat(20_000) }] },
    ],
  })
}
const compatMsgs = toCompatMessages(hugeTurns, { images: true })
assert.ok(compatMsgs[1].content.length < 2000, 'old tool result trimmed to control cost')
const fitted = fitMessagesToBudget([{ role: 'system', content: 'sys' }, ...compatMsgs], compatMsgs.length, 4000)
assert.equal(fitted.trimmed, true)
assert.ok(fitted.messages.length < compatMsgs.length + 1, 'oldest turns dropped when over budget')
assert.equal(fitted.messages[0].role, 'system')

console.log('test-azure-and-compat: all passed')
