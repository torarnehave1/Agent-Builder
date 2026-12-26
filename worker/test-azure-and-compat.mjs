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
import {
  fitMessagesToBudget, rankTools, toCompatMessages,
  createSignedUrlIndex, indexSignedUrls, repairSignedUrl, runCompat,
} from './converse-compat.js'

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

// 7. Regression: flow node instructions survive a Yes confirmation turn and even older turns (Luna / SOD-OPP-0013)
const flowNodeText =
  'Node flow of graph "Nytt SOD-OPP produkt (Stine)" (version 25).\n' +
  'label: Nytt SOD-OPP produkt (Stine)\n' +
  'type: flow\n' +
  'metadata: ' + JSON.stringify({ inputs: { bildeUrl: '...', pdfUrl: '...', sku: 'SOD-OPP-0013' }, kind: 'vegr-flow', status: 'test' }) + '\n' +
  'info (2500 chars):\n' + 'X'.repeat(900) + '\n3. Last opp alle PNG-ene og PDF-en med photos_upload_from_url\n'
const confirmTurns = [
  { role: 'user', content: 'Kjør flow på SOD-OPP-0013' },
  { role: 'assistant', content: { fmt: 'openai', msg: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_graph', arguments: '{"graphId":"flow-1","nodeId":"flow"}' } }] } } },
  { role: 'tool', content: { fmt: 'openai', msg: { role: 'tool', tool_call_id: 'c1', content: flowNodeText } } },
  { role: 'assistant', content: { fmt: 'openai', msg: { role: 'assistant', content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'get_graph', arguments: '{"graphId":"plan-1","nodeId":"oppskrifter-canva"}' } }] } } },
  { role: 'tool', content: { fmt: 'openai', msg: { role: 'tool', tool_call_id: 'c2', content: 'SOD-OPP-0013 | Lett kosegenser | DAF1ROMhClM' } } },
  { role: 'assistant', content: { fmt: 'openai', msg: { role: 'assistant', content: 'Vil du at jeg skal fortsette?' } } },
  { role: 'user', content: 'Yes' },
]
const afterYes = toCompatMessages(confirmTurns, { images: true })
const flowMsg = afterYes.find((m) => m.role === 'tool' && m.tool_call_id === 'c1')
assert.ok(flowMsg.content.includes('photos_upload_from_url'), 'flow node instructions stay intact after Yes confirmation')
assert.ok(!flowMsg.content.includes('trimmed earlier tool result'), 'recent user turns are not trimmed')

// Even after 5 more user turns, flow node keeps up to 4500 chars (not chopped at 800)
const longAfterFlow = [
  ...confirmTurns,
  { role: 'assistant', content: { fmt: 'openai', msg: { role: 'assistant', content: 'Done' } } },
  { role: 'user', content: 'Turn 3' },
  { role: 'assistant', content: { fmt: 'openai', msg: { role: 'assistant', content: 'ok 3' } } },
  { role: 'user', content: 'Turn 4' },
  { role: 'assistant', content: { fmt: 'openai', msg: { role: 'assistant', content: 'ok 4' } } },
  { role: 'user', content: 'Turn 5' },
  { role: 'assistant', content: { fmt: 'openai', msg: { role: 'assistant', content: 'ok 5' } } },
  { role: 'user', content: 'Turn 6' },
]
const afterMany = toCompatMessages(longAfterFlow, { images: true })
const oldFlowMsg = afterMany.find((m) => m.role === 'tool' && m.tool_call_id === 'c1')
assert.ok(oldFlowMsg.content.includes('photos_upload_from_url'), 'flow node instructions survive even after 6 user turns')

// 8. rankTools matches exact tool names first and finds photos_upload_from_url for PDF queries
const rankedPdf = rankTools([
  { name: 'import_recording_from_url', description: 'Copy ONE audio file from a direct https URL.' },
  { name: 'photos_upload_from_url', description: 'Copy an image or PDF from an HTTPS URL (e.g. Canva export) into an album and return its permanent CDN URL.' },
  { name: 'create_node_upload', description: 'Upload a large text file as node content.' },
], 'upload PDF to album permanent URL')
assert.equal(rankedPdf[0].name, 'photos_upload_from_url')

const rankedExact = rankTools([
  { name: 'album_list', description: 'List albums.' },
  { name: 'photos_upload_from_url', description: 'Copy an image or PDF into an album.' },
  { name: 'get_album_images', description: 'Get album images.' },
], 'photos_upload_from_url')
assert.equal(rankedExact[0].name, 'photos_upload_from_url')

// 9. Regression: verbatim Canva presigned URL recovery prevents LLM copy-corruption HTTP 400/403
const exactPng4 = 'https://export-download.canva.com/cLEs/DAESGfOcLEs/-1/0/0004-4133704230191030181.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA%2F20261218%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261218T100403Z&X-Amz-Expires=29090&X-Amz-Signature=7f65202355428b470265282e69b69cd438603e126d86565b3aa923019e997cb6&response-expires=Fri%2C%2018%20Dec%202026%2018%3A08%3A53%20GMT'
const exactPdf = 'https://export-download.canva.com/cLEs/DAESGfOcLEs/-1/0-2073307399523292631.pdf?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=2f838f64c7af61d383da29c13082bbdf11621f69b7106dd279f7fee2a2ccab8f&response-expires=Fri%2C%2018%20Dec%202026%2018%3A26%3A42%20GMT'
const idx = createSignedUrlIndex([
  { role: 'tool', content: { fmt: 'openai', msg: { role: 'tool', tool_call_id: 'e1', content: JSON.stringify({ job: { status: 'success', urls: [exactPng4] } }) } } },
])
indexSignedUrls(idx, JSON.stringify({ job: { status: 'success', urls: [exactPdf] } }))

// Case A: LLM dropped %20 into literal spaces
const mangledSpaces = exactPng4.replace('18%20Dec%202026', '18 Dec 2026')
assert.equal(repairSignedUrl(mangledSpaces, idx), exactPng4)

// Case B: LLM corrupted a hex char in X-Amz-Signature
const mangledSig = exactPng4.replace('7f652023', '7f652024')
assert.equal(repairSignedUrl(mangledSig, idx), exactPng4)

// Case C: LLM slipped a digit in the random hash portion of the PNG filename
const mangledHash = exactPng4.replace('4133704230191030181.png', '4133704230191030189.png').replace('7f652023', '00000000')
assert.equal(repairSignedUrl(mangledHash, idx), exactPng4)

// Case D: Canva PDF with truncated query string
const mangledPdf = 'https://export-download.canva.com/cLEs/DAESGfOcLEs/-1/0-2073307399523292631.pdf?X-Amz-Signature=bad'
assert.equal(repairSignedUrl(mangledPdf, idx), exactPdf)

// Case E: Unindexed external URL still encodes literal spaces safely
assert.equal(repairSignedUrl('https://cdn.example.com/a b.png', idx), 'https://cdn.example.com/a%20b.png')

// 10. runCompat exposes and executes preloaded localTools (Chrome extension browser_open)
{
  const seenToolNames = []
  const localCalls = []
  let round = 0
  const mockEnv = {
    KG_WORKER: {
      async fetch() {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'get_graph', description: 'Read graph', inputSchema: { type: 'object', properties: {} } }] } }), { status: 200 })
      },
    },
  }
  const events = []
  const saved = []
  const res = await runCompat({
    env: mockEnv,
    auth: { userId: 'u1', email: 'u1@example.com', role: 'Superadmin' },
    token: 'tok',
    model: 'azure/claude-sonnet-5-5',
    turns: [{ role: 'user', content: 'Open https://example.com' }],
    save: async (t) => { saved.push(t) },
    send: (ev, data) => { events.push({ ev, data }) },
    system: 'System prompt with browser rules',
    localTools: [{
      name: 'browser_open',
      description: 'Open a web page in Chrome',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
      preload: true,
      run: async (callId, input) => {
        localCalls.push({ callId, input })
        events.push({ ev: 'tool_result', data: { callId, tool: 'browser_open', success: true, summary: 'browser_open: ok' } })
        return '<untrusted_page_data>\n{"tabId":7,"title":"Example"}\n</untrusted_page_data>'
      },
    }],
    providerOverride: {
      name: 'azure',
      label: 'Azure',
      configured: true,
      async send({ tools }) {
        round++
        if (round === 1) {
          seenToolNames.push(...tools.map((t) => t.function.name))
          return {
            ok: true, status: 200,
            data: {
              choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c_1', type: 'function', function: { name: 'browser_open', arguments: '{"url":"https://example.com"}' } }] } }],
              usage: { prompt_tokens: 100, completion_tokens: 20 },
            },
          }
        }
        return {
          ok: true, status: 200,
          data: {
            choices: [{ message: { role: 'assistant', content: 'Opened tab 7.' } }],
            usage: { prompt_tokens: 120, completion_tokens: 10 },
          },
        }
      },
    },
  })
  assert.equal(res.stopReason, 'end_turn')
  assert.ok(seenToolNames.includes('browser_open'), 'browser_open is preloaded on round 1')
  assert.equal(localCalls.length, 1)
  assert.deepEqual(localCalls[0].input, { url: 'https://example.com' })
  assert.ok(saved.some((s) => s.role === 'tool' && String(s.content?.msg?.content).includes('"tabId":7')), 'tool result saved in transcript')
}

// 11. Regression: gpt-6* Azure deployments route to /v1/responses (supports function tools + reasoning + SSE streaming)
{
  let capturedUrl = null
  let capturedBody = null
  const gpt6 = createAzureProvider(
    { id: 'gpt-6.3-astra', name: 'gpt-6.3-astra', endpoint: 'https://vegraichat.services.ai.azure.com/openai/v1', deployment: 'gpt-6.3-astra', apiFormat: 'openai' },
    'az-key',
    async (url, init) => {
      capturedUrl = url
      capturedBody = JSON.parse(init.body)
      const sse = [
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hei "}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"verden"}\n\n',
        'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":1,"item":{"type":"function_call","call_id":"call_42","name":"read_graph","arguments":""}}\n\n',
        'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","output_index":1,"delta":"{\\"graphId\\":\\"g-9\\"}"}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","response":{"output":[],"usage":{"input_tokens":50,"input_tokens_details":{"cached_tokens":20},"output_tokens":4}}}\n\n',
      ].join('')
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
  )
  const chunks = []
  const r = await gpt6.send({
    messages: [{ role: 'system', content: 'Du er hjelpsom.' }, { role: 'user', content: 'Hei' }],
    tools: [{ type: 'function', function: { name: 'read_graph', description: 'Read a graph', parameters: { type: 'object', properties: {} } } }],
    onDelta: (c) => chunks.push(c),
  })
  assert.equal(r.ok, true)
  assert.equal(r.streamed, true)
  assert.equal(capturedUrl, 'https://vegraichat.services.ai.azure.com/openai/v1/responses')
  assert.equal(capturedBody.instructions, 'Du er hjelpsom.')
  assert.equal(capturedBody.max_output_tokens, 8192)
  assert.equal(capturedBody.store, false)
  assert.equal(capturedBody.tools[0].name, 'read_graph')
  assert.equal(capturedBody.stream, true)
  assert.deepEqual(chunks, ['Hei ', 'verden'])
  assert.equal(r.data.choices[0].message.content, 'Hei verden')
  assert.equal(r.data.choices[0].message.tool_calls[0].id, 'call_42')
  assert.equal(r.data.choices[0].message.tool_calls[0].function.name, 'read_graph')
  assert.equal(r.data.choices[0].message.tool_calls[0].function.arguments, '{"graphId":"g-9"}')
  assert.equal(r.data.usage.prompt_tokens, 50)
  assert.equal(r.data.usage.prompt_tokens_details.cached_tokens, 20)
}

{
  const azAnthropic = createAzureProvider(
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', endpoint: 'https://vegraichat.services.ai.azure.com/anthropic', deployment: 'claude-sonnet-5-5', apiFormat: 'anthropic' },
    'az-key',
    async () => {
      const sse = [
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"cache_read_input_tokens":5000,"cache_creation_input_tokens":200}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Publiserer "}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"nå."}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_9","name":"publish_graph","input":{}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"graphId\\":\\"g-1\\"}"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":18}}\n\n',
      ].join('')
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
  )
  const chunks = []
  const r = await azAnthropic.send({ messages: [{ role: 'user', content: 'Publiser' }], tools: [], onDelta: (c) => chunks.push(c) })
  assert.equal(r.ok, true)
  assert.equal(r.streamed, true)
  assert.deepEqual(chunks, ['Publiserer ', 'nå.'])
  assert.equal(r.data.choices[0].message.content, 'Publiserer nå.')
  assert.equal(r.data.choices[0].message.tool_calls[0].function.name, 'publish_graph')
  assert.equal(r.data.choices[0].message.tool_calls[0].function.arguments, '{"graphId":"g-1"}')
  assert.equal(r.data.usage.cache_read_input_tokens, 5000)
  assert.equal(r.data.usage.completion_tokens, 18)
}

// 12. Exact tool-name search returns only exact match(es) to keep Azure tools[] cache-stable
{
  const hits = rankTools([
    { name: 'publish_graph', description: 'Publish a graph.' },
    { name: 'unpublish_graph', description: 'Unpublish a graph.' },
    { name: 'create_graph', description: 'Create a graph.' },
  ], 'publish_graph')
  assert.deepEqual(hits.map((h) => h.name), ['publish_graph'])

  const multiExact = rankTools([
    { name: 'publish_graph', description: 'Publish a graph.' },
    { name: 'unpublish_graph', description: 'Unpublish a graph.' },
    { name: 'create_graph', description: 'Create a graph.' },
  ], 'publish_graph, create_graph')
  assert.deepEqual(multiExact.map((h) => h.name).sort(), ['create_graph', 'publish_graph'])
}

// 13. Regression: natural-language queries containing "search" must NOT be hijacked by the 1-word `search` tool
{
  const catalog = [
    { name: 'search', description: 'Search the knowledge graphs available to the authenticated user.' },
    { name: 'perplexity_search', description: 'Search the internet with Perplexity and get a written answer with its sources: current news, facts, web.' },
    { name: 'search_contacts', description: 'Search contacts by name, email or phone.' },
  ]
  const p1 = rankTools(catalog, 'perplexity web search internet')
  assert.equal(p1[0].name, 'perplexity_search', 'perplexity_search must rank #1 for "perplexity web search internet"')
  const p2 = rankTools(catalog, 'Perplexity search web internet facts sources')
  assert.equal(p2[0].name, 'perplexity_search', 'perplexity_search must rank #1 for "Perplexity search web internet facts sources"')
  const c1 = rankTools(catalog, 'search contacts')
  assert.equal(c1[0].name, 'search_contacts', 'search_contacts must rank #1 for "search contacts"')
}

console.log('test-azure-and-compat: all passed')
