/**
 * Agent Worker — HTTP Router
 *
 * Thin routing layer. All logic lives in:
 *   - tool-executors.js   (tool runtime functions)
 *   - tool-definitions.js (tool schemas)
 *   - system-prompt.js    (system prompt + reference docs)
 *   - agent-loop.js       (streaming + non-streaming agent loops)
 *   - openapi-tools.js    (dynamic OpenAPI-to-tool converter)
 *   - template-registry.js (HTML template management)
 */

import { getTemplate, getTemplateVersion, extractTemplateId, listTemplates, DEFAULT_TEMPLATE_ID } from './template-registry.js'
import { loadOpenAPITools } from './openapi-tools.js'
import { TOOL_DEFINITIONS } from './tool-definitions.js'
import { executeTool, executeCreateHtmlFromTemplate, executeAnalyzeNode, executeAnalyzeGraph, executeEnhanceText, pickAppMarker, pickAppUrlMarker, scrapeAppCardLine, isAppCatalogNode, signPublishToken, verifyRealtimeKit } from './tool-executors.js'
import { streamingAgentLoop, executeAgent } from './agent-loop.js'
import { runAutomation, runSingleStep } from './automation-runner.js'
import { buildAutomationSpec } from './automation-builder.js'
import { analyzeSession, analyzeSessionDialog } from './analyze-session.js'
import { CHAT_SYSTEM_PROMPT } from './system-prompt.js'
import { runChatbotSubagent } from './chatbot-subagent.js'
import { runMeetingGraphSubagent } from './meeting-graph-subagent.js'
import { DEFAULT_MODEL, MODELS, KNOWN_MODELS } from './models.js'
import { isRoutable } from './model-router.js'
import { routeAgentRequest } from 'agents'
import { VegvisrAgent } from './agent.js'
import { buildFancyElement, buildSectionElement, buildWNoteElement, buildQuoteElement, buildHeaderImage, buildLeftsideImage, buildRightsideImage, buildYoutubeEmbed, extractYoutubeVideoId, imgixUrl, askGemmaSlot, sanitizeTitle } from './element-builders.js'
import { buildCorsHeaders, applyCorsHeaders, resolveAuthorizedCaller, resolveAuthorizedCallerWithCredentials } from './auth.js'
import { CALLBACK_PATH as CONNECTOR_CALLBACK_PATH, CLIENT_METADATA_PATH as CONNECTOR_CLIENT_METADATA_PATH, clientMetadataUri as connectorClientMetadataUri, redirectUri as connectorRedirectUri, listConnections, describeServerTools, startConnect, finishConnect, connectWithApiKey, saveUserOAuthClient, disconnect as disconnectConnector, safeReturnTo as safeConnectorReturnTo } from './connectors.js'
import { listUserAzureModels, saveUserAzureModel, deleteUserAzureModel, copyUserAzureModels } from './azure-models.js'
import { BrowserBridge, handleBrowserWs, browserDiag } from './browser-bridge.js'
import { handleConverse, handleConverseTurns, handleConverseUsage, checkDailyBudget } from './converse.js'
import { isEngine, transcribePieceCloudflare } from './server-transcribe.js'
import { handleWorldCustomer, commerceContext } from './world-customer.js'
import { handleWorldContacts, mayHoldContacts, worldOriginCors, listWorldContacts, searchWorldContacts, createWorldContact, mutateWorldContactLabels } from './world-contacts.js'
import { handleWorldReports } from './world-reports.js'
import { handleWorldPayments } from './world-payments.js'
import { handleWorldProducts } from './world-products.js'
import { handleWorldAdmins } from './world-admins.js'
import { handleWorldCourse } from './world-course.js'
import { buildImageInput, imageBytesFrom, imageModelInput, sniffImageType } from './image-models.js'
import { buildGithubAuthorizeUrl, exchangeGithubCode, saveGithubConnection, getGithubConnection, disconnectGithub, setGithubReadOnly, disconnectGithubByAccountLogin, disconnectGithubByInstallationId, verifyGithubWebhookSignature } from './github.js'
import { affiliationEdges, interactionEdges, buildNetwork, resolveNames, loadLayout, saveLayout } from './network-analysis.js'
import { buildInstagramAuthorizeUrl, connectInstagram, getInstagramConnection, getInstagramConnectionByIgUserId, disconnectInstagram, verifyInstagramWebhookSignature, subscribeAccountToWebhooks, getAccountSubscriptions, sendInstagramMessage, ingestInboundMessage, getThreadByGroupId, relayGroupMessageToInstagram, replyWindowState, backfillThreadParticipant } from './instagram.js'
import { importRecordingFromUrl } from './recording-import.js'
import { dropboxToPortfolio } from './dropbox-import.js'
import { transcribeRealtimeRecording } from './realtime-transcribe.js'

// ---------------------------------------------------------------------------
// The caller's own X-API-Token, for subrequests to workers that authenticate
// with one (photos-worker, albums-worker, api-worker).
//
// Reads the credential off the REQUEST — X-API-Token, else the vegvisr_token
// cookie or an Authorization bearer, both handled by resolveAuthorizedCaller.
// Never from a body field: a route that looks a token up from body.userId lets
// any caller act as any user by naming their id.
//
// Returns { token, email, userId } or { token: null, error }.
// ---------------------------------------------------------------------------
async function resolveCallerAuth(request, env) {
  const xToken = (request.headers.get('X-API-Token') || '').trim()
  const auth = xToken
    ? await resolveAuthorizedCallerWithCredentials({ authToken: xToken }, env)
    : await resolveAuthorizedCaller(request, env)

  if (!auth?.authenticated) {
    return { token: null, error: 'Unauthorized — send X-API-Token (your emailVerificationToken) or sign in.' }
  }
  const token = String(auth.profile?.emailVerificationToken || auth.authToken || '').trim()
  if (!token) {
    return { token: null, error: 'Signed in, but no API token on the account — log in again to refresh it.' }
  }
  return { token, email: auth.email || null, userId: auth.userId || null }
}

// ---------------------------------------------------------------------------
// Agent version — bump this string when deploying an improvement.
// Every session in the stats DB will be tagged with this version so you can
// compare metrics before/after each change.
// Format: v<number>-<short-description>
// ---------------------------------------------------------------------------
const AGENT_VERSION = 'v5-stats-db'
const AGENT_VERSION_NOTE = 'KG fast-path, history cap, self-check, tool result trimming, KG subagent max turns 10, stats DB'

// ---------------------------------------------------------------------------
// KG Fast-path — bypass Claude for simple read operations
// Saves an entire Anthropic API call for unambiguous KG read queries.
// ---------------------------------------------------------------------------

function detectKgFastPath(message) {
  const m = message.toLowerCase().trim()

  // "list meta areas" / "what meta areas exist" / "show meta areas"
  // Require meta areas to be the primary subject — not just a qualifier like "with meta area X"
  if (/(?:list|show|what|get)\s+(all\s+)?meta.?areas?\b/.test(m)) {
    return { action: 'list_meta_areas', params: {} }
  }

  // Only match clearly plural / bulk-list intents — e.g. "list graphs", "show all graphs", "what graphs do I have"
  // Do NOT match: "list the last graph", "find this graph", "the graph" — those need the agent
  if (/(?:list|show|get|find)\s+(all\s+)?graphs\b/.test(m) || /\bgraphs\b.{0,15}(?:do i have|exist|available)/.test(m)) {
    // Bail out if the message contains intent for a specific/recent/single graph
    if (/\b(last|latest|recent|first|specific|that|this|the)\b/.test(m)) return null
    const metaMatch = message.match(/meta.?area[:\s]+([A-Z][A-Z0-9 _-]+)/i)
                   || message.match(/\barea[:\s]+([A-Z][A-Z0-9 _-]+)/i)
    const metaArea = metaMatch ? metaMatch[1].trim().toUpperCase() : null
    return { action: 'list_graphs', params: metaArea ? { metaArea } : {} }
  }

  return null
}

async function executeKgFastPath({ action, params }, writer, encoder, env, userId) {
  const write = (event, data) =>
    writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
  const startTime = Date.now()

  try {
    if (action === 'list_meta_areas') {
      const res = await env.KG_WORKER.fetch('https://knowledge-graph-worker/listMetaAreas')
      const data = res.ok ? await res.json() : null
      const areas = data?.metaAreas || data?.areas || []
      if (areas.length === 0) {
        write('text', { content: 'No meta areas found.' })
      } else {
        const lines = areas.map(a => `- **${a.metaArea || a}** (${a.count || ''} graphs)`).join('\n')
        write('text', { content: `## Meta Areas\n\n${lines}` })
      }
    }

    if (action === 'list_graphs') {
      const qs = params.metaArea ? `?metaArea=${encodeURIComponent(params.metaArea)}&limit=80` : '?limit=80'
      const res = await env.KG_WORKER.fetch(`https://knowledge-graph-worker/getknowgraphsummaries${qs}`, { headers: { 'x-user-role': 'Superadmin' } })
      const data = res.ok ? await res.json() : null
      const graphs = data?.graphs || data || []
      if (!Array.isArray(graphs) || graphs.length === 0) {
        const label = params.metaArea ? ` with meta area **${params.metaArea}**` : ''
        write('text', { content: `No graphs found${label}.` })
      } else {
        const label = params.metaArea ? ` (meta area: ${params.metaArea})` : ''
        const lines = graphs.map(g =>
          `- [${g.title || g.id}](https://www.vegvisr.org/gnew-viewer?graphId=${g.id})${g.metaArea ? ` — ${g.metaArea}` : ''}`
        ).join('\n')
        write('text', { content: `## Graphs${label}\n\n${lines}` })
      }
    }

    write('done', { turns: 0, fastPath: true })

    if (env.STATS_DB) {
      const now = new Date().toISOString()
      await env.STATS_DB.prepare(
        `INSERT INTO sessions (id, user_id, started_at, ended_at, duration_ms, turns, fast_path, fast_path_action, model, success, version, version_note, cost_usd)
         VALUES (?, ?, ?, ?, ?, 0, 1, ?, 'fast-path', 1, ?, ?, 0)`
      ).bind(
        crypto.randomUUID(), userId || 'unknown',
        new Date(startTime).toISOString(), now, Date.now() - startTime,
        action, AGENT_VERSION, AGENT_VERSION_NOTE
      ).run()
    }
  } catch (err) {
    write('error', { error: `Fast-path failed: ${err.message}` })
  }
}

/**
 * Load dynamic behavior rules from graph_system_prompt.
 * Falls back gracefully if the graph is unavailable.
 */
async function loadDynamicPrompt(env) {
  try {
    const res = await env.KG_WORKER.fetch('https://knowledge-graph-worker/getknowgraph?id=graph_system_prompt')
    if (!res.ok) return ''
    const data = await res.json()
    const nodes = data.nodes || []

    const rules = nodes.filter(n => n.type === 'system-rule').sort((a, b) => (a.metadata?.priority || 99) - (b.metadata?.priority || 99))
    const routing = nodes.filter(n => n.type === 'system-routing')
    const learnings = nodes.filter(n => n.type === 'system-learning')

    if (rules.length === 0 && routing.length === 0 && learnings.length === 0) return ''

    let prompt = '\n\n## Dynamic Behavior Rules (from graph_system_prompt)\n'

    if (rules.length > 0) {
      prompt += '\n### Rules\n'
      for (const r of rules) {
        prompt += `- **${r.label}**: ${r.info}\n`
      }
    }

    if (routing.length > 0) {
      prompt += '\n### Routing\n'
      for (const r of routing) {
        prompt += `- **${r.label}**: ${r.info}\n`
      }
    }

    if (learnings.length > 0) {
      const selfKnowledge = learnings.filter(l => l.metadata?.category === 'architecture' || l.metadata?.category === 'self-knowledge')
      const behaviorLearnings = learnings.filter(l => l.metadata?.category !== 'architecture' && l.metadata?.category !== 'self-knowledge')

      if (selfKnowledge.length > 0) {
        prompt += '\n### Self-Knowledge (about your own system)\n'
        for (const l of selfKnowledge) {
          prompt += `- **${l.label}**: ${l.info}\n`
        }
      }

      if (behaviorLearnings.length > 0) {
        prompt += '\n### Learned Behaviors\n'
        for (const l of behaviorLearnings) {
          prompt += `- **${l.label}**: ${l.info}\n`
        }
      }
    }

    return prompt
  } catch (e) {
    console.error('[loadDynamicPrompt] Failed to load graph_system_prompt:', e.message)
    return ''
  }
}

// ---------------------------------------------------------------------------
// KNOWLEDGE SCOPE — what a signed-in user has decided their agent may read.
//
// A published, login-gated page (iiba.vegr.ai) embeds the `agent-chat` component and
// mounts it with a scope = a metaArea tag. Inside that scope the USER picks which graphs
// the agent may read, and whether it may reach the internet at all. The choice is stored
// per user in config.data.agent_knowledge[scope] and is read SERVER-SIDE on every /chat
// call — the browser sends only the scope name, never the graph list, so a client cannot
// widen its own reach by editing the request. Enforcement is the toolFilter allow-list in
// agent-loop.js, not a sentence in the prompt: with web search off, the internet tools are
// never sent to the model at all.
// ---------------------------------------------------------------------------

// The read-only toolbox a scoped knowledge chat gets. Deliberately small: this surface is
// for answering FROM the selected graphs, not for building anything.
const KNOWLEDGE_TOOLS = [
  'read_graph', 'read_graph_content', 'read_node',
  'search_graphs', 'list_meta_areas', 'analyze_graph',
]
// Added only when the user has switched web search ON.
const KNOWLEDGE_WEB_TOOLS = ['perplexity_search', 'fetch_url']

function normalizeScope(value) {
  // A metaArea tag, with or without the leading '#'. Kept to characters that can appear in
  // one, so the value can go straight into a query string and a prompt.
  const s = String(value == null ? '' : value).trim().replace(/^#/, '')
  return /^[A-Za-z0-9 ._-]{1,60}$/.test(s) ? s : ''
}

// The graphs a scope offers, from the KG worker's own metaArea filter (SQL LIKE).
// The role header matters: without it the worker answers PUBLISHED graphs only, and an
// IIBA member would see 3 of their 8 graphs.
async function fetchScopeUniverse(env, scope, role) {
  const url = `https://knowledge-graph-worker/getknowgraphsummaries?offset=0&limit=100&metaArea=${encodeURIComponent(scope)}`
  const res = await env.KG_WORKER.fetch(url, { headers: { 'x-user-role': role || 'User' } })
  if (!res.ok) throw new Error(`getknowgraphsummaries failed (${res.status})`)
  const data = await res.json()
  return (data.results || []).map(r => {
    const m = r.metadata || {}
    return {
      id: r.id,
      title: m.title || r.title || r.id,
      description: m.description || '',
      metaArea: m.metaArea || '',
      nodeCount: r.nodeCount || 0,
      updatedAt: r.updatedAt || r.createdAt || null,
      // Why the panel can show more graphs than the page's public portfolio does: most of
      // these are drafts, visible here only because the reader is signed in. The panel says
      // so per row rather than leaving two different counts on one page unexplained.
      published: m.publicationState === 'published',
    }
  }).filter(g => g.id)
}

async function readKnowledgePrefs(env, email) {
  if (!email) return {}
  const row = await env.DB.prepare('SELECT data FROM config WHERE email = ?').bind(email).first()
  try {
    const d = JSON.parse(row?.data || '{}')
    const k = d && typeof d.agent_knowledge === 'object' && d.agent_knowledge ? d.agent_knowledge : {}
    return k
  } catch { return {} }
}

// Resolve what this user may actually read in this scope, right now.
// No saved row → every graph in the scope, web search OFF. A first-time member gets an
// agent that knows their World and nothing outside it, rather than an empty one.
// A saved row with graphs: [] is a real, deliberate empty selection — not "unset".
async function resolveKnowledgeScope(env, { email, role, scope }) {
  const universe = await fetchScopeUniverse(env, scope, role)
  const ids = new Set(universe.map(g => g.id))
  const saved = (await readKnowledgePrefs(env, email))[scope]
  if (saved && Array.isArray(saved.graphs)) {
    return {
      scope, universe,
      selected: saved.graphs.filter(id => ids.has(id)),
      webSearch: saved.webSearch === true,
      usingDefault: false,
    }
  }
  return { scope, universe, selected: universe.map(g => g.id), webSearch: false, usingDefault: true }
}

// The prompt half of the scope. The tool filter is what actually holds; this tells the
// model what it is holding, so it answers honestly instead of apologising for a tool it
// cannot see.
function buildKnowledgePrompt(scope, universe, selected, webSearch) {
  const byId = new Map(universe.map(g => [g.id, g]))
  const lines = selected.map(id => {
    const g = byId.get(id)
    return `- "${id}" — ${g ? g.title : id}${g && g.nodeCount ? ` (${g.nodeCount} nodes)` : ''}`
  }).join('\n')
  let p = `\n\n## Knowledge base (${scope}) — chosen by this user\n`
  p += `You are a knowledge assistant for ${scope}. The user has decided what you may read, from a panel on this page.\n`
  p += selected.length
    ? `\nThe ONLY graphs you may read:\n${lines}\n\nUse read_graph / read_graph_content / read_node on these ids. Do not read, list or search for graphs outside this list — even if you can name one. search_graphs may be used to find WHERE inside these graphs something sits, but an answer must come from the graphs above.\n`
    : `\nThe user has currently selected NO graphs. Say so plainly and tell them to open the Knowledge panel and pick at least one — do not try to answer from elsewhere.\n`
  p += webSearch
    ? `\nWeb search is ON: perplexity_search and fetch_url are available. Say clearly which parts of an answer came from the web rather than from the graphs above.\n`
    : `\nWeb search is OFF — the user switched it off. You have NO tool that reaches the internet. When something is not in the graphs above, say that it is not in the selected knowledge and that they can switch it on themselves. Never guess from memory and present it as fact.\n`
  // The control is a "Knowledge" button directly above the chat. Left unsaid, the model
  // invents a location ("the panel on the left of this page") and sends the reader hunting.
  p += `\nThe user changes all of this with the **Knowledge** button directly above this chat — never describe it as being anywhere else on the page, and never name a menu or a sidebar.\n`
  p += `\nDo not name internal tools (read_graph, perplexity_search, …) to the reader; say what you did in plain words. You cannot create, change, publish or delete anything here; this surface is read-only. Answer in the language the user writes in.\n`
  return p
}

// Where /github/oauth/callback may send the browser back to: a vegvisr.org or vegr.ai page (or
// localhost while developing). Anything else is dropped, so the redirect cannot be pointed elsewhere.
function githubReturnTo(raw) {
  if (!raw || typeof raw !== 'string') return null
  try {
    const u = new URL(raw)
    if (!/^https?:$/.test(u.protocol)) return null
    if (!/^(?:localhost|127\.0\.0\.1|(?:[\w-]+\.)*vegvisr\.org|(?:[\w-]+\.)*vegr\.ai)$/i.test(u.hostname)) return null
    if (u.protocol === 'http:' && !/^(?:localhost|127\.0\.0\.1)$/.test(u.hostname)) return null
    return u.toString()
  } catch { return null }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const pathname = url.pathname

    const corsHeaders = buildCorsHeaders(request)

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders })
    }

    if (pathname === '/browser/ws') return handleBrowserWs(request, env)
    if (pathname === '/browser/diag' && request.method === 'GET') {
      const a = await resolveAuthorizedCallerWithCredentials({ authToken: (request.headers.get('X-API-Token') || '').trim() }, env).catch(() => null)
      if (!a?.authenticated || !a.userId) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
      try { return new Response(JSON.stringify(await browserDiag(env, a.userId)), { headers: corsHeaders }) } catch (e) { return new Response(JSON.stringify({ error: String(e?.message || e), stack: String(e?.stack || '').slice(0, 600) }), { status: 500, headers: corsHeaders }) }
    }

    // Route WebSocket + agent requests to VegvisrAgent Durable Object
    const agentResponse = await routeAgentRequest(request, env)
    if (agentResponse) {
      // WebSocket upgrade responses (101) must not be modified
      if (agentResponse.status === 101 || request.headers.get('Upgrade') === 'websocket') {
        return agentResponse
      }
      return applyCorsHeaders(request, agentResponse)
    }

    try {
      // GET /bots — List all registered chat bots (for @mention in AgentChat)
      if (pathname === '/bots' && request.method === 'GET') {
        // Query bots directly from CHAT_DB — bots are global, not per-user
        const { results } = await env.CHAT_DB.prepare(
          'SELECT id, name, username, avatar_url, is_active FROM chat_bots WHERE is_active = 1 ORDER BY name'
        ).all()
        const bots = (results || []).map(b => ({ id: b.id, name: b.name, username: b.username, avatar_url: b.avatar_url }))
        return new Response(JSON.stringify({ bots }), { headers: corsHeaders })
      }

      // GET /work-contexts — Work Context cards for the UI.
      // Graph-driven (NOT hardcoded): reads nodes of type 'work-context' from the
      // Work Contexts graph. Each node describes one selectable context: title
      // (label), description (info), and a metadata bundle
      // { icon, targetGraphId, tools[], starterPrompts[], order, color }.
      // Add/edit a context = edit that graph in the Knowledge Editor. No code
      // change. (See Lesson 25 — capability defined in a graph, not in code.)
      if (pathname === '/work-contexts' && request.method === 'GET') {
        // Stable home of the work-context definitions (UUID — KG requires v4 ids).
        const WORK_CONTEXTS_GRAPH_ID = '0b61898c-c892-4dbc-9e35-2980e274a5d8'
        // Map each tool name → a short, human-readable capability summary so the
        // UI can tell the user what a context can do in plain language (not raw
        // tool names). Sourced from the tool's own description (first sentence).
        const toolSummary = (name) => {
          const def = TOOL_DEFINITIONS.find(t => t.name === name)
          if (!def || !def.description) {
            // Fallback: humanize the tool name (register_world_founder → "Register world founder")
            const words = name.replace(/_/g, ' ')
            return words.charAt(0).toUpperCase() + words.slice(1)
          }
          const first = def.description.split(/(?<=[.!?])\s/)[0].trim()
          return first.length > 90 ? first.slice(0, 87).trimEnd() + '…' : first
        }
        try {
          const res = await env.KG_WORKER.fetch(`https://knowledge-graph-worker/getknowgraph?id=${WORK_CONTEXTS_GRAPH_ID}`)
          if (!res.ok) {
            // Graph not created yet → empty list, not an error.
            return new Response(JSON.stringify({ contexts: [] }), { headers: corsHeaders })
          }
          const data = await res.json()
          const contexts = (data.nodes || [])
            .filter(n => n.type === 'work-context' && n.visible !== false)
            .map(n => {
              const m = n.metadata || {}
              const toolNames = Array.isArray(m.tools) ? m.tools : []
              return {
                id: n.id,
                title: n.label || n.id,
                description: (n.info || '').trim(),
                color: n.color || m.color || null,
                icon: m.icon || 'ti-square',
                targetGraphId: m.targetGraphId || '',
                // Friendly capability list for the UI: { name, summary }.
                capabilities: toolNames.map(name => ({ name, summary: toolSummary(name) })),
                starterPrompts: Array.isArray(m.starterPrompts) ? m.starterPrompts : [],
                order: typeof m.order === 'number' ? m.order : 999,
              }
            })
            .sort((a, b) => a.order - b.order)
          return new Response(JSON.stringify({ contexts }), { headers: corsHeaders })
        } catch (err) {
          console.error('[/work-contexts] error', err)
          return new Response(JSON.stringify({ contexts: [], error: err?.message || 'failed' }), { headers: corsHeaders })
        }
      }

      // GET/POST /world-app-interests — a World Founder's app selections (Apps tab).
      // GET  → { universe:[{id,title}] (from the App Catalog), selected:[appId...] }.
      // POST { apps:[appId...] } → saves selected ids to config.data.app_interests.
      // Auth: X-API-Token (the founder's emailVerificationToken) → resolves the user.
      // Unselected apps stay in the universe (selection is just the marked subset);
      // deselecting removes from the list but never deletes — still selectable later.
      if (pathname === '/world-app-interests' && (request.method === 'GET' || request.method === 'POST')) {
        const xToken = request.headers.get('X-API-Token') || ''
        const auth = await resolveAuthorizedCallerWithCredentials({ authToken: xToken }, env)
        const founderEmail = auth?.email
        if (!founderEmail) {
          return new Response(JSON.stringify({ error: 'Unauthorized — a valid X-API-Token is required' }), { status: 401, headers: corsHeaders })
        }

        if (request.method === 'POST') {
          const body = await request.json().catch(() => ({}))
          const apps = Array.isArray(body.apps) ? body.apps.filter(a => typeof a === 'string') : []
          const row = await env.DB.prepare('SELECT data FROM config WHERE email = ?').bind(founderEmail).first()
          let data = {}
          try { data = JSON.parse(row?.data || '{}') } catch { data = {} }
          if (!data || typeof data !== 'object') data = {}
          data.app_interests = apps
          await env.DB.prepare('UPDATE config SET data = ? WHERE email = ?').bind(JSON.stringify(data), founderEmail).run()
          return new Response(JSON.stringify({ success: true, selected: apps }), { headers: corsHeaders })
        }

        // GET — the app universe (App Catalog) + this founder's current selection.
        const APP_CATALOG_GRAPH_ID = '6074a2bf-082b-4e92-a91d-eeab94c69b66'
        let universe = []
        try {
          const res = await env.KG_WORKER.fetch(`https://knowledge-graph-worker/getknowgraph?id=${APP_CATALOG_GRAPH_ID}`)
          if (res.ok) {
            const g = await res.json()
            universe = (g.nodes || [])
              .filter(isAppCatalogNode)
              .map(n => {
                const info = n.info || ''
                const logoM = info.match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/)
                // Marker contract (see pickAppMarker in tool-executors.js) — the node body is
                // the editable surface. A missing marker falls back to the old scraping below,
                // so unmigrated catalog nodes keep rendering exactly as before.
                const intro = pickAppMarker(info, 'INTRO')
                const longDesc = pickAppMarker(info, 'DESCRIPTION')
                const appUrl = pickAppUrlMarker(info)
                // Same helper the marker migration uses, so the two can never disagree
                // about which line is the card line.
                let desc = scrapeAppCardLine(info)
                if (desc.length > 130) desc = desc.slice(0, 127) + '…'
                const m = n.metadata || {}
                return {
                  id: n.id, title: n.label || n.id, logo: logoM ? logoM[1] : '',
                  // INTRO is used verbatim (no truncation) — the card clamps with CSS.
                  description: intro || desc,
                  long_description: longDesc || m.capabilities_summary || '',
                  url: appUrl,
                  capabilities_summary: m.capabilities_summary || '',
                  highlights: Array.isArray(m.highlights) ? m.highlights : [],
                }
              })
          }
        } catch (err) { console.error('[/world-app-interests] universe fetch failed', err) }
        const row = await env.DB.prepare('SELECT data FROM config WHERE email = ?').bind(founderEmail).first()
        let selected = []
        try { const d = JSON.parse(row?.data || '{}'); if (Array.isArray(d.app_interests)) selected = d.app_interests } catch { selected = [] }
        return new Response(JSON.stringify({ universe, selected }), { headers: corsHeaders })
      }

      // GET/POST /agent-knowledge — what a signed-in user lets their agent read in one scope.
      //
      // The Knowledge panel in the `agent-chat` component talks to this and to nothing else.
      // Auth: X-API-Token (the user's emailVerificationToken) — the same value vegvisr-auth
      // already keeps in localStorage['vegvisr_user'].token on every gated page.
      //
      // GET  ?scope=IIBA → { scope, universe:[{id,title,description,nodeCount,updatedAt}],
      //                      selected:[graphId...], webSearch, usingDefault }
      // POST { scope, graphs:[graphId...], webSearch } → saves to config.data.agent_knowledge[scope].
      //
      // POST intersects `graphs` with the scope's universe server-side, so a client cannot
      // store a graph outside its own scope and have /chat honour it later.
      if (pathname === '/agent-knowledge' && (request.method === 'GET' || request.method === 'POST')) {
        const xToken = request.headers.get('X-API-Token') || ''
        const auth = xToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: xToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.email) {
          return new Response(JSON.stringify({ error: 'Unauthorized — a valid X-API-Token is required' }), { status: 401, headers: corsHeaders })
        }

        const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {}
        const scope = normalizeScope(request.method === 'POST' ? body.scope : url.searchParams.get('scope'))
        if (!scope) {
          return new Response(JSON.stringify({ error: 'scope is required (a metaArea tag, e.g. "IIBA")' }), { status: 400, headers: corsHeaders })
        }

        let universe = []
        try {
          universe = await fetchScopeUniverse(env, scope, auth.role)
        } catch (err) {
          console.error('[/agent-knowledge] universe fetch failed', err)
          return new Response(JSON.stringify({ error: `Could not read the graphs for scope "${scope}": ${err.message}` }), { status: 502, headers: corsHeaders })
        }

        if (request.method === 'POST') {
          const ids = new Set(universe.map(g => g.id))
          const graphs = (Array.isArray(body.graphs) ? body.graphs : []).filter(g => typeof g === 'string' && ids.has(g))
          const webSearch = body.webSearch === true
          const row = await env.DB.prepare('SELECT data FROM config WHERE email = ?').bind(auth.email).first()
          let data = {}
          try { data = JSON.parse(row?.data || '{}') } catch { data = {} }
          if (!data || typeof data !== 'object') data = {}
          if (!data.agent_knowledge || typeof data.agent_knowledge !== 'object') data.agent_knowledge = {}
          data.agent_knowledge[scope] = { graphs, webSearch, updatedAt: new Date().toISOString() }
          await env.DB.prepare('UPDATE config SET data = ? WHERE email = ?').bind(JSON.stringify(data), auth.email).run()
          console.log(`[/agent-knowledge] ${auth.email} scope=${scope} graphs=${graphs.length}/${universe.length} web=${webSearch}`)
          return new Response(JSON.stringify({ success: true, scope, universe, selected: graphs, webSearch, usingDefault: false }), { headers: corsHeaders })
        }

        const ids = new Set(universe.map(g => g.id))
        const saved = (await readKnowledgePrefs(env, auth.email))[scope]
        const hasSaved = saved && Array.isArray(saved.graphs)
        return new Response(JSON.stringify({
          scope,
          universe,
          selected: hasSaved ? saved.graphs.filter(id => ids.has(id)) : universe.map(g => g.id),
          webSearch: hasSaved ? saved.webSearch === true : false,
          usingDefault: !hasSaved,
        }), { headers: corsHeaders })
      }

      // GET/POST /world-credentials — a World's Cloudflare token, WITHOUT the agent chat.
      //
      // Why this endpoint exists: setup_world takes cf_api_token as a tool argument, so the only
      // way to supply it was to type it into the chat — where the model provider sees and logs it.
      // One token was burned that way on 2026-09-23. Here the secret goes browser → worker → D1 and
      // is never part of a prompt, never in a tool call, never in an SSE stream.
      //
      // GET  ?domain=<d> → { founder_email, cf_account_id, token_stored, token_suffix, token_live }
      //                    — state only. The token itself is NEVER returned, by any path.
      // POST { domain, cf_api_token, cf_account_id?, founder_email? } → stores it via the SAME
      //                    executor the agent uses (set_world_credentials), which verifies the token
      //                    against Cloudflare and rejects a typo'd account id before writing.
      // Auth: X-API-Token (emailVerificationToken) AND role Superadmin.
      if (pathname === '/world-credentials' && (request.method === 'GET' || request.method === 'POST')) {
        const xToken = request.headers.get('X-API-Token') || ''
        const auth = await resolveAuthorizedCallerWithCredentials({ authToken: xToken }, env)
        if (!auth?.authenticated) {
          return new Response(JSON.stringify({ error: 'Unauthorized — a valid X-API-Token is required' }), { status: 401, headers: corsHeaders })
        }
        if (String(auth.role || '').trim() !== 'Superadmin') {
          return new Response(JSON.stringify({ error: 'Superadmin role required to read or set World credentials.' }), { status: 403, headers: corsHeaders })
        }

        // GET ?list=1 → the Worlds this operator can pick from. Typing a domain by hand is how a
        // token lands on the wrong World; the picker means the domain always comes from the registry.
        if (request.method === 'GET' && url.searchParams.get('list')) {
          const rows = await env.DB.prepare(
            `SELECT w.domain, w.founder_email, w.hosting_model, w.cf_account_id,
                    CASE WHEN c.cf_api_token IS NOT NULL AND c.cf_api_token != '' THEN 1 ELSE 0 END AS token_stored
             FROM world_founders w LEFT JOIN config c ON c.email = w.founder_email
             GROUP BY w.domain ORDER BY w.domain`
          ).all()
          return new Response(JSON.stringify({ worlds: (rows?.results || []).map(r => ({
            domain: r.domain,
            founder_email: r.founder_email,
            hosting_model: r.hosting_model,
            cf_account_id: r.cf_account_id,
            token_stored: Boolean(r.token_stored),
          })) }), { headers: corsHeaders })
        }

        const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {}
        const domain = String((request.method === 'POST' ? body.domain : url.searchParams.get('domain')) || '').trim().toLowerCase()
        if (!domain) {
          return new Response(JSON.stringify({ error: "domain is required, e.g. 'alivenesslab.org'." }), { status: 400, headers: corsHeaders })
        }

        // Which founder this World's credentials belong to. Passing the wrong one is how a World's
        // token landed on the operator's own profile on 2026-09-23, so resolve it from the registry
        // rather than from whoever is signed in.
        let founderEmail = String(body.founder_email || '').trim().toLowerCase()
        if (!founderEmail) {
          const wf = await env.DB.prepare('SELECT founder_email FROM world_founders WHERE domain = ? ORDER BY created_at LIMIT 1').bind(domain).first()
          founderEmail = String(wf?.founder_email || '').toLowerCase()
        }
        if (!founderEmail) {
          return new Response(JSON.stringify({ error: `No World is registered for ${domain} and no founder_email was given.` }), { status: 400, headers: corsHeaders })
        }

        // POST { domain, rtk_app_id?, rtk_token? } — the World's OWN RealtimeKit app. Separate from
        // cf_api_token on purpose: that one is the brand-proxy Workers/KV/DNS token, and a
        // Realtime-only token written there breaks every proxy deploy. Same executor as the chat
        // tool (setup_realtime_kit), which verifies the app+token pair against Cloudflare first.
        if (request.method === 'POST' && (body.rtk_app_id || body.rtk_token)) {
          const result = await executeTool('setup_realtime_kit', {
            userId: auth.userId,
            authContext: { userId: auth.userId, role: auth.role, profile: auth.profile },
            founder_email: founderEmail,
            app_id: String(body.rtk_app_id || '').trim(),
            rtk_token: String(body.rtk_token || '').trim(),
          }, env)
          const { rtk_token: _dropRtk, ...safe } = result || {}
          // "incomplete" (no bucket yet) still means the Realtime pair was stored.
          const stored = result && result.stored !== false && result.configured
          return new Response(JSON.stringify({
            ...safe,
            success: Boolean(stored),
            message: stored
              ? `Realtime app stored for ${founderEmail} and accepted by Cloudflare.${safe.missing && safe.missing.length ? ` Still missing: ${safe.missing.join(', ')}.` : ''}`
              : (safe.error || 'Nothing stored.'),
          }), { status: stored ? 200 : 400, headers: corsHeaders })
        }

        if (request.method === 'POST') {
          const cfApiToken = String(body.cf_api_token || '').trim()
          if (!cfApiToken) {
            return new Response(JSON.stringify({ error: 'cf_api_token is required.' }), { status: 400, headers: corsHeaders })
          }
          // Same executor the agent calls: it verifies the token (user- AND account-scoped verify),
          // rejects an invalid account id, records what it replaced, and never echoes the secret.
          const result = await executeTool('set_world_credentials', {
            userId: auth.userId,
            authContext: { userId: auth.userId, role: auth.role, profile: auth.profile },
            domain,
            founder_email: founderEmail,
            cf_account_id: String(body.cf_account_id || '').trim(),
            cf_api_token: cfApiToken,
          }, env)
          // Belt and braces: strip anything token-shaped before it leaves the worker.
          const { cf_api_token: _drop, ...safe } = result || {}
          return new Response(JSON.stringify(safe), { status: result?.success === false ? 400 : 200, headers: corsHeaders })
        }

        // GET — state only, so the UI can say "stored and accepted" without ever holding the secret.
        const row = await env.DB.prepare('SELECT cf_account_id, cf_api_token, cf_kv_namespace_id, cf_rtk_app_id, cf_rtk_token, cf_r2_bucket FROM config WHERE email = ?').bind(founderEmail).first()
        const stored = String(row?.cf_api_token || '').trim()
        let tokenLive = null
        if (stored) {
          try {
            const r = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', { headers: { Authorization: `Bearer ${stored}` } })
            const j = await r.json().catch(() => ({}))
            tokenLive = Boolean(j?.success && j?.result?.status === 'active')
            if (!tokenLive && row?.cf_account_id) {
              const r2 = await fetch(`https://api.cloudflare.com/client/v4/accounts/${row.cf_account_id}/tokens/verify`, { headers: { Authorization: `Bearer ${stored}` } })
              const j2 = await r2.json().catch(() => ({}))
              tokenLive = Boolean(j2?.success && j2?.result?.status === 'active')
            }
          } catch { tokenLive = null }
        }
        return new Response(JSON.stringify({
          domain,
          founder_email: founderEmail,
          cf_account_id: row?.cf_account_id || null,
          kv_namespace_id: row?.cf_kv_namespace_id || null,
          token_stored: Boolean(stored),
          token_suffix: stored ? `...${stored.slice(-6)}` : null,
          token_live: tokenLive,
          ...(await (async () => {
            const rtkApp = String(row?.cf_rtk_app_id || '').trim()
            const rtkTok = String(row?.cf_rtk_token || '').trim()
            let rtkLive = null
            let rtkError = null
            if (rtkApp && rtkTok) {
              const v = await verifyRealtimeKit(row?.cf_account_id, rtkApp, rtkTok)
              rtkLive = v.ok ? true : (v.status ? false : null)
              if (!v.ok) rtkError = v.error
            }
            return {
              rtk_app_id: rtkApp || null,
              rtk_token_stored: Boolean(rtkTok),
              rtk_token_suffix: rtkTok ? `...${rtkTok.slice(-6)}` : null,
              rtk_live: rtkLive,
              rtk_error: rtkError,
              r2_bucket: row?.cf_r2_bucket || null,
            }
          })()),
        }), { headers: corsHeaders })
      }

      // GET /github/status — is the current user connected? Used by the Settings tab.
      if (pathname === '/github/status' && request.method === 'GET') {
        const statusToken = url.searchParams.get('authToken') || ''
        const auth = statusToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: statusToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        const conn = await getGithubConnection(env, auth.userId).catch(() => null)
        return new Response(JSON.stringify({
          connected: !!conn,
          accountLogin: conn?.account_login || null,
          readOnly: !!conn?.read_only,
        }), { headers: corsHeaders })
      }

      // POST /github/read-only — toggle the hard write-lock independent of
      // the per-call confirmed:true gate already on the write tools.
      if (pathname === '/github/read-only' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const auth = body.authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        await setGithubReadOnly(env, auth.userId, !!body.readOnly)
        return new Response(JSON.stringify({ success: true, readOnly: !!body.readOnly }), { headers: corsHeaders })
      }

      // ── One audio piece through Cloudflare Whisper (2026-12-06) ──
      // The apps cut an audio file into 2-minute WAV pieces in the browser and send each to
      // openai-worker /audio. This is the same door for the Cloudflare speech model, so the model
      // picked under Transkripsjon also works for a file dropped in the chat. Signed-in callers
      // only (the platform pays for Workers AI); a piece is at most 12 MB.
      if (pathname === '/transcribe/piece' && request.method === 'POST') {
        const tok = (request.headers.get('X-API-Token') || '').trim()
        const auth = tok ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env) : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized — send X-API-Token.' }), { status: 401, headers: corsHeaders })
        const form = await request.formData().catch(() => null)
        const file = form?.get('file')
        if (!file || typeof file === 'string') return new Response(JSON.stringify({ error: 'file is required (multipart form).' }), { status: 400, headers: corsHeaders })
        if (file.size > 12 * 1024 * 1024) return new Response(JSON.stringify({ error: `The piece is ${(file.size / 1048576).toFixed(1)} MB; at most 12 MB.` }), { status: 413, headers: corsHeaders })
        try {
          const lang = String(form.get('language') || '').trim()
          const r = await transcribePieceCloudflare(env, file, lang || undefined)
          return new Response(JSON.stringify({ text: r.text, segments: r.segments, duration: r.seconds, model: r.model, ms: r.ms }), { headers: corsHeaders })
        } catch (e) {
          return new Response(JSON.stringify({ error: e.message }), { status: 502, headers: corsHeaders })
        }
      }

      // ── Dynamic Azure Foundry / Azure OpenAI chat models (per user) ──
      if (pathname === '/azure-models' && request.method === 'GET') {
        const tok = (request.headers.get('X-API-Token') || '').trim()
        const auth = tok ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env) : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized — send X-API-Token.' }), { status: 401, headers: corsHeaders })
        return new Response(JSON.stringify({ models: await listUserAzureModels(env, auth.userId) }), { headers: corsHeaders })
      }
      if (pathname === '/azure-models' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const tok = (request.headers.get('X-API-Token') || body.authToken || '').trim()
        const auth = tok ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env) : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized — send X-API-Token.' }), { status: 401, headers: corsHeaders })
        try {
          const model = await saveUserAzureModel(env, auth.userId, body)
          return new Response(JSON.stringify({ model }), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err?.message || String(err) }), { status: 400, headers: corsHeaders })
        }
      }
      if (pathname.startsWith('/azure-models/') && request.method === 'DELETE') {
        const tok = (request.headers.get('X-API-Token') || '').trim()
        const auth = tok ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env) : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized — send X-API-Token.' }), { status: 401, headers: corsHeaders })
        const id = decodeURIComponent(pathname.slice('/azure-models/'.length))
        const result = await deleteUserAzureModel(env, auth.userId, id)
        return new Response(JSON.stringify(result), { headers: corsHeaders })
      }
      // Superadmin: inspect, copy or remove Azure chat models for another user
      if (pathname === '/admin/azure-models' && request.method === 'GET') {
        const tok = (request.headers.get('X-API-Token') || '').trim()
        const auth = tok ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env) : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        if (auth.role !== 'Superadmin') return new Response(JSON.stringify({ error: 'Superadmin only.' }), { status: 403, headers: corsHeaders })
        const targetUserId = (url.searchParams.get('userId') || '').trim()
        if (!targetUserId) return new Response(JSON.stringify({ error: 'userId is required' }), { status: 400, headers: corsHeaders })
        return new Response(JSON.stringify({ models: await listUserAzureModels(env, targetUserId) }), { headers: corsHeaders })
      }
      if (pathname === '/admin/azure-models/copy' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const tok = (request.headers.get('X-API-Token') || body.authToken || '').trim()
        const auth = tok ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env) : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        if (auth.role !== 'Superadmin') return new Response(JSON.stringify({ error: 'Superadmin only.' }), { status: 403, headers: corsHeaders })
        const targetUserId = String(body.targetUserId || '').trim()
        if (!targetUserId) return new Response(JSON.stringify({ error: 'targetUserId is required' }), { status: 400, headers: corsHeaders })
        try {
          const result = await copyUserAzureModels(env, auth.userId, targetUserId)
          return new Response(JSON.stringify(result), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err?.message || String(err) }), { status: 400, headers: corsHeaders })
        }
      }
      if (pathname.startsWith('/admin/azure-models/') && request.method === 'DELETE') {
        const tok = (request.headers.get('X-API-Token') || '').trim()
        const auth = tok ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env) : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        if (auth.role !== 'Superadmin') return new Response(JSON.stringify({ error: 'Superadmin only.' }), { status: 403, headers: corsHeaders })
        const targetUserId = (url.searchParams.get('userId') || '').trim()
        if (!targetUserId) return new Response(JSON.stringify({ error: 'userId is required' }), { status: 400, headers: corsHeaders })
        const id = decodeURIComponent(pathname.slice('/admin/azure-models/'.length))
        const result = await deleteUserAzureModel(env, targetUserId, id)
        return new Response(JSON.stringify(result), { headers: corsHeaders })
      }

      // ── Connectors (2026-12-03): the person's own remote MCP services (Dropbox …), read only. ──
      // See connectors.js. The login token travels in a header or a POST body, never in a URL.
      if (pathname === '/connectors' && request.method === 'GET') {
        const tok = (request.headers.get('X-API-Token') || '').trim()
        const auth = tok ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env) : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized — send X-API-Token.' }), { status: 401, headers: corsHeaders })
        return new Response(JSON.stringify({ connectors: await listConnections(env, auth.userId, { role: auth.role }) }), { headers: corsHeaders })
      }

      // GET /connectors/tools?connector=<id> — Superadmin: every tool the caller's own connected server
      // offers, its annotations and whether decision A enables it (checking a new connector, 2026-12-04).
      if (pathname === '/connectors/tools' && request.method === 'GET') {
        const tok = (request.headers.get('X-API-Token') || '').trim()
        const auth = tok ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env) : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized — send X-API-Token.' }), { status: 401, headers: corsHeaders })
        if (auth.role !== 'Superadmin') return new Response(JSON.stringify({ error: 'Superadmin only.' }), { status: 403, headers: corsHeaders })
        try {
          const full = String(url.searchParams.get('full') || '').split(',').map((x) => x.trim()).filter(Boolean)
          const tools = await describeServerTools(env, auth.userId, String(url.searchParams.get('connector') || ''), {}, { full })
          return new Response(JSON.stringify({ count: tools.length, enabled: tools.filter((t) => t.enabled).length, tools }), { headers: corsHeaders })
        } catch (err) {
          const status = err?.code === 'unknown' ? 404 : err?.code === 'not_connected' ? 409 : 502
          return new Response(JSON.stringify({ error: err?.message || String(err), code: err?.code }), { status, headers: corsHeaders })
        }
      }

      if (pathname === '/connectors/start' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const auth = body.authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        try {
          const r = await startConnect(env, auth.userId, String(body.connector || ''), body.returnTo, {}, { role: auth.role })
          return new Response(JSON.stringify(r), { headers: corsHeaders })
        } catch (err) {
          console.error('[/connectors/start] failed', err?.message || err)
          const status = err?.code === 'unknown' ? 404 : 502
          return new Response(JSON.stringify({ error: err?.message || String(err), code: err?.code }), { status, headers: corsHeaders })
        }
      }

      if (pathname === CONNECTOR_CLIENT_METADATA_PATH && request.method === 'GET') {
        return new Response(
          JSON.stringify({
            client_id: connectorClientMetadataUri(env),
            client_name: 'VEGR.AI',
            client_uri: 'https://vegr.ai',
            redirect_uris: [connectorRedirectUri(env)],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'none',
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'public, max-age=3600',
              ...corsHeaders,
            },
          },
        )
      }

      if (pathname === CONNECTOR_CALLBACK_PATH && request.method === 'GET') {
        let back
        try {
          const r = await finishConnect(env, url.searchParams)
          back = new URL(r.returnTo || 'https://vegr.ai/?view=connections')
          back.searchParams.set('connector', r.connectorId)
          back.searchParams.set('connected', '1')
        } catch (err) {
          console.error('[/connectors/callback] failed', err?.code, err?.message || err)
          back = new URL(safeConnectorReturnTo(err?.returnTo) || 'https://vegr.ai/?view=connections')
          if (err?.connectorId) back.searchParams.set('connector', err.connectorId)
          back.searchParams.set('connectError', String(err?.message || 'The connection failed.').slice(0, 300))
        }
        return Response.redirect(back.toString(), 302)
      }

      if (pathname === '/connectors/oauth-client' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const tok = (request.headers.get('X-API-Token') || '').trim() || body.authToken
        const auth = tok
          ? await resolveAuthorizedCallerWithCredentials({ authToken: tok }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        try {
          const r = await saveUserOAuthClient(env, auth.userId, String(body.connector || '').trim(), {
            clientId: body.clientId,
            clientSecret: body.clientSecret,
          }, { role: auth.role })
          return new Response(JSON.stringify(r), { headers: corsHeaders })
        } catch (err) {
          const status = err?.code === 'unknown' ? 404 : 400
          return new Response(JSON.stringify({ error: err?.message || String(err), code: err?.code }), { status, headers: corsHeaders })
        }
      }

      if (pathname === '/connectors/api-key' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const auth = body.authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        try {
          const r = await connectWithApiKey(env, auth.userId, String(body.connector || ''), String(body.apiKey || ''), {}, { role: auth.role })
          return new Response(JSON.stringify({ success: true, ...r }), { headers: corsHeaders })
        } catch (err) {
          console.error('[/connectors/api-key] failed', err?.message || err)
          const status = err?.code === 'unknown' ? 404 : err?.code === 'invalid_input' ? 400 : err?.code === 'unauthorized' ? 401 : 502
          return new Response(JSON.stringify({ error: err?.message || String(err), code: err?.code }), { status, headers: corsHeaders })
        }
      }

      if (pathname === '/connectors/disconnect' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const auth = body.authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        const r = await disconnectConnector(env, auth.userId, String(body.connector || ''))
        return new Response(JSON.stringify({ success: true, ...r }), { headers: corsHeaders })
      }

      // GET /github/oauth/start — top-level browser redirect to GitHub's authorize page.
      // This is a full-page navigation, not a fetch() call, so it can't carry an
      // Authorization header — and Agent-Builder's login does not create an OpenAuth
      // session for resolveAuthorizedCaller's cookie check to find. The frontend instead
      // passes the user's own stored token (localStorage) as a one-time query param here.
      if (pathname === '/github/oauth/start' && request.method === 'GET') {
        const queryToken = url.searchParams.get('authToken') || ''
        const auth = queryToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: queryToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response('Not signed in to Agent-Builder.', { status: 401 })
        }
        // state carries the userId so the callback (a separate request) knows who to attach the token to,
        // and returnTo (2026-12-03) the page to come back to: vegr.ai connects GitHub from Tilkoblinger.
        const returnTo = githubReturnTo(url.searchParams.get('returnTo'))
        const state = btoa(JSON.stringify({ userId: auth.userId, ts: Date.now(), ...(returnTo ? { returnTo } : {}) }))
        return Response.redirect(buildGithubAuthorizeUrl(env, state), 302)
      }

      // GET /github/oauth/callback — GitHub redirects here with ?code=&state=
      if (pathname === '/github/oauth/callback' && request.method === 'GET') {
        const code = url.searchParams.get('code')
        const state = url.searchParams.get('state')
        let userId = null
        let returnTo = null
        try {
          const st = JSON.parse(atob(state || ''))
          userId = st.userId
          returnTo = githubReturnTo(st.returnTo)
        } catch { userId = null }
        if (!code || !userId) {
          return new Response('Missing code or invalid state from GitHub.', { status: 400 })
        }
        try {
          const tokenData = await exchangeGithubCode(env, code)
          const { accountLogin } = await saveGithubConnection(env, userId, tokenData)
          const back = new URL(returnTo || `${env.FRONTEND_BASE_URL || 'https://agent-builder.vegvisr.org'}/`)
          back.searchParams.set('github', 'connected')
          if (accountLogin) back.searchParams.set('as', accountLogin)
          const redirectTarget = back.toString()
          return Response.redirect(redirectTarget, 302)
        } catch (err) {
          console.error('[/github/oauth/callback] failed', err)
          return new Response(`GitHub connection failed: ${err.message}`, { status: 500 })
        }
      }

      // POST /github/disconnect
      if (pathname === '/github/disconnect' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const auth = body.authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        await disconnectGithub(env, auth.userId)
        return new Response(JSON.stringify({ success: true }), { headers: corsHeaders })
      }

      // POST /github/webhook — GitHub calls this on authorization/installation
      // events so a revoked or uninstalled connection is invalidated proactively
      // instead of surfacing as an opaque GitHub API error on the next tool call.
      // Verified via HMAC signature (X-Hub-Signature-256), not caller identity —
      // GitHub itself is the caller here, there is no Agent-Builder user session.
      if (pathname === '/github/webhook' && request.method === 'POST') {
        const rawBody = await request.text()
        const signature = request.headers.get('x-hub-signature-256')
        const valid = await verifyGithubWebhookSignature(env, rawBody, signature).catch(() => false)
        if (!valid) {
          return new Response(JSON.stringify({ error: 'Invalid signature' }), { status: 401, headers: corsHeaders })
        }
        const eventType = request.headers.get('x-github-event')
        let payload
        try { payload = JSON.parse(rawBody) } catch { payload = {} }

        try {
          if (eventType === 'github_app_authorization' && payload.action === 'revoked') {
            // User revoked the App's access to their account — their stored
            // token is now dead; remove it so the next tool call gets a clear
            // "reconnect GitHub" message instead of a raw GitHub 401.
            if (payload.sender?.login) await disconnectGithubByAccountLogin(env, payload.sender.login)
          } else if (eventType === 'installation' && payload.action === 'deleted') {
            // App fully uninstalled from the account — installation_id is now
            // invalid. (Suspend/unsuspend intentionally does nothing here:
            // GitHub documents that suspension does not revoke the user's own
            // authorization, only server-to-server installation-token access.)
            if (payload.installation?.id) await disconnectGithubByInstallationId(env, payload.installation.id)
          }
        } catch (err) {
          console.error('[/github/webhook] handling failed', err)
        }
        return new Response(JSON.stringify({ success: true }), { headers: corsHeaders })
      }

      // ---------------------------------------------------------------------
      // Instagram connector (Business Login + webhooks)
      // Mirrors the /github/* routes above. See instagram.js for the contracts.
      // ---------------------------------------------------------------------

      // GET /instagram/status — is the current user connected?
      if (pathname === '/instagram/status' && request.method === 'GET') {
        const queryToken = url.searchParams.get('authToken') || ''
        const auth = queryToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: queryToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        const conn = await getInstagramConnection(env, auth.userId).catch(() => null)
        // Meta requires a per-account POST /me/subscribed_apps on top of the
        // app-level field subscription; report what the account is actually
        // subscribed to rather than trusting the dashboard toggle.
        let subscriptions = null
        if (conn?.access_token && !conn.expired) {
          subscriptions = await getAccountSubscriptions(env, conn.access_token).catch(() => null)
        }
        return new Response(JSON.stringify({
          connected: !!conn && !conn.expired,
          expired: !!conn?.expired,
          username: conn?.username || null,
          igUserId: conn?.ig_user_id || null,
          permissions: conn?.permissions || null,
          tokenExpiresAt: conn?.token_expires_at || null,
          subscriptions: subscriptions?.data ?? null,
        }), { headers: corsHeaders })
      }

      // POST /instagram/subscribe — (re)run the per-account webhook subscription.
      // Needed when a connection predates the subscribed_apps call, or after
      // Advanced Access is granted and the field set should be re-applied.
      if (pathname === '/instagram/subscribe' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const auth = body.authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        const conn = await getInstagramConnection(env, auth.userId).catch(() => null)
        if (!conn || conn.expired) {
          return new Response(JSON.stringify({ error: 'No usable Instagram connection — connect or reconnect first.' }), { status: 400, headers: corsHeaders })
        }
        try {
          const result = await subscribeAccountToWebhooks(env, conn.access_token)
          const after = await getAccountSubscriptions(env, conn.access_token).catch(() => null)
          return new Response(JSON.stringify({ success: true, result, subscriptions: after?.data ?? null }), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message }), { status: 502, headers: corsHeaders })
        }
      }

      // GET /instagram/oauth/start — top-level browser redirect to Instagram's
      // authorize page. Same one-time ?authToken= trick as /github/oauth/start:
      // a full-page navigation cannot carry an Authorization header.
      if (pathname === '/instagram/oauth/start' && request.method === 'GET') {
        const queryToken = url.searchParams.get('authToken') || ''
        const auth = queryToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: queryToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response('Not signed in to Agent-Builder.', { status: 401 })
        }
        const state = btoa(JSON.stringify({ userId: auth.userId, ts: Date.now() }))
        return Response.redirect(buildInstagramAuthorizeUrl(env, state), 302)
      }

      // GET /instagram/oauth/callback — Instagram redirects here with ?code=&state=
      // (or ?error=&error_reason= if the user denied).
      if (pathname === '/instagram/oauth/callback' && request.method === 'GET') {
        const denied = url.searchParams.get('error')
        if (denied) {
          const reason = url.searchParams.get('error_description') || denied
          return new Response(`Instagram connection cancelled: ${reason}`, { status: 400 })
        }
        const code = url.searchParams.get('code')
        const state = url.searchParams.get('state')
        let userId = null
        try { userId = JSON.parse(atob(state || '')).userId } catch { userId = null }
        if (!code || !userId) {
          return new Response('Missing code or invalid state from Instagram.', { status: 400 })
        }
        try {
          const { username } = await connectInstagram(env, userId, code)
          const base = env.FRONTEND_BASE_URL || 'https://builder.vegvisr.org'
          const redirectTarget = `${base}/?instagram=connected${username ? `&as=${encodeURIComponent(username)}` : ''}`
          return Response.redirect(redirectTarget, 302)
        } catch (err) {
          console.error('[/instagram/oauth/callback] failed', err)
          return new Response(`Instagram connection failed: ${err.message}`, { status: 500 })
        }
      }

      // POST /instagram/send — reply as the connected professional account.
      // Body: { recipientId } or { commentId }, plus { text }.
      // Meta only permits this within 24h of the recipient's last message (or
      // within 7 days and once only, for a private reply to a comment), so the
      // failure here is usually policy, not plumbing — the error is passed
      // through verbatim rather than flattened into a generic message.
      if (pathname === '/instagram/send' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const auth = body.authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        const conn = await getInstagramConnection(env, auth.userId).catch(() => null)
        if (!conn || conn.expired) {
          return new Response(JSON.stringify({ error: 'No usable Instagram connection — connect or reconnect first.' }), { status: 400, headers: corsHeaders })
        }
        const recipient = body.commentId
          ? { comment_id: String(body.commentId) }
          : (body.recipientId ? { id: String(body.recipientId) } : null)
        if (!recipient) {
          return new Response(JSON.stringify({ error: 'Provide recipientId (an IGSID) or commentId.' }), { status: 400, headers: corsHeaders })
        }
        try {
          const result = await sendInstagramMessage(env, conn.access_token, conn.ig_user_id, recipient, body.text)
          return new Response(JSON.stringify({ success: true, from: conn.username, ...result }), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message }), { status: 502, headers: corsHeaders })
        }
      }

      // GET /network — organizational network analysis over the chat data.
      //
      // SYSTEM OWNER ONLY. The tab being hidden in the UI is not access control;
      // this is. The response maps relationships between identifiable people,
      // inferred from behaviour rather than declared by them, so it is gated on
      // role and not merely on being signed in.
      if (pathname === '/network' && request.method === 'GET') {
        const queryToken = url.searchParams.get('authToken') || ''
        const auth = queryToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: queryToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        if (auth.role !== 'Superadmin') {
          return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: corsHeaders })
        }
        try {
          const [affiliations, interactions] = await Promise.all([
            affiliationEdges(env),
            interactionEdges(env),
          ])
          const network = buildNetwork(affiliations, interactions)

          // Names and saved positions are attached here rather than in the
          // client, so opening the tab is one request regardless of node count.
          const actorIds = network.nodes.filter((n) => n.kind !== 'topic').map((n) => n.id)
          const [names, layout] = await Promise.all([
            resolveNames(env, actorIds).catch(() => new Map()),
            loadLayout(env, auth.userId).catch(() => ({})),
          ])
          for (const n of network.nodes) {
            const meta = names.get(n.id)
            if (meta) {
              n.label = meta.label
              n.avatar = meta.avatar
              n.role = meta.role
            }
          }
          return new Response(JSON.stringify({ ...network, layout }), { headers: corsHeaders })
        } catch (err) {
          console.error('[/network] failed', err.message)
          return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders })
        }
      }

      // POST /network/layout — persist where the owner dragged the nodes.
      // Scoped to the caller: a layout is one person's reading of the network,
      // not a shared artefact.
      if (pathname === '/network/layout' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const auth = body.authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        if (auth.role !== 'Superadmin') {
          return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: corsHeaders })
        }
        const positions = body.positions && typeof body.positions === 'object' ? body.positions : null
        if (!positions) {
          return new Response(JSON.stringify({ error: 'positions required' }), { status: 400, headers: corsHeaders })
        }
        try {
          const saved = await saveLayout(env, auth.userId, positions)
          return new Response(JSON.stringify({ success: true, saved }), { headers: corsHeaders })
        } catch (err) {
          console.error('[/network/layout] failed', err.message)
          return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders })
        }
      }

      // POST /instagram/relay — internal. group-chat-worker calls this after a
      // message is stored in a group marked external_kind='instagram', so ANY
      // client that posts to the thread reaches Instagram: the chat UI, the
      // agent, and bots via /bot-message alike. Wiring this into the frontend
      // instead would leave bot replies stranded in the chat DB.
      //
      // Authenticated by the shared internal secret, not a user session — the
      // caller is a worker, and the message has already been authorised by
      // group-chat-worker's own validateUser/ensureMember checks.
      if (pathname === '/instagram/relay' && request.method === 'POST') {
        const provided = request.headers.get('x-internal-secret') || ''
        const expected = env.INTERNAL_SHARED_SECRET || ''
        if (!expected || provided !== expected) {
          return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const groupId = (body.groupId || '').trim()
        const text = (body.text || '').trim()
        // media: { url, messageType } for image/video/voice/pdf messages.
        const media = body.mediaUrl ? { url: String(body.mediaUrl), messageType: String(body.messageType || '') } : null
        // The chat row id is the idempotency key for the outgoing send.
        const messageId = body.messageId ? String(body.messageId) : null
        if (!groupId || (!text && !media)) {
          return new Response(JSON.stringify({ error: 'groupId and text or mediaUrl required' }), { status: 400, headers: corsHeaders })
        }
        try {
          const result = await relayGroupMessageToInstagram(env, groupId, text, media, messageId)
          return new Response(JSON.stringify(result), { headers: corsHeaders })
        } catch (err) {
          console.error('[/instagram/relay] failed', err.message)
          return new Response(JSON.stringify({ relayed: false, error: err.message }), { status: 502, headers: corsHeaders })
        }
      }

      // GET /instagram/thread?groupId= — reply target and window state, so a
      // composer can tell an open conversation from a closed one.
      if (pathname === '/instagram/thread' && request.method === 'GET') {
        const queryToken = url.searchParams.get('authToken') || ''
        const auth = queryToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: queryToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        let thread = await getThreadByGroupId(env, url.searchParams.get('groupId') || '')
        if (!thread) {
          return new Response(JSON.stringify({ isInstagramThread: false }), { headers: corsHeaders })
        }
        // Fill in a missing name/avatar on read, so threads created before the
        // avatar existed pick one up without a migration.
        thread = await backfillThreadParticipant(env, thread).catch(() => thread)
        return new Response(JSON.stringify({
          isInstagramThread: true,
          participantUsername: thread.participant_username,
          participantAvatarUrl: thread.participant_avatar_url || null,
          participantIgsid: thread.participant_igsid,
          lastInboundAt: thread.last_inbound_at,
          window: replyWindowState(thread.last_inbound_at),
        }), { headers: corsHeaders })
      }

      // POST /instagram/disconnect
      if (pathname === '/instagram/disconnect' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const auth = body.authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        if (!auth?.userId) {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: corsHeaders })
        }
        await disconnectInstagram(env, auth.userId)
        return new Response(JSON.stringify({ success: true }), { headers: corsHeaders })
      }

      // GET /instagram/webhook — Meta's subscription handshake. Echo hub.challenge
      // as PLAIN TEXT once hub.verify_token matches the value configured on the app.
      if (pathname === '/instagram/webhook' && request.method === 'GET') {
        const mode = url.searchParams.get('hub.mode')
        const token = url.searchParams.get('hub.verify_token')
        const challenge = url.searchParams.get('hub.challenge')
        if (mode === 'subscribe' && token && token === env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN) {
          return new Response(challenge || '', { status: 200, headers: { 'Content-Type': 'text/plain' } })
        }
        console.warn('[/instagram/webhook] handshake rejected', { mode, tokenMatched: false })
        return new Response('Forbidden', { status: 403 })
      }

      // POST /instagram/webhook — inbound comments / DMs from Meta. Authenticated by
      // HMAC signature over the RAW body, not by caller identity: Meta is the caller,
      // there is no Agent-Builder session here.
      //
      // Slice B scope: verify + log only. Meta retries on non-2xx and disables a
      // consistently failing subscription, so this always returns 200 once the
      // signature checks out, even if downstream handling would fail.
      if (pathname === '/instagram/webhook' && request.method === 'POST') {
        const rawBody = await request.text()
        const signature = request.headers.get('x-hub-signature-256')
        const valid = await verifyInstagramWebhookSignature(env, rawBody, signature).catch(() => false)
        if (!valid) {
          console.warn('[/instagram/webhook] invalid signature', { hasHeader: !!signature, bytes: rawBody.length })
          return new Response(JSON.stringify({ error: 'Invalid signature' }), { status: 401, headers: corsHeaders })
        }
        let payload
        try { payload = JSON.parse(rawBody) } catch { payload = {} }
        // object is 'instagram'; entry[].id is the IG account id; each entry carries
        // either `changes` (comments/mentions) or `messaging` (DMs).
        //
        // Every entry is resolved to a stored connection first. A subscription at
        // Meta can outlive our token — reconnecting as a different account replaces
        // the row while the old account stays subscribed — so an unrecognised
        // ig_user_id means we hold no token, cannot act on the event, and must not
        // process it. Still returns 200: Meta disables subscriptions that keep
        // failing, and the fix belongs on our side, not in a retry loop.
        for (const entry of payload.entry || []) {
          const owner = await getInstagramConnectionByIgUserId(env, entry.id).catch(() => null)
          if (!owner || owner.expired) {
            console.warn('[/instagram/webhook] orphaned delivery — no usable connection', JSON.stringify({
              igUserId: entry.id,
              reason: owner ? 'token expired' : 'no stored connection',
              changes: (entry.changes || []).length,
              messaging: (entry.messaging || []).length,
            }))
            continue
          }
          for (const change of entry.changes || []) {
            console.log('[/instagram/webhook] change', JSON.stringify({ igUserId: entry.id, owner: owner.username, field: change.field, value: change.value }))
          }
          for (const msg of entry.messaging || []) {
            console.log('[/instagram/webhook] messaging', JSON.stringify({ igUserId: entry.id, owner: owner.username, senderId: msg.sender?.id, text: msg.message?.text, mid: msg.message?.mid }))
            // Persist genuine inbound messages into their conversation group.
            // ingestInboundMessage drops echoes of our own sends and non-message
            // events (read receipts, reactions) — both observed in real traffic.
            try {
              const stored = await ingestInboundMessage(env, owner, msg.sender?.id, msg)
              if (stored) {
                console.log('[/instagram/webhook] ingested', JSON.stringify({ groupId: stored.groupId, participant: stored.participantIgsid }))
              }
            } catch (err) {
              // Never fail the delivery over a storage error — Meta disables
              // subscriptions that keep erroring, and a retry would not help.
              console.error('[/instagram/webhook] ingest failed', err.message)
            }
          }
        }
        return new Response(JSON.stringify({ success: true }), { headers: corsHeaders })
      }

      // GET /challenge-session — participant session for challenge.<domain>
      // Verifies the caller is a member of the challenge group (via CHAT_DB).
      // On first entry: creates a personal KG graph (UUID v4) + challenge_participants row.
      // Returns: { challenge, participant, main_graph_id, personal_graph_id, progress }
      // Auth: X-API-Token header (participant's emailVerificationToken).
      // Query param: ?domain=<founder-domain> (e.g. challenge.lydmorah.net → domain=lydmorah.net)
      if (pathname === '/challenge-session' && request.method === 'GET') {
        const xToken = request.headers.get('X-API-Token') || ''
        const domain = url.searchParams.get('domain') || ''
        const auth = await resolveAuthorizedCallerWithCredentials({ authToken: xToken }, env)
        if (!auth?.email) {
          return new Response(JSON.stringify({ error: 'Unauthorized — a valid X-API-Token is required' }), { status: 401, headers: corsHeaders })
        }
        if (!domain) {
          return new Response(JSON.stringify({ error: 'Missing ?domain= query parameter' }), { status: 400, headers: corsHeaders })
        }
        // Look up the challenge by domain
        const challenge = await env.DB.prepare('SELECT * FROM challenges WHERE domain = ? AND status = ? ORDER BY created_at DESC LIMIT 1').bind(domain, 'active').first()
        if (!challenge) {
          return new Response(JSON.stringify({ error: `No active challenge found for domain: ${domain}` }), { status: 404, headers: corsHeaders })
        }
        // Resolve participant user_id from config
        const configRow = await env.DB.prepare('SELECT user_id FROM config WHERE email = ?').bind(auth.email).first()
        const userId = configRow?.user_id || auth.email
        // Check group membership in CHAT_DB
        const member = await env.CHAT_DB.prepare('SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ?').bind(challenge.group_id, userId).first()
        if (!member) {
          return new Response(JSON.stringify({ error: 'Not a member of this challenge group', challenge_id: challenge.id }), { status: 403, headers: corsHeaders })
        }
        // Find-or-create challenge_participants row (lazy enrollment)
        let participant = await env.DB.prepare('SELECT * FROM challenge_participants WHERE challenge_id = ? AND participant_user_id = ?').bind(challenge.id, userId).first()
        if (!participant) {
          const personalGraphId = crypto.randomUUID()
          // Create a minimal personal KG graph via KG_WORKER
          const personalGraph = {
            metadata: {
              title: `${auth.email} — ${challenge.title || 'Challenge'} Personal Graph`,
              description: `Personal challenge graph for participant ${auth.email}`,
              createdBy: auth.email,
              metaArea: '#Challenge #Personal',
              category: 'Challenge',
              version: 0
            },
            nodes: [],
            edges: []
          }
          await env.KG_WORKER.fetch('https://knowledge-graph-worker/saveGraphWithHistory', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: personalGraphId, graphData: personalGraph, override: false })
          })
          await env.DB.prepare(
            'INSERT INTO challenge_participants (challenge_id, participant_user_id, personal_graph_id, progress, status) VALUES (?, ?, ?, ?, ?)'
          ).bind(challenge.id, userId, personalGraphId, '{}', 'active').run()
          participant = { challenge_id: challenge.id, participant_user_id: userId, personal_graph_id: personalGraphId, progress: '{}', status: 'active' }
        }
        let progress = {}
        try { progress = JSON.parse(participant.progress || '{}') } catch { progress = {} }
        return new Response(JSON.stringify({
          challenge: { id: challenge.id, title: challenge.title, slug: challenge.slug, weeks: challenge.weeks, main_graph_id: challenge.main_graph_id, hero_image_url: challenge.hero_image_url || null },
          participant: { user_id: userId, email: auth.email, status: participant.status },
          main_graph_id: challenge.main_graph_id,
          personal_graph_id: participant.personal_graph_id,
          progress
        }), { headers: corsHeaders })
      }

      // POST /api/data-node/submit — Public form submission endpoint
      // Landing pages POST here to append records to data-nodes (no auth required)
      if (pathname === '/api/data-node/submit' && request.method === 'POST') {
        const body = await request.json()
        const { graphId, nodeId, record } = body

        if (!graphId || !nodeId || !record || typeof record !== 'object') {
          return new Response(JSON.stringify({ error: 'graphId, nodeId, and record are required' }), { status: 400, headers: corsHeaders })
        }

        // Add metadata to record
        record._id = crypto.randomUUID()
        record._ts = new Date().toISOString()

        // Fetch graph via service binding (no auth needed)
        const getRes = await env.KG_WORKER.fetch(
          `https://knowledge-graph-worker/getknowgraph?id=${encodeURIComponent(graphId)}&nodeId=${encodeURIComponent(nodeId)}`
        )
        if (!getRes.ok) {
          return new Response(JSON.stringify({ error: 'Graph or node not found' }), { status: 404, headers: corsHeaders })
        }
        const graphData = await getRes.json()
        const node = (graphData.nodes || []).find(n => n.id === nodeId)
        if (!node || node.type !== 'data-node') {
          return new Response(JSON.stringify({ error: 'data-node not found' }), { status: 404, headers: corsHeaders })
        }
        const expectedVersion = Number(graphData?.metadata?.version || 0)

        // Parse existing records, append new one
        let records = []
        try { records = JSON.parse(node.info || '[]') } catch { records = [] }
        if (!Array.isArray(records)) records = []
        records.push(record)

        // Patch node via service binding (KG worker encrypts automatically)
        const patchRes = await env.KG_WORKER.fetch('https://knowledge-graph-worker/patchNode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ graphId, nodeId, fields: { info: JSON.stringify(records) }, expectedVersion })
        })
        if (!patchRes.ok) {
          const err = await patchRes.json().catch(() => ({}))
          return new Response(JSON.stringify({ error: err.error || 'Failed to save' }), { status: 500, headers: corsHeaders })
        }

        return new Response(JSON.stringify({ success: true, recordId: record._id, recordCount: records.length }), { headers: corsHeaders })
      }

      // POST /test-youtube — Hypothesis B v7 test:
      // Harvests REAL youtube-video nodes from existing graphs (no fabrication).
      // Gemma picks the best fit for the topic, then we build ONE graph with
      // BOTH grammars demonstrated:
      //   Node A: standalone youtube-video node (path = original URL)
      //   Node B: fulltext node embedding the same video via [YOUTUBE src=...] grammar
      // Body: { topic: string, sampleSize?: number (default 12) }
      if (pathname === '/test-youtube' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const topic = (body.topic || '').toString().trim()
        const sampleSize = Math.min(Math.max(parseInt(body.sampleSize, 10) || 12, 3), 25)
        if (!topic) {
          return new Response(JSON.stringify({ error: 'topic is required' }), { status: 400, headers: corsHeaders })
        }

        // 1. Search graphs for youtube-video nodes.
        const searchRes = await env.KG_WORKER.fetch(
          'https://knowledge-graph-worker/searchGraphs?q=youtube&nodeType=youtube-video&limit=20',
        )
        if (!searchRes.ok) {
          return new Response(JSON.stringify({ error: 'searchGraphs failed', status: searchRes.status }), { status: 502, headers: corsHeaders })
        }
        const searchData = await searchRes.json()
        const graphIds = (searchData.results || []).map((r) => r.id).filter(Boolean)
        if (!graphIds.length) {
          return new Response(JSON.stringify({ error: 'No graphs with youtube-video nodes found' }), { status: 404, headers: corsHeaders })
        }

        // 2. Harvest real youtube-video nodes from those graphs (parallel fetch).
        const fetched = await Promise.all(graphIds.slice(0, 8).map(async (gid) => {
          try {
            const r = await env.KG_WORKER.fetch(`https://knowledge-graph-worker/getknowgraph?id=${encodeURIComponent(gid)}`)
            if (!r.ok) return []
            const g = await r.json()
            return (g.nodes || [])
              .filter((n) => n.type === 'youtube-video' && n.path)
              .map((n) => ({ graphId: gid, label: (n.label || '').toString().trim(), path: n.path }))
          } catch { return [] }
        }))
        const allVideos = fetched.flat()

        // Filter to videos with a clean label and a real videoId.
        const candidates = allVideos
          .map((v) => ({ ...v, videoId: extractYoutubeVideoId(v.path) }))
          .filter((v) => v.videoId && v.label && v.label.length >= 3 && !/^YouTube Video Node$/i.test(v.label))
          // De-dupe by videoId.
          .reduce((acc, v) => {
            if (!acc.find((x) => x.videoId === v.videoId)) acc.push(v)
            return acc
          }, [])

        if (candidates.length < 2) {
          return new Response(JSON.stringify({
            error: 'Not enough real videos with extractable IDs',
            harvested: allVideos.length,
            usable: candidates.length,
          }), { status: 502, headers: corsHeaders })
        }

        // Take a sample for Gemma to choose from.
        const sample = candidates.slice(0, sampleSize)

        // 3. Ask Gemma to pick the best-fitting video by INDEX.
        const numbered = sample.map((v, i) => `${i + 1}. ${v.label}`).join('\n')
        const pickPrompt =
          `Choose the ONE video that best fits the topic. Reply with ONLY the number (1-${sample.length}), nothing else.\n\n` +
          `Topic: ${topic}\n\nVideos:\n${numbered}`
        const [pickSlot, descSlot, headSlot] = await Promise.all([
          askGemmaSlot(env,
            `You select the most relevant item from a numbered list. Reply with EXACTLY one integer between 1 and ${sample.length}, nothing else.`,
            pickPrompt,
          ),
          askGemmaSlot(env,
            'You write concise prose. Reply with exactly ONE plain paragraph (3-4 sentences), plain text, no headings, no quotes, no tags.',
            `Write one paragraph introducing why this topic might interest a viewer: ${topic}`,
          ),
          askGemmaSlot(env,
            'You write very short section headings (max 6 words). Reply with heading text only — no #, no quotes, no extra text.',
            `Section heading for an article about: ${topic}`,
          ),
        ])

        // Parse pick. Reasoning model may include extra words; grab the first integer.
        const pickMatch = pickSlot.value.match(/\b(\d{1,2})\b/)
        const pickedIndex = pickMatch ? Math.max(1, Math.min(sample.length, parseInt(pickMatch[1], 10))) - 1 : 0
        const chosen = sample[pickedIndex]

        const slotReport = {
          pick:    { v: pickSlot.value, f: pickSlot.finishReason, parsed: pickedIndex + 1 },
          desc:    { v: descSlot.value, f: descSlot.finishReason },
          heading: { v: headSlot.value, f: headSlot.finishReason },
        }
        const missing = []
        if (!descSlot.value) missing.push('desc')
        if (!headSlot.value) missing.push('heading')
        if (missing.length) {
          return new Response(JSON.stringify({ error: 'Some slots came back empty', missing, slotReport }), { status: 502, headers: corsHeaders })
        }

        const heading = sanitizeTitle(headSlot.value, 80)

        // 4. Build BOTH nodes from the SAME real video.
        const ts = Date.now()
        const mkId = (kind) => `node-${kind}-${ts}-${Math.random().toString(36).slice(2, 8)}`

        // Node A: standalone youtube-video node (uses node template grammar).
        const standaloneNode = {
          id: mkId('yt-standalone'),
          label: chosen.label,
          type: 'youtube-video',
          color: '#FF0000',
          info: `[SECTION | background-color:'#FFF'; color:'#333']${descSlot.value}[END SECTION]`,
          path: chosen.path,
          bibl: [chosen.path],
          imageWidth: '100%',
          imageHeight: '100%',
          visible: true,
          position: { x: 0, y: 0 },
        }

        // Node B: fulltext with embedded YOUTUBE element grammar.
        const embedInfo = [
          `# ${heading}`,
          '',
          descSlot.value,
          '',
          buildYoutubeEmbed(chosen.videoId, chosen.label),
        ].join('\n')
        const fulltextNode = {
          id: mkId('yt-embed'),
          label: `Fulltext + YOUTUBE embed`,
          type: 'fulltext',
          color: '#fecaca',
          info: embedInfo,
          imageWidth: '100%',
          imageHeight: '100%',
          visible: true,
          position: { x: 0, y: 250 },
        }

        const graphId = `graph_test_yt_${ts}`
        const graphData = {
          nodes: [standaloneNode, fulltextNode],
          edges: [],
          metadata: {
            title: `YouTube test: ${topic}`,
            description: 'Hypothesis B v7 — youtube-video standalone + fulltext [YOUTUBE] embed grammars on the same real video.',
            category: '#test #hybrid-llm #youtube',
            metaArea: 'TEST',
            version: 1,
            createdBy: 'test-youtube endpoint',
          },
        }

        const saveResp = await env.KG_WORKER.fetch('https://knowledge-graph-worker/saveGraphWithHistory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-role': 'Superadmin' },
          body: JSON.stringify({ id: graphId, graphData, override: true }),
        })
        const saveText = await saveResp.text()
        if (!saveResp.ok) {
          return new Response(JSON.stringify({
            error: 'saveGraphWithHistory failed',
            status: saveResp.status,
            saveResponse: saveText,
            slotReport,
          }), { status: 502, headers: corsHeaders })
        }

        return new Response(JSON.stringify({
          success: true,
          graphId,
          chosen: { label: chosen.label, videoId: chosen.videoId, path: chosen.path, sourceGraphId: chosen.graphId },
          candidatePool: sample.map((v, i) => ({ idx: i + 1, label: v.label, videoId: v.videoId })),
          nodes: [
            { id: standaloneNode.id, label: standaloneNode.label, type: standaloneNode.type, path: standaloneNode.path, info: standaloneNode.info },
            { id: fulltextNode.id,   label: fulltextNode.label,   type: fulltextNode.type,   info: fulltextNode.info },
          ],
          slotReport,
          viewUrl: `https://www.vegvisr.org/gnew-viewer?graphId=${graphId}`,
        }), { headers: corsHeaders })
      }

      // POST /test-image-elements — Hypothesis B v6 test:
      // ONE topic → 3 fulltext nodes, each embedding a different image position:
      //   Node 1: ![Header|...](url) + intro paragraph
      //   Node 2: ![Leftside-Medium|...](url) + body paragraph (text wraps right of image)
      //   Node 3: ![Rightside-Medium|...](url) + body paragraph (text wraps left of image)
      // Images picked at random from the user's album.
      // Body: { topic: string, userId: string, albumName?: string }
      if (pathname === '/test-image-elements' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const topic = (body.topic || '').toString().trim()
        const userId = (body.userId || '').toString().trim()
        const albumName = (body.albumName || 'agent-generated').toString().trim()
        if (!topic) {
          return new Response(JSON.stringify({ error: 'topic is required' }), { status: 400, headers: corsHeaders })
        }
        if (!userId) {
          return new Response(JSON.stringify({ error: 'userId is required for album access' }), { status: 400, headers: corsHeaders })
        }

        // Album fetch runs in parallel with the 6 Gemma slot fills.
        const albumPromise = (async () => {
          const userRecord = await env.DB.prepare(
            'SELECT emailVerificationToken FROM config WHERE user_id = ?'
          ).bind(userId).first()
          if (!userRecord?.emailVerificationToken) {
            throw new Error('No API token found for user')
          }
          const res = await env.ALBUMS_WORKER.fetch(
            `https://vegvisr-albums-worker/photo-album?name=${encodeURIComponent(albumName)}`,
            { headers: { 'X-API-Token': userRecord.emailVerificationToken } }
          )
          const data = await res.json()
          if (!res.ok) throw new Error(data.error || `Albums API error (${res.status})`)
          return data.images || []
        })()

        // 6 Gemma slot fills in parallel: heading + paragraph for each of 3 nodes.
        const [
          headerHeadSlot, headerParaSlot,
          leftHeadSlot,   leftParaSlot,
          rightHeadSlot,  rightParaSlot,
          albumImages,
        ] = await Promise.all([
          askGemmaSlot(env, 'You write very short section headings (max 6 words). Reply with heading text only — no #, no quotes, no extra text.',
            `Section heading for the hero/intro section of an article about: ${topic}`),
          askGemmaSlot(env, 'You write concise prose. Reply with exactly ONE plain paragraph, plain text, no headings, no quotes, no tags.',
            `Write one short opening paragraph introducing: ${topic}`),

          askGemmaSlot(env, 'You write very short section headings (max 6 words). Reply with heading text only — no #, no quotes, no extra text.',
            `Section heading for a section presenting one key aspect of: ${topic}`),
          askGemmaSlot(env, 'You write concise prose. Reply with exactly ONE plain paragraph (about 4-5 sentences) suitable for body text that flows beside a left-aligned image. Plain text, no headings, no quotes, no tags.',
            `Write one body paragraph (4-5 sentences) covering one key aspect of: ${topic}`),

          askGemmaSlot(env, 'You write very short section headings (max 6 words). Reply with heading text only — no #, no quotes, no extra text.',
            `Section heading for a section presenting another key aspect of: ${topic}`),
          askGemmaSlot(env, 'You write concise prose. Reply with exactly ONE plain paragraph (about 4-5 sentences) suitable for body text that flows beside a right-aligned image. Plain text, no headings, no quotes, no tags.',
            `Write one body paragraph (4-5 sentences) covering a contrasting key aspect of: ${topic}`),

          albumPromise.catch((e) => ({ __error: e.message })),
        ])

        // Validate album.
        if (albumImages?.__error) {
          return new Response(JSON.stringify({ error: 'Album fetch failed', detail: albumImages.__error }), { status: 502, headers: corsHeaders })
        }
        if (!albumImages || albumImages.length < 3) {
          return new Response(JSON.stringify({ error: 'Album needs at least 3 images', count: albumImages?.length || 0 }), { status: 502, headers: corsHeaders })
        }

        // Slot validation.
        const slotReport = {
          headerHeading: { v: headerHeadSlot.value, f: headerHeadSlot.finishReason },
          headerPara:    { v: headerParaSlot.value, f: headerParaSlot.finishReason },
          leftHeading:   { v: leftHeadSlot.value,   f: leftHeadSlot.finishReason },
          leftPara:      { v: leftParaSlot.value,   f: leftParaSlot.finishReason },
          rightHeading:  { v: rightHeadSlot.value,  f: rightHeadSlot.finishReason },
          rightPara:     { v: rightParaSlot.value,  f: rightParaSlot.finishReason },
        }
        const missing = []
        for (const [k, s] of Object.entries(slotReport)) if (!s.v) missing.push(k)
        if (missing.length) {
          return new Response(JSON.stringify({
            error: 'Some slots came back empty',
            missing,
            slotReport,
          }), { status: 502, headers: corsHeaders })
        }

        // Pick 3 distinct random images.
        const shuffled = [...albumImages].sort(() => Math.random() - 0.5)
        const [keyHeader, keyLeft, keyRight] = shuffled.slice(0, 3)

        const headerHead = sanitizeTitle(headerHeadSlot.value, 80)
        const leftHead   = sanitizeTitle(leftHeadSlot.value, 80)
        const rightHead  = sanitizeTitle(rightHeadSlot.value, 80)

        // Assemble bodies using the shared image-element builders.
        // Node 1 — Header image at top, then heading + paragraph.
        const node1Info = [
          buildHeaderImage(imgixUrl(keyHeader, 1600, 600)),
          '',
          `# ${headerHead}`,
          '',
          headerParaSlot.value,
        ].join('\n')

        // Node 2 — heading, then Leftside-Medium image inline with paragraph.
        const node2Info = [
          `# ${leftHead}`,
          '',
          buildLeftsideImage(imgixUrl(keyLeft, 600, 600), leftParaSlot.value),
        ].join('\n')

        // Node 3 — heading, then Rightside-Medium image inline with paragraph.
        const node3Info = [
          `# ${rightHead}`,
          '',
          buildRightsideImage(imgixUrl(keyRight, 600, 600), rightParaSlot.value),
        ].join('\n')

        const ts = Date.now()
        const mkId = (kind) => `node-${kind}-${ts}-${Math.random().toString(36).slice(2, 8)}`
        const nodes = [
          { id: mkId('header'),    label: `Header — ${headerHead}`,  type: 'fulltext', color: '#dbeafe', info: node1Info, imageWidth: '100%', imageHeight: '100%', visible: true, position: { x: 0, y: 0 } },
          { id: mkId('leftside'),  label: `Leftside — ${leftHead}`,  type: 'fulltext', color: '#dcfce7', info: node2Info, imageWidth: '100%', imageHeight: '100%', visible: true, position: { x: 0, y: 200 } },
          { id: mkId('rightside'), label: `Rightside — ${rightHead}`,type: 'fulltext', color: '#fce7f3', info: node3Info, imageWidth: '100%', imageHeight: '100%', visible: true, position: { x: 0, y: 400 } },
        ]

        const graphId = `graph_test_imgelt_${ts}`
        const graphData = {
          nodes,
          edges: [],
          metadata: {
            title: `Image-element test: ${topic}`,
            description: 'Hypothesis B v6 — Header / Leftside / Rightside image positions inside fulltext nodes.',
            category: '#test #hybrid-llm #image-elements',
            metaArea: 'TEST',
            version: 1,
            createdBy: 'test-image-elements endpoint',
          },
        }

        const saveResp = await env.KG_WORKER.fetch('https://knowledge-graph-worker/saveGraphWithHistory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-role': 'Superadmin' },
          body: JSON.stringify({ id: graphId, graphData, override: true }),
        })
        const saveText = await saveResp.text()
        if (!saveResp.ok) {
          return new Response(JSON.stringify({
            error: 'saveGraphWithHistory failed',
            status: saveResp.status,
            saveResponse: saveText,
            slotReport,
            nodesPreview: nodes.map((n) => ({ id: n.id, label: n.label, info: n.info })),
          }), { status: 502, headers: corsHeaders })
        }

        return new Response(JSON.stringify({
          success: true,
          graphId,
          nodes: nodes.map((n) => ({ id: n.id, label: n.label, info: n.info })),
          images: { header: keyHeader, leftside: keyLeft, rightside: keyRight, available: albumImages.length },
          slotReport,
          viewUrl: `https://www.vegvisr.org/gnew-viewer?graphId=${graphId}`,
        }), { headers: corsHeaders })
      }

      // POST /test-multi-node — Hypothesis B v5 test:
      // ONE topic → 4 fulltext nodes + 1 image node from the agent-generated album.
      // Node 1: [FANCY] hero title  | Node 2: [SECTION] intro
      // Node 3: [QUOTE] with author | Node 4: [WNOTE] with author
      // Node 5: markdown-image picked at random from album.
      // Body: { topic: string, userId: string, albumName?: string }
      if (pathname === '/test-multi-node' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const topic = (body.topic || '').toString().trim()
        const userId = (body.userId || '').toString().trim()
        const albumName = (body.albumName || 'agent-generated').toString().trim()
        if (!topic) {
          return new Response(JSON.stringify({ error: 'topic is required' }), { status: 400, headers: corsHeaders })
        }
        if (!userId) {
          return new Response(JSON.stringify({ error: 'userId is required for album access' }), { status: 400, headers: corsHeaders })
        }

        // Fetch album images upfront (parallel with Gemma calls below).
        const albumPromise = (async () => {
          const userRecord = await env.DB.prepare(
            'SELECT emailVerificationToken FROM config WHERE user_id = ?'
          ).bind(userId).first()
          if (!userRecord?.emailVerificationToken) {
            throw new Error('No API token found for user — please log in again')
          }
          const res = await env.ALBUMS_WORKER.fetch(
            `https://vegvisr-albums-worker/photo-album?name=${encodeURIComponent(albumName)}`,
            { headers: { 'X-API-Token': userRecord.emailVerificationToken } }
          )
          const data = await res.json()
          if (!res.ok) throw new Error(data.error || `Albums API error (${res.status})`)
          return (data.images || [])
        })()

        // Run the 4 element builders + 4 per-node section headings + album fetch
        // in parallel. Each builder owns its own slots; the endpoint just adds
        // a `# heading` line above each element and assembles the 4 nodes.
        const headingSys = 'You write very short section headings (max 6 words). Reply with heading text only — no #, no quotes, no extra text.'
        const [
          fancyBuilt, sectionBuilt, quoteBuilt, wnoteBuilt,
          fancyHeadSlot, sectionHeadSlot, quoteHeadSlot, wnoteHeadSlot,
          albumImagesOrErr,
        ] = await Promise.all([
          buildFancyElement(env, topic),
          buildSectionElement(env, topic, { paragraphs: 1, aiStyle: true }),
          buildQuoteElement(env, topic),
          buildWNoteElement(env, topic),
          askGemmaSlot(env, headingSys, `Section heading for the hero block of an article about: ${topic}`),
          askGemmaSlot(env, headingSys, `Section heading for the introduction section of an article about: ${topic}`),
          askGemmaSlot(env, headingSys, `Section heading for a quote-block section of an article about: ${topic}`),
          askGemmaSlot(env, headingSys, `Section heading for a practical-tip section of an article about: ${topic}`),
          albumPromise.catch((e) => ({ __error: e.message })),
        ])

        const slotReport = {
          fancy:   fancyBuilt.ok   ? { ok: true, slots: fancyBuilt.slots, slotReport: fancyBuilt.slotReport }   : { ok: false, error: fancyBuilt.error,   slotReport: fancyBuilt.slotReport },
          section: sectionBuilt.ok ? { ok: true, style: sectionBuilt.style, prose: sectionBuilt.prose }         : { ok: false, error: sectionBuilt.error },
          quote:   quoteBuilt.ok   ? { ok: true, slots: quoteBuilt.slots, slotReport: quoteBuilt.slotReport }   : { ok: false, error: quoteBuilt.error,   slotReport: quoteBuilt.slotReport },
          wnote:   wnoteBuilt.ok   ? { ok: true, slots: wnoteBuilt.slots, slotReport: wnoteBuilt.slotReport }   : { ok: false, error: wnoteBuilt.error,   slotReport: wnoteBuilt.slotReport },
          fancyHeading:   { v: fancyHeadSlot.value,   f: fancyHeadSlot.finishReason },
          sectionHeading: { v: sectionHeadSlot.value, f: sectionHeadSlot.finishReason },
          quoteHeading:   { v: quoteHeadSlot.value,   f: quoteHeadSlot.finishReason },
          wnoteHeading:   { v: wnoteHeadSlot.value,   f: wnoteHeadSlot.finishReason },
        }
        const missing = []
        if (!fancyBuilt.ok)         missing.push('fancy')
        if (!sectionBuilt.ok)       missing.push('section')
        if (!quoteBuilt.ok)         missing.push('quote')
        if (!wnoteBuilt.ok)         missing.push('wnote')
        if (!fancyHeadSlot.value)   missing.push('fancyHeading')
        if (!sectionHeadSlot.value) missing.push('sectionHeading')
        if (!quoteHeadSlot.value)   missing.push('quoteHeading')
        if (!wnoteHeadSlot.value)   missing.push('wnoteHeading')
        if (missing.length) {
          return new Response(JSON.stringify({
            error: 'Some elements/slots came back empty or unmatched',
            missing,
            slotReport,
          }), { status: 502, headers: corsHeaders })
        }

        const fancyHeading   = sanitizeTitle(fancyHeadSlot.value, 80)
        const sectionHeading = sanitizeTitle(sectionHeadSlot.value, 80)
        const quoteHeading   = sanitizeTitle(quoteHeadSlot.value, 80)
        const wnoteHeading   = sanitizeTitle(wnoteHeadSlot.value, 80)

        // Each node is `# heading` + element markup from the builder.
        const node1Info = [`# ${fancyHeading}`,   '', fancyBuilt.markup  ].join('\n')
        const node2Info = [`# ${sectionHeading}`, '', sectionBuilt.markup].join('\n')
        const node3Info = [`# ${quoteHeading}`,   '', quoteBuilt.markup  ].join('\n')
        const node4Info = [`# ${wnoteHeading}`,   '', wnoteBuilt.markup  ].join('\n')

        // Resolve album.
        const albumError = albumImagesOrErr?.__error || null
        const albumImages = Array.isArray(albumImagesOrErr) ? albumImagesOrErr : []
        const chosenKey = albumImages.length
          ? albumImages[Math.floor(Math.random() * albumImages.length)]
          : null
        const chosenUrl = chosenKey ? imgixUrl(chosenKey, 1200, 800) : null

        const ts = Date.now()
        const mkId = (kind) => `node-${kind}-${ts}-${Math.random().toString(36).slice(2, 8)}`
        const nodes = [
          { id: mkId('fancy'),   label: `Hero — ${fancyHeading}`,    type: 'fulltext', color: '#fef3c7', info: node1Info, imageWidth: '100%', imageHeight: '100%', visible: true, position: { x: 0,   y: 0 } },
          { id: mkId('section'), label: `Intro — ${sectionHeading}`, type: 'fulltext', color: '#e0f2fe', info: node2Info, imageWidth: '100%', imageHeight: '100%', visible: true, position: { x: 0,   y: 200 } },
          { id: mkId('quote'),   label: `Quote — ${quoteHeading}`,   type: 'fulltext', color: '#fce7f3', info: node3Info, imageWidth: '100%', imageHeight: '100%', visible: true, position: { x: 0,   y: 400 } },
          { id: mkId('wnote'),   label: `Note — ${wnoteHeading}`,    type: 'fulltext', color: '#fef9c3', info: node4Info, imageWidth: '100%', imageHeight: '100%', visible: true, position: { x: 0,   y: 600 } },
        ]
        if (chosenUrl) {
          nodes.push({
            id: mkId('image'),
            label: `Image — from ${albumName}`,
            type: 'markdown-image',
            color: '#ddd6fe',
            info: `Image from album "${albumName}"`,
            path: chosenUrl,
            imageWidth: '100%',
            imageHeight: '100%',
            visible: true,
            position: { x: 0, y: 800 },
          })
        }

        const graphId = `graph_test_multi_${ts}`
        const graphData = {
          nodes,
          edges: [],
          metadata: {
            title: `Multi-node test: ${topic}`,
            description: 'Hypothesis B v5 — 4 standalone fulltext nodes, one element each.',
            category: '#test #hybrid-llm #multi-node',
            metaArea: 'TEST',
            version: 1,
            createdBy: 'test-multi-node endpoint',
          },
        }

        const saveResp = await env.KG_WORKER.fetch('https://knowledge-graph-worker/saveGraphWithHistory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-role': 'Superadmin' },
          body: JSON.stringify({ id: graphId, graphData, override: true }),
        })
        const saveText = await saveResp.text()
        if (!saveResp.ok) {
          return new Response(JSON.stringify({
            error: 'saveGraphWithHistory failed',
            status: saveResp.status,
            saveResponse: saveText,
            slotReport,
            nodesPreview: nodes.map((n) => ({ id: n.id, label: n.label, info: n.info })),
          }), { status: 502, headers: corsHeaders })
        }

        return new Response(JSON.stringify({
          success: true,
          graphId,
          nodes: nodes.map((n) => ({ id: n.id, label: n.label, type: n.type, info: n.info, path: n.path })),
          slotReport,
          album: {
            name: albumName,
            available: albumImages.length,
            chosenKey,
            chosenUrl,
            error: albumError,
          },
          viewUrl: `https://www.vegvisr.org/gnew-viewer?graphId=${graphId}`,
        }), { headers: corsHeaders })
      }

      // POST /test-wnote — Hypothesis B v4 test:
      // Confirms QUOTE pattern works for the structurally identical WNOTE element.
      // Slots: body paragraph + author. Code wraps with [WNOTE | Cited='...'] grammar.
      // Body: { topic: string }
      if (pathname === '/test-wnote' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const topic = (body.topic || '').toString().trim()
        if (!topic) {
          return new Response(JSON.stringify({ error: 'topic is required' }), { status: 400, headers: corsHeaders })
        }

        // Verify WNOTE template still exists in D1 (smoke test only).
        const tplRow = await env.DB.prepare(
          "SELECT ai_instructions FROM graphTemplates WHERE id = 'elt-wnote'"
        ).first()
        if (!tplRow) {
          return new Response(JSON.stringify({ error: 'WNOTE template missing from D1' }), { status: 500, headers: corsHeaders })
        }

        const built = await buildWNoteElement(env, topic)
        if (!built.ok) {
          return new Response(JSON.stringify({
            error: built.error,
            missing: built.missing,
            slotReport: built.slotReport,
          }), { status: 502, headers: corsHeaders })
        }

        const graphId = `graph_test_wnote_${Date.now()}`
        const node = {
          id: `node-wnote-${Math.random().toString(36).slice(2, 10)}`,
          label: `WNote: ${topic.slice(0, 60)}`,
          type: 'fulltext',
          color: '#fef9c3',
          info: built.markup,
          imageWidth: '100%',
          imageHeight: '100%',
          visible: true,
          position: { x: 0, y: 0 },
        }
        const graphData = {
          nodes: [node],
          edges: [],
          metadata: {
            title: `WNote test: ${topic}`,
            description: 'Hypothesis B v4 — [WNOTE] block with body + author slots.',
            category: '#test #hybrid-llm #wnote',
            metaArea: 'TEST',
            version: 1,
            createdBy: 'test-wnote endpoint',
          },
        }

        const saveResp = await env.KG_WORKER.fetch('https://knowledge-graph-worker/saveGraphWithHistory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-role': 'Superadmin' },
          body: JSON.stringify({ id: graphId, graphData, override: true }),
        })
        const saveText = await saveResp.text()
        if (!saveResp.ok) {
          return new Response(JSON.stringify({
            error: 'saveGraphWithHistory failed',
            status: saveResp.status,
            saveResponse: saveText,
            generatedInfo: built.markup,
            slotReport: built.slotReport,
          }), { status: 502, headers: corsHeaders })
        }

        return new Response(JSON.stringify({
          success: true,
          graphId,
          nodeId: node.id,
          info: built.markup,
          slots: { note: built.slots.body, author: built.slots.author },
          slotReport: built.slotReport,
          viewUrl: `https://www.vegvisr.org/gnew-viewer?graphId=${graphId}`,
        }), { headers: corsHeaders })
      }

      // POST /test-fancy — Hypothesis B v3 test:
      // Stress-tests 3-parameter allowlist slots. Gemma fills 5 slots:
      // title, font-size (allowlist), color (hex allowlist), text-align (allowlist),
      // body paragraph. Code assembles markdown + [FANCY] block.
      // Body: { topic: string }
      if (pathname === '/test-fancy' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const topic = (body.topic || '').toString().trim()
        if (!topic) {
          return new Response(JSON.stringify({ error: 'topic is required' }), { status: 400, headers: corsHeaders })
        }

        // Verify FANCY template still exists in D1 (smoke test only).
        const tplRow = await env.DB.prepare(
          "SELECT ai_instructions FROM graphTemplates WHERE id = 'elt-fancy'"
        ).first()
        if (!tplRow) {
          return new Response(JSON.stringify({ error: 'FANCY template missing from D1' }), { status: 500, headers: corsHeaders })
        }

        // Run the deterministic FANCY builder (5 parallel Gemma slot-fills).
        const built = await buildFancyElement(env, topic)
        if (!built.ok) {
          return new Response(JSON.stringify({
            error: built.error,
            missing: built.missing,
            slotReport: built.slotReport,
          }), { status: 502, headers: corsHeaders })
        }

        // Build graph
        const graphId = `graph_test_fancy_${Date.now()}`
        const node = {
          id: `node-fancy-${Math.random().toString(36).slice(2, 10)}`,
          label: `Fancy: ${topic.slice(0, 60)}`,
          type: 'fulltext',
          color: '#fef3c7',
          info: built.markup,
          imageWidth: '100%',
          imageHeight: '100%',
          visible: true,
          position: { x: 0, y: 0 },
        }
        const graphData = {
          nodes: [node],
          edges: [],
          metadata: {
            title: `Fancy test: ${topic}`,
            description: 'Hypothesis B v3 — [FANCY] block with 3 allowlist parameter slots.',
            category: '#test #hybrid-llm #fancy',
            metaArea: 'TEST',
            version: 1,
            createdBy: 'test-fancy endpoint',
          },
        }

        const saveResp = await env.KG_WORKER.fetch('https://knowledge-graph-worker/saveGraphWithHistory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-role': 'Superadmin' },
          body: JSON.stringify({ id: graphId, graphData, override: true }),
        })
        const saveText = await saveResp.text()
        if (!saveResp.ok) {
          return new Response(JSON.stringify({
            error: 'saveGraphWithHistory failed',
            status: saveResp.status,
            saveResponse: saveText,
            generatedInfo: built.markup,
            slotReport: built.slotReport,
          }), { status: 502, headers: corsHeaders })
        }

        return new Response(JSON.stringify({
          success: true,
          graphId,
          nodeId: node.id,
          info: built.markup,
          slots: built.slots,
          slotReport: built.slotReport,
          viewUrl: `https://www.vegvisr.org/gnew-viewer?graphId=${graphId}`,
        }), { headers: corsHeaders })
      }

      // POST /test-mixed-section — Hypothesis B v2 test:
      // Gemma fills MULTIPLE slots independently (title, paragraph, SECTION body,
      // QUOTE body, QUOTE author). Code assembles the final fulltext body from
      // pure markdown + [SECTION] + [QUOTE] grammars pulled from D1.
      // Body: { topic: string }
      if (pathname === '/test-mixed-section' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const topic = (body.topic || '').toString().trim()
        if (!topic) {
          return new Response(JSON.stringify({ error: 'topic is required' }), { status: 400, headers: corsHeaders })
        }

        // 1. Pull SECTION + QUOTE templates from D1 (smoke test only).
        const tplRows = await env.DB.prepare(
          "SELECT id, ai_instructions FROM graphTemplates WHERE id IN ('elt-section','elt-quote')"
        ).all()
        const templates = {}
        for (const row of (tplRows.results || [])) {
          try { templates[row.id] = JSON.parse(row.ai_instructions) } catch { templates[row.id] = null }
        }
        if (!templates['elt-section'] || !templates['elt-quote']) {
          return new Response(JSON.stringify({ error: 'SECTION or QUOTE template missing' }), { status: 500, headers: corsHeaders })
        }

        // 2. Title + intro paragraph + section paragraph slots run in parallel
        //    with the deterministic QUOTE element builder. SECTION uses a fixed
        //    code-driven style (this endpoint validates that path).
        const [titleSlot, paraSlot, sectionSlot, quoteBuilt] = await Promise.all([
          askGemmaSlot(env,
            'You write very short article titles. Reply with ONE markdown heading line, no quotes, no extra text.',
            `Title for an article about: ${topic}`,
          ),
          askGemmaSlot(env,
            'You write concise prose. Reply with exactly ONE plain paragraph, plain text, no markdown headings, no quotes, no tags.',
            `Write one short opening paragraph introducing: ${topic}`,
          ),
          askGemmaSlot(env,
            'You write concise prose. Reply with exactly ONE short paragraph, plain text, no headings, no quotes, no tags.',
            `Write one paragraph that goes deeper into a key aspect of: ${topic}`,
          ),
          buildQuoteElement(env, topic),
        ])

        const slotReport = {
          title:     { value: titleSlot.value,   finishReason: titleSlot.finishReason },
          paragraph: { value: paraSlot.value,    finishReason: paraSlot.finishReason },
          section:   { value: sectionSlot.value, finishReason: sectionSlot.finishReason },
          quote:     quoteBuilt.ok ? { ok: true, slots: quoteBuilt.slots, slotReport: quoteBuilt.slotReport }
                                   : { ok: false, error: quoteBuilt.error, slotReport: quoteBuilt.slotReport },
        }
        const missing = []
        if (!titleSlot.value)   missing.push('title')
        if (!paraSlot.value)    missing.push('paragraph')
        if (!sectionSlot.value) missing.push('section')
        if (!quoteBuilt.ok)     missing.push('quote')
        if (missing.length) {
          return new Response(JSON.stringify({
            error: 'Some slots came back empty',
            missing,
            slotReport,
          }), { status: 502, headers: corsHeaders })
        }

        const title = sanitizeTitle(titleSlot.value)

        // 3. Compose: heading + intro + fixed-style SECTION + QUOTE.
        const sectionStyle = "background-color: 'lightblue'; color: 'black'; text-align: 'center'; font-size: '1.1em'"
        const fulltextInfo = [
          `# ${title}`,
          '',
          paraSlot.value,
          '',
          `[SECTION | ${sectionStyle}]`,
          sectionSlot.value,
          '[END SECTION]',
          '',
          quoteBuilt.markup,
        ].join('\n')

        // 4. Build graph
        const graphId = `graph_test_mixed_${Date.now()}`
        const node = {
          id: `node-mixed-${Math.random().toString(36).slice(2, 10)}`,
          label: `Mixed: ${topic.slice(0, 60)}`,
          type: 'fulltext',
          color: '#e0f2fe',
          info: fulltextInfo,
          imageWidth: '100%',
          imageHeight: '100%',
          visible: true,
          position: { x: 0, y: 0 },
        }
        const graphData = {
          nodes: [node],
          edges: [],
          metadata: {
            title: `Mixed test: ${topic}`,
            description: 'Hypothesis B v2 — markdown + [SECTION] + [QUOTE] from per-slot Gemma calls.',
            category: '#test #hybrid-llm #mixed',
            metaArea: 'TEST',
            version: 1,
            createdBy: 'test-mixed-section endpoint',
          },
        }

        const saveResp = await env.KG_WORKER.fetch('https://knowledge-graph-worker/saveGraphWithHistory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-role': 'Superadmin' },
          body: JSON.stringify({ id: graphId, graphData, override: true }),
        })
        const saveText = await saveResp.text()
        if (!saveResp.ok) {
          return new Response(JSON.stringify({
            error: 'saveGraphWithHistory failed',
            status: saveResp.status,
            saveResponse: saveText,
            generatedInfo: fulltextInfo,
            slotReport,
          }), { status: 502, headers: corsHeaders })
        }

        return new Response(JSON.stringify({
          success: true,
          graphId,
          nodeId: node.id,
          info: fulltextInfo,
          slots: { title, paragraph: paraSlot.value, sectionBody: sectionSlot.value, quote: quoteBuilt.slots?.body, author: quoteBuilt.slots?.author },
          slotReport,
          viewUrl: `https://www.vegvisr.org/gnew-viewer?graphId=${graphId}`,
        }), { headers: corsHeaders })
      }

      // POST /test-section — Hypothesis B test:
      // Gemma writes prose only; we wrap it deterministically with the
      // [SECTION] grammar from graphTemplates → create fulltext node → save graph.
      // Body: { topic: string, paragraphs?: number, style?: object, aiStyle?: boolean }
      if (pathname === '/test-section' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const topic = (body.topic || '').toString().trim()
        if (!topic) {
          return new Response(JSON.stringify({ error: 'topic is required' }), { status: 400, headers: corsHeaders })
        }

        // Verify SECTION template still exists in D1 (smoke test only).
        const tplRow = await env.DB.prepare(
          'SELECT ai_instructions FROM graphTemplates WHERE id = ?'
        ).bind('elt-section').first()
        if (!tplRow) {
          return new Response(JSON.stringify({ error: 'elt-section template not found' }), { status: 500, headers: corsHeaders })
        }
        let tpl
        try { tpl = JSON.parse(tplRow.ai_instructions) } catch { tpl = null }

        // Run the deterministic SECTION builder.
        const built = await buildSectionElement(env, topic, {
          paragraphs: body.paragraphs,
          aiStyle: body.aiStyle === true,
          style: body.style,
        })
        if (!built.ok) {
          return new Response(JSON.stringify({ error: built.error, raw: built.raw }), { status: 502, headers: corsHeaders })
        }

        // Build graph with one fulltext node
        const graphId = `graph_test_section_${Date.now()}`
        const node = {
          id: `node-section-${Math.random().toString(36).slice(2, 10)}`,
          label: `Section: ${topic.slice(0, 60)}`,
          type: 'fulltext',
          color: '#e0f2fe',
          info: built.markup,
          imageWidth: '100%',
          imageHeight: '100%',
          visible: true,
          position: { x: 0, y: 0 },
        }
        const graphData = {
          nodes: [node],
          edges: [],
          metadata: {
            title: `Test SECTION: ${topic}`,
            description: `Hypothesis B test — Gemma prose wrapped in [SECTION].`,
            category: '#test #hybrid-llm',
            metaArea: 'TEST',
            version: 1,
            createdBy: 'test-section endpoint',
          },
        }

        const saveResp = await env.KG_WORKER.fetch('https://knowledge-graph-worker/saveGraphWithHistory', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-user-role': 'Superadmin' },
          body: JSON.stringify({ id: graphId, graphData, override: true }),
        })
        const saveText = await saveResp.text()
        if (!saveResp.ok) {
          return new Response(JSON.stringify({
            error: 'saveGraphWithHistory failed',
            status: saveResp.status,
            saveResponse: saveText,
            generatedInfo: built.markup,
          }), { status: 502, headers: corsHeaders })
        }

        return new Response(JSON.stringify({
          success: true,
          graphId,
          nodeId: node.id,
          info: built.markup,
          gemmaProse: built.prose,
          chosenBackgroundColor: built.chosenBg,
          colorPickedByAI: body.aiStyle === true,
          colorReason: built.colorReason,
          colorRaw: built.colorRaw,
          templateFormat: tpl?.format || null,
          viewUrl: `https://www.vegvisr.org/gnew-viewer?graphId=${graphId}`,
        }), { headers: corsHeaders })
      }

      // POST /execute - Execute an agent
      // Approve a contact enquiry: register the person, then send them the World's branded
      // magic-link mail so they can actually sign in. This is the action behind the Approve
      // button in the chat group — a Superadmin reads an enquiry and clicks once.
      //
      // Worker-to-worker: group-chat-worker authenticates the clicking user (validateUser +
      // Superadmin) and calls this with the shared secret. approverUserId rides along and is
      // re-checked here by admin_register_user, so the Superadmin requirement still holds even
      // if this endpoint were reached by another route.
      //
      // The mail is deliberately NOT rendered here. /login/magic/send already resolves the
      // World's brand and template for the domain and sends from the brand's fromEmail — the
      // path measured working for vegr.ai (whiteLabel:true, from post@universi.no, 2026-09-10).
      // Rendering a second copy here would duplicate that logic and drift from it.
      if (pathname === '/contact/approve' && request.method === 'POST') {
        const provided = request.headers.get('x-internal-secret') || ''
        const expected = env.INTERNAL_SHARED_SECRET || ''
        if (!expected || provided !== expected) {
          return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const approverUserId = String(body.approverUserId || '').trim()
        const email = String(body.email || '').trim().toLowerCase()
        const name = String(body.name || '').trim()
        const phone = String(body.phone || '').trim()
        const domain = String(body.domain || '').trim().toLowerCase()
        const role = String(body.role || 'user').trim()
        if (!approverUserId || !email || !domain) {
          return new Response(JSON.stringify({ error: 'approverUserId, email and domain are required' }), { status: 400, headers: corsHeaders })
        }

        let registered = null
        try {
          registered = await executeTool('admin_register_user', { userId: approverUserId, email, name, phone, role }, env, {})
        } catch (e) {
          return new Response(JSON.stringify({ error: `Registration failed: ${e.message}` }), { status: 400, headers: corsHeaders })
        }
        // An account that already exists is NOT a failure here. The Superadmin approved this
        // person; the point of the click is that they end up able to sign in. Clicking twice,
        // or approving someone who registered elsewhere, must still send them their link.
        const alreadyRegistered = !!(registered && registered.success === false && /already exists/i.test(registered.error || ''))
        if (registered && registered.success === false && !alreadyRegistered) {
          return new Response(JSON.stringify({ error: registered.error || 'Registration failed' }), { status: 400, headers: corsHeaders })
        }

        let mail = null
        let mailError = null
        try {
          const res = await env.EMAIL_WORKER.fetch('https://email-worker.internal/login/magic/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, redirectUrl: `https://${domain}/` }),
          })
          mail = await res.json().catch(() => null)
          if (!res.ok || !mail || mail.success !== true) mailError = (mail && mail.error) || `HTTP ${res.status}`
        } catch (e) {
          mailError = e.message
        }

        return new Response(JSON.stringify({
          success: !mailError,
          alreadyRegistered,
          user: { email, user_id: registered?.user_id || null, role: registered?.role || null },
          mail: mailError ? null : { sentTo: email, from: mail.from || null, whiteLabel: !!mail.whiteLabel, expiresAt: mail.expiresAt || null },
          error: mailError,
        }), { status: mailError ? 502 : 200, headers: corsHeaders })
      }

      // World customer side (2026-10-23): what a signed-in customer owns in a World, read from the
      // World's own customer database; access by grants only. See world-customer.js.
      if (pathname.startsWith('/world-customer/')) {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders })
        return handleWorldCustomer(request, env, url, corsHeaders, resolveAuthorizedCaller)
      }

      // World contacts (2026-10-26): the founder's contact list in the World's own customer database,
      // read and written by the Contacts app in World mode. See world-contacts.js.
      // A World's payments (card + Vipps), one row each, for the live dashboard: same access rule.
      if (pathname.startsWith('/world-payments/')) {
        const wc = await worldOriginCors(request, env, corsHeaders)
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: wc })
        return handleWorldPayments(request, env, url, wc, resolveAuthorizedCaller)
      }
      // A World's product register (2026-12-14): one fixed product number per item. See world-products.js.
      if (pathname.startsWith('/world-products/')) {
        const wc = await worldOriginCors(request, env, corsHeaders)
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: wc })
        return handleWorldProducts(request, env, url, wc, resolveAuthorizedCaller, { mayHold: mayHoldContacts, contextFor: commerceContext })
      }
      // A World's delegated admins (stored in the founder's own Cloudflare D1: world_admins).
      if (pathname === '/world-admins' || pathname.startsWith('/world-admins/')) {
        const wc = await worldOriginCors(request, env, corsHeaders)
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: wc })
        return handleWorldAdmins(request, env, url, wc, resolveAuthorizedCaller, { mayHold: mayHoldContacts, contextFor: commerceContext })
      }
      // A World's private reports (the sales dashboard): founder, account holder or system owner only.
      if (pathname.startsWith('/world-reports/')) {
        const wc = await worldOriginCors(request, env, corsHeaders)
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: wc })
        return handleWorldReports(request, env, url, wc, resolveAuthorizedCaller)
      }
      if (pathname.startsWith('/world-contacts/')) {
        // Contacts also runs on a World's own host (contacts.<World domain>, via the World's brand proxy),
        // so that origin is trusted here too — only for a registered World domain or its subdomains.
        const wc = await worldOriginCors(request, env, corsHeaders)
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: wc })
        return handleWorldContacts(request, env, url, wc, resolveAuthorizedCaller)
      }

      // World course builder (2026-10-24): create and change a World's courses from its course-builder
      // page — the write side of the template /world-customer/* reads. See world-course.js.
      if (pathname.startsWith('/world-course/')) {
        if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders })
        return handleWorldCourse(request, env, url, corsHeaders, resolveAuthorizedCaller)
      }

      // POST /world-photos/token — mint a short-lived, scoped credential for ONE founder's photos
      // proxy. Every World's proxy is stamped with this worker's HTML_PUBLISH_SECRET, and that
      // secret must not leave here: photos-worker needs to write into a founder's own storage, so
      // it asks for a token per request instead of holding the key. The caller proves who they are
      // with their own emailVerificationToken; what comes back is bound to that founder's cdn host
      // by a `hostname` claim the proxy checks, and expires in five minutes.
      if (pathname === '/world-photos/token' && request.method === 'POST') {
        const caller = await resolveAuthorizedCaller(request, env).catch(() => null)
        if (!caller?.authenticated || !caller.email) {
          return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: corsHeaders })
        }
        const secret = env.HTML_PUBLISH_SECRET
        if (!secret) {
          return new Response(JSON.stringify({ error: 'agent-worker has no HTML_PUBLISH_SECRET' }), { status: 500, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        // `world` (2026-10-16): a token for ANOTHER World's storage — the migration routine uploads
        // Stine's course videos as the system owner, logged as himself, instead of signing in as her.
        // Allowed for that World's founder or account holder, a Superadmin, or a system owner (the
        // same rule as World graphs). Without `world`, the caller's own storage, as before.
        let storageEmail = caller.email
        const worldDomain = String(body?.world || '').trim().toLowerCase()
        if (worldDomain) {
          const wf = await env.DB.prepare(
            'SELECT founder_email, account_holder_email FROM world_founders WHERE LOWER(domain) = ? LIMIT 1'
          ).bind(worldDomain).first().catch(() => null)
          if (!wf) return new Response(JSON.stringify({ error: `no World ${worldDomain}` }), { status: 404, headers: corsHeaders })
          const me = String(caller.email).toLowerCase()
          const isMember = [wf.founder_email, wf.account_holder_email].some((e) => e && String(e).toLowerCase() === me)
          const isSuper = String(caller.role || '').toLowerCase() === 'superadmin'
          const isOwner = isMember || isSuper || Boolean(await env.DB.prepare('SELECT 1 AS ok FROM system_owners WHERE LOWER(email) = ? LIMIT 1').bind(me).first().catch(() => null))
          if (!isOwner) return new Response(JSON.stringify({ error: `not allowed to use ${worldDomain}'s storage` }), { status: 403, headers: corsHeaders })
          storageEmail = wf.founder_email
        }
        const row = await env.DB.prepare(
          'SELECT photos_delivery_base, photos_bucket_name, photos_status FROM config WHERE email = ?'
        ).bind(storageEmail).first()
        if (!row?.photos_delivery_base) {
          // Not an error the caller can fix by retrying — this founder simply has no own storage,
          // and photos-worker should fall back to the shared bucket.
          return new Response(JSON.stringify({ error: 'no photo storage provisioned', email: caller.email }), { status: 404, headers: corsHeaders })
        }
        let hostname
        try {
          hostname = new URL(row.photos_delivery_base).hostname.toLowerCase()
        } catch {
          return new Response(JSON.stringify({ error: `photos_delivery_base is not a URL: ${row.photos_delivery_base}` }), { status: 500, headers: corsHeaders })
        }
        const ALLOWED_SCOPES = ['read', 'upload', 'delete', 'album']
        const requested = Array.isArray(body?.scope) ? body.scope : []
        const scope = requested.filter((s) => ALLOWED_SCOPES.includes(s))
        if (!scope.length) scope.push('read')
        const exp = Math.floor(Date.now() / 1000) + 300
        const token = await signPublishToken(
          { uid: caller.userId || caller.email, appId: 'world-photos', hostname, scope, exp },
          secret
        )
        return new Response(JSON.stringify({
          token,
          exp,
          scope,
          deliveryBase: row.photos_delivery_base,
          // Whose storage this is — the World's founder when `world` was asked for. A caller filing
          // albums on the founder's behalf passes it as the album owner.
          owner: storageEmail,
          bucket: row.photos_bucket_name || null,
          status: row.photos_status || null,
        }), { headers: corsHeaders })
      }

      if (pathname === '/execute' && request.method === 'POST') {
        const body = await request.json()
        const { agentId, task, contractId, graphId, authToken } = body
        const authContext = authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        // Who runs the agent comes from the caller's own credential, never from body.userId
        // (2026-11-06): with the fallback, anyone could run an agent — and spend that user's
        // API keys — by naming their id.
        const effectiveUserId = authContext?.authenticated ? authContext.userId : null
        if (!effectiveUserId) {
          return new Response(JSON.stringify({
            error: 'Unauthorized — sign in, or send authToken (your emailVerificationToken).'
          }), { status: 401, headers: corsHeaders })
        }

        if (!agentId || !task) {
          return new Response(JSON.stringify({
            error: 'agentId and task are required'
          }), { status: 400, headers: corsHeaders })
        }

        const agentConfig = await env.DB.prepare(`
          SELECT * FROM agent_configs WHERE id = ?1 AND is_active = 1
        `).bind(agentId).first()

        if (!agentConfig) {
          return new Response(JSON.stringify({
            error: 'Agent not found or inactive'
          }), { status: 404, headers: corsHeaders })
        }

        const config = {
          ...agentConfig,
          tools: JSON.parse(agentConfig.tools || '[]'),
          metadata: JSON.parse(agentConfig.metadata || '{}'),
          default_contract_id: contractId || agentConfig.default_contract_id
        }

        const targetGraphId = graphId || crypto.randomUUID()
        let enrichedTask = `${task}\n\n[Target graph ID: ${targetGraphId}] — Use this exact graphId when calling create_html_from_template. create_graph assigns its own id: if you call it, use the graphId it returns.`

        const result = await executeAgent(config, enrichedTask, effectiveUserId, env, { authContext })

        return new Response(JSON.stringify(result), { headers: corsHeaders })
      }

      // POST /bot-chat - Direct bot conversation (SSE)
      // Used by AgentChat when user types @botname message
      // Uses runChatbotSubagent for full tool execution (same as group chat bots)
      if (pathname === '/bot-chat' && request.method === 'POST') {
        const body = await request.json()
        const { botId, message, conversationHistory, authToken: botAuthToken } = body
        // Identity from the caller's credential only, never body.userId (2026-11-23, as /chat).
        const botAuth = botAuthToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken: botAuthToken }, env)
          : await resolveAuthorizedCaller(request, env)
        const userId = botAuth?.authenticated ? botAuth.userId : null
        if (!userId) {
          return new Response(JSON.stringify({
            error: 'Unauthorized — sign in, or send authToken (your emailVerificationToken).'
          }), { status: 401, headers: corsHeaders })
        }
        if (!botId || !message) {
          return new Response(JSON.stringify({ error: 'botId and message required' }), { status: 400, headers: corsHeaders })
        }

        // Load bot config directly from CHAT_DB (avoids auth issues with Clerk userIds)
        const bot = await env.CHAT_DB.prepare(
          'SELECT id, name, username, avatar_url, system_prompt, graph_id, model, temperature, tools, max_turns, is_active FROM chat_bots WHERE id = ? AND is_active = 1'
        ).bind(botId).first()
        if (!bot) {
          return new Response(JSON.stringify({ error: 'Bot not found' }), { status: 404, headers: corsHeaders })
        }

        // Stream response via SSE
        const { readable, writable } = new TransformStream()
        const writer = writable.getWriter()
        const encoder = new TextEncoder()

        ctx.waitUntil((async () => {
          try {
            // Send bot info
            if (bot.avatar_url) {
              await writer.write(encoder.encode(`event: agent_info\ndata: ${JSON.stringify({ avatarUrl: bot.avatar_url, botName: bot.name, botUsername: bot.username })}\n\n`))
            }

            // Build recent messages as the subagent expects (with user_id, body, created_at)
            const recentMessages = (conversationHistory || []).map((m, i) => ({
              user_id: m.role === 'assistant' ? `bot:${bot.id}` : userId,
              body: m.content,
              created_at: Date.now() - (conversationHistory.length - i) * 60000,
            }))
            // Add the trigger message
            recentMessages.push({
              user_id: userId,
              body: message,
              created_at: Date.now(),
            })

            // Run the chatbot subagent with full tool execution
            const result = await runChatbotSubagent(
              {
                bot,
                groupId: 'agent-chat-direct',
                groupName: 'Agent Chat',
                triggerMessage: message,
                recentMessages,
                triggerUserId: userId,
              },
              env,
              executeTool
            )

            if (result.success && result.response) {
              await writer.write(encoder.encode(`event: text\ndata: ${JSON.stringify({ content: result.response })}\n\n`))
              await writer.write(encoder.encode(`event: done\ndata: ${JSON.stringify({ turns: result.turns })}\n\n`))
            } else {
              await writer.write(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: result.error || 'Bot failed to respond' })}\n\n`))
            }
          } catch (err) {
            await writer.write(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`))
          } finally {
            await writer.close()
          }
        })())

        return new Response(readable, {
          headers: { ...corsHeaders, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
        })
      }

      // POST /converse - the conversation loop with native MCP tools and full server-side history
      if (pathname === '/converse/turns' && request.method === 'GET') {
        return handleConverseTurns(request, env, corsHeaders)
      }
      if (pathname === '/converse/usage' && request.method === 'GET') {
        return handleConverseUsage(request, env, corsHeaders)
      }
      if (pathname === '/converse' && request.method === 'POST') {
        return handleConverse(request, env, ctx, corsHeaders)
      }

      // POST /chat - Streaming conversational agent chat (SSE)
      if (pathname === '/chat' && request.method === 'POST') {
        const body = await request.json()
        const { userId, messages: userMessages, graphId, model, maxTurns, agentId, activeHtmlNodeId, authToken, mode, workContext: requestedWorkContext, knowledgeScope, exactModel, transcribeEngine } = body
        let workContext = requestedWorkContext
        const planMode = mode === 'plan'
        // If authToken provided in body, use it; otherwise fall back to request headers (cookies/auth header)
        const authContext = authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        // Who chats comes from the caller's own credential, never from body.userId (2026-11-23,
        // the same rule /execute got 2026-11-06). With the fallback, a made-up token and any
        // userId got a full agent answer on the platform's model keys — seen from vegr.ai.
        const effectiveUserId = authContext?.authenticated ? authContext.userId : null
        console.log(`[/chat] graphId=${graphId} activeHtmlNodeId=${activeHtmlNodeId} agentId=${agentId}`)

        if (!effectiveUserId) {
          return new Response(JSON.stringify({
            error: 'Unauthorized — sign in, or send authToken (your emailVerificationToken).'
          }), { status: 401, headers: corsHeaders })
        }
        if (!userMessages || !Array.isArray(userMessages)) {
          return new Response(JSON.stringify({
            error: 'messages[] is required'
          }), { status: 400, headers: corsHeaders })
        }
        const budget = await checkDailyBudget(env, effectiveUserId, authContext.role)
        if (!budget.ok) {
          return new Response(JSON.stringify({
            error: `Daglig grense nådd: $${budget.spentUsd.toFixed(2)} brukt av $${budget.limitUsd.toFixed(2)} i dag (UTC). Prøv igjen i morgen, eller øk grensen under Tilgang.`,
            code: 'daily_limit',
            spentUsd: budget.spentUsd,
            limitUsd: budget.limitUsd,
          }), { status: 429, headers: corsHeaders })
        }

        let systemPrompt = CHAT_SYSTEM_PROMPT
        let toolFilter = null
        let agentAvatarUrl = null
        let agentModel = model || DEFAULT_MODEL

        // Load dynamic behavior rules from graph_system_prompt
        const dynamicRules = await loadDynamicPrompt(env)
        if (dynamicRules) systemPrompt += dynamicRules

        // Load per-agent config if agentId provided
        if (agentId) {
          const agentConfig = await env.DB.prepare(
            'SELECT * FROM agent_configs WHERE id = ?1 AND is_active = 1'
          ).bind(agentId).first()
          if (agentConfig) {
            // Prepend custom agent prompt but KEEP base prompt + dynamic rules.
            // Previously this replaced systemPrompt entirely, losing all learned behaviors.
            if (agentConfig.system_prompt) {
              systemPrompt = agentConfig.system_prompt + '\n\n' + systemPrompt
            }
            agentAvatarUrl = agentConfig.avatar_url || null
            if (agentConfig.model) agentModel = agentConfig.model
            const tools = JSON.parse(agentConfig.tools || '[]')
            if (tools.length > 0) toolFilter = tools
          }
        }

        // EXCLUSIVE work contexts — the deliberate exception to the orientation-only rule below.
        // Selecting one of these HARD-RESTRICTS the toolbox to the listed tools; the agent
        // physically cannot call anything else, because the other tools are never sent to the
        // model. Used where the user wants a locked-down surface rather than a starting point
        // (Cloudflare MCP: only the MCP path, no graph writes, no email, no account calls).
        // Keyed by context title, which is what the UI sends. Spoofing it can only ever REMOVE
        // capability, never add any, so it needs no authentication.
        const EXCLUSIVE_CONTEXTS = {
          'Cloudflare MCP Server': ['mcp_call', 'check_pages_deployment_status'],
          // VEGR.AI's own MCP server, as the signed-in user (or the "Login as" user): the same
          // tools and scopes their Claude connection has, with no Agent-Builder tool mixed in.
          'VEGR.AI MCP Server': ['mcp_call'],
          // A World founder's own node types (PLAN-nodetyper-chat.md, V2 A, 2026-10-18): nothing
          // else can be started here by accident. Putting a type to use is the card's button.
          'Nodetyper': ['create_node_type', 'change_node_type_look', 'list_my_node_types', 'read_graph'],
        }
        // A locked context that is NOT an mcp_call surface gets its own guidance instead of the
        // mcp_call paragraph below.
        const EXCLUSIVE_CONTEXT_GUIDES = {
          'Nodetyper': `You help a World founder make their OWN kinds of content cards ("node types") — no code, no JSON, no technical words.\n` +
            `Flow: (1) understand what they want a card for and which fields it needs (ask at most one short question when it is unclear); ` +
            `(2) create_node_type with a short title, one-sentence description and the fields; ` +
            `(3) immediately change_node_type_look with a clean, readable look you write from the fields, plus realistic sample values for every field; ` +
            `(4) tell them to look at the preview card and press "Ta i bruk" when it looks right, or tell you what to change — then call change_node_type_look again.\n` +
            `You can NOT put a type to use yourself: that is only the founder's button on the card. Never claim a type is in use unless list_my_node_types says so.\n` +
            `Words to use with the founder: type, fields, look, draft, in use, "Ta i bruk". Never say renderer, approve, register, slug, metadata, impl, JSON or version numbers unless asked.\n` +
            `Write to the founder in the language they write in.`,
        }
        // What mcp_call reaches in each locked context — the lock prompt below names it, so the
        // model neither calls the wrong server nor describes this one as documentation-only.
        const EXCLUSIVE_CONTEXT_NOTES = {
          'Cloudflare MCP Server': 'for "cloudflare": `docs`, `search`, AND `execute` — `execute` runs real Cloudflare API calls against the account, e.g. Pages projects, deployments, DNS, domains; pass `use_pages_token` when appropriate',
          'VEGR.AI MCP Server': 'here ALWAYS server "vegr" — VEGR.AI\'s own MCP server (knowledge graphs, images, chat, contacts), running as the signed-in user with exactly the tools and scopes their own Claude connection has. Discover with only `server: "vegr"`; the list is compact, so call `describe_tool` for a tool\'s input schema before calling it. Report errors such as FORBIDDEN_GRAPH or INSUFFICIENT_SCOPE verbatim: they are what this user would see in their own Claude',
        }
        // The full toolbox is for Superadmin only (architect's decision 2026-11-24). Everyone else
        // is put in the locked 'VEGR.AI MCP Server' context whatever the request says, unless it
        // already asks for something at least as narrow: another locked context (a World founder's
        // Nodetyper), or a knowledge scope (a gated page's chat, resolved from D1 below). The role
        // comes from the caller's own credential (config.Role), never from the request. The lock
        // overrides a saved agent's tool list, and it also keeps the KG fast path below shut, which
        // listed every graph with a Superadmin header for whoever asked.
        const callerIsSuperadmin = String(authContext.role || '').trim().toLowerCase() === 'superadmin'
        const asksForLock = !!(workContext && typeof workContext === 'object' && workContext.title && EXCLUSIVE_CONTEXTS[workContext.title])
        if (!callerIsSuperadmin && !asksForLock && !normalizeScope(knowledgeScope)) {
          workContext = {
            title: 'VEGR.AI MCP Server',
            description:
              'Everything the VEGR.AI MCP server offers, through mcp_call with server "vegr": reading, creating and changing the person\'s own graphs and their nodes and metadata, making images, chat, contacts, e-mail and SMS. Agent-Builder\'s own tools are not loaded for this account; that is no reason to decline, because the MCP server has its own tools for the same work. Before saying something cannot be done, list the tools (mcp_call with only server "vegr") and look for one that fits.',
            capabilities: [{ name: 'mcp_call', summary: 'Every tool of the VEGR.AI MCP server (server "vegr"), as the signed-in person.' }],
          }
          console.log(`[chat] non-Superadmin caller (${authContext.role || 'no role'}) — locked to VEGR.AI MCP Server`)
        }
        const exclusiveTools = (workContext && typeof workContext === 'object' && workContext.title)
          ? EXCLUSIVE_CONTEXTS[workContext.title]
          : null
        if (exclusiveTools) {
          // Overrides any per-agent toolFilter — the lock is the stricter intent.
          toolFilter = exclusiveTools
          console.log(`[chat] exclusive context "${workContext.title}" — toolbox locked to: ${exclusiveTools.join(', ')}`)
        }

        // KNOWLEDGE SCOPE — a published, gated page (agent-chat component) sends only the
        // scope NAME; the selection itself is read from D1 here, so the browser cannot widen
        // its own reach. This is the strictest intent on the request and overrides any
        // per-agent or work-context filter above.
        const scope = normalizeScope(knowledgeScope)
        if (scope) {
          if (!authContext.email) {
            return new Response(JSON.stringify({
              error: 'knowledgeScope requires a signed-in user — send authToken with the request',
            }), { status: 401, headers: corsHeaders })
          }
          try {
            const k = await resolveKnowledgeScope(env, { email: authContext.email, role: authContext.role, scope })
            toolFilter = k.webSearch ? [...KNOWLEDGE_TOOLS, ...KNOWLEDGE_WEB_TOOLS] : [...KNOWLEDGE_TOOLS]
            systemPrompt += buildKnowledgePrompt(scope, k.universe, k.selected, k.webSearch)
            console.log(`[chat] knowledge scope "${scope}" for ${authContext.email} — ${k.selected.length}/${k.universe.length} graphs, web=${k.webSearch}${k.usingDefault ? ' (default)' : ''}`)
          } catch (err) {
            console.error('[chat] knowledge scope failed', err)
            return new Response(JSON.stringify({
              error: `Could not load the knowledge for scope "${scope}": ${err.message}`,
            }), { status: 502, headers: corsHeaders })
          }
        }

        // Inject the selected Work Context as ORIENTATION (never a restriction).
        // Tells the agent which domain the user started in and what that context
        // highlights — so it frames answers and can answer "what can I do here?"
        // accurately. The full toolbox stays available; cross-domain is allowed.
        // (Except for EXCLUSIVE_CONTEXTS above, which are handled separately below.)
        if (workContext && typeof workContext === 'object' && workContext.title && exclusiveTools) {
          const caps = Array.isArray(workContext.capabilities) ? workContext.capabilities : []
          const capLines = caps.map(c => `- **${c.name}** — ${c.summary || c.name}`).join('\n')
          systemPrompt += `\n\n## Current Work Context: ${workContext.title} (LOCKED)\n` +
            (workContext.description ? `Focus: ${workContext.description}\n` : '') +
            (capLines ? `\nThe ONLY tools you have here:\n${capLines}\n` : '') +
            `\nThis context is a RESTRICTION, not orientation. You have been given ONLY the tools listed above — the rest of the toolbox (graphs, email, video, GitHub, account changes) is not loaded and cannot be called.\n` +
            (EXCLUSIVE_CONTEXT_GUIDES[workContext.title]
              ? EXCLUSIVE_CONTEXT_GUIDES[workContext.title] + `\nFor anything else, say plainly that this work context is only for ${workContext.title}, and tell them to pick another work context from the start screen.\n`
              : `\`mcp_call\` itself is NOT limited to documentation lookup. It is a full proxy to the connected MCP server's tools (${EXCLUSIVE_CONTEXT_NOTES[workContext.title] || 'see the server list in its description'}). Never tell the user you are "limited to documentation" or "cannot access the account" while \`mcp_call\` is in your toolbox — that is false. If a request is answerable via \`mcp_call\`, attempt the call and report its real result — success or the actual error — instead of pre-emptively declining.\n` +
                `Only say a request is out of scope for this context when it needs a tool that is NOT \`mcp_call\` at all (e.g. reading a graph, sending email, GitHub repo actions) — then say plainly that this context is limited to ${workContext.title}, and tell them to pick another work context from the start screen for that request.\n`) +
            `Answer "what can I do here" immediately from the list above, in the same turn, with no tool call.\n` +
            `When you DO call a tool, report its result to the user in full — quote the returned content and include any source URLs. Never end a turn having called a tool without telling the user what came back.`
        } else if (workContext && typeof workContext === 'object' && workContext.title) {
          const caps = Array.isArray(workContext.capabilities) ? workContext.capabilities : []
          const capLines = caps.map(c => `- **${c.name}** — ${c.summary || c.name}`).join('\n')
          systemPrompt += `\n\n## Current Work Context: ${workContext.title}\n` +
            (workContext.description ? `Focus: ${workContext.description}\n` : '') +
            (capLines ? `\nCapabilities in this context (tool name — what it does):\n${capLines}\n` : '') +
            `\nThis context is ORIENTATION, not a restriction. The user keeps the full toolbox — cross-domain requests (read a graph, then make a video, then send an email) are fully allowed.\n` +
            `\n### Answering "what can you do / what tools / what commands do I write" while this context is active\n` +
            `Answer IMMEDIATELY from the capability list above, in the SAME turn, with NO tool call. Do NOT call describe_capabilities, get_system_registry, or any other tool to answer this — you already have everything you need above. Do not dump the entire global toolbox; stay focused on this context.\n` +
            `Format the answer as a short numbered list. For each capability give:\n` +
            `  1. a concrete example prompt the user can copy and type (e.g. for Vemotion: "Make a 9:16 reel from album 'Holiday2024'"), and\n` +
            `  2. the underlying tool name in parentheses, and\n` +
            `  3. a one-line "what it does / how it works".\n` +
            `End by offering to start one of them. Keep it tight — this is a help answer, not an essay. The user can still ask for anything outside this focus.`
        }

        // Inject current graph context from the UI.
        // This is not a forced KG target, but it gives the agent a stable reference when
        // the user says "this graph", "the current graph", or asks what is in context now.
        if (graphId) {
          systemPrompt += `\n\n## Current Graph Context\nThe currently selected graph in the UI is "${graphId}". When the user refers to this graph/current graph/context, they mean this graph. Before creating a new graph on a related topic, check whether this selected graph or another existing graph already contains the relevant work.`
        }

        // Only inject HTML node context as a concrete editing target.
        if (activeHtmlNodeId) {
          systemPrompt += `\n\n## Active HTML App\nThe active HTML node is "${activeHtmlNodeId}" in graph "${graphId}". Use this nodeId when reading or editing the HTML app — do NOT guess node IDs.`
        }

        // PLAN MODE — read-only. The agent may inspect (read graphs/nodes, search,
        // fetch, analyze) but MUST NOT change anything. Enforced hard at the tool
        // gate in agent-loop.js; this instruction tells the model upfront so it
        // produces a plan instead of wasting turns hitting the gate.
        if (planMode) {
          systemPrompt += `\n\n## PLAN MODE IS ACTIVE (read-only)\nYou are operating in PLAN MODE. You may READ and INVESTIGATE freely (read graphs/nodes, search, list, fetch URLs, analyze). You MUST NOT make any change: no creating, patching, deleting, adding, sending, generating images/text, or delegating to subagents — all write tools are disabled and will be refused.\n\nYour job in Plan mode: understand the request, inspect whatever you need, then present a clear, numbered PLAN of exactly what you would do — which tools, in what order, on which graph/nodes/data, and what the result would be. Then STOP and wait. Do NOT attempt write tools "just to see". When the user is satisfied, they will switch to Auto mode to approve execution.`
        }

        const chatMessages = userMessages.map(m => ({ role: m.role, content: m.content }))

        // Inject current UI context into the last user message so the model doesn't miss it.
        if (graphId && chatMessages.length > 0) {
          const last = chatMessages[chatMessages.length - 1]
          if (last.role === 'user' && typeof last.content === 'string' && !last.content.includes(graphId)) {
            const htmlContext = activeHtmlNodeId ? `, activeHtmlNodeId="${activeHtmlNodeId}"` : ''
            last.content += `\n\n[Current UI context: graphId="${graphId}"${htmlContext}]`
          }
        }

        // --- Fast-path: bypass Claude for simple KG read operations ---
        // Detects unambiguous read intents and calls KG worker directly.
        // Saves entire Anthropic API call + multiple turns for trivial queries.
        const lastUserMsg = chatMessages.filter(m => m.role === 'user').pop()
        const fastPath = lastUserMsg ? detectKgFastPath(typeof lastUserMsg.content === 'string' ? lastUserMsg.content : '') : null
        if (fastPath && !agentId && !toolFilter) {
          const { readable, writable } = new TransformStream()
          const writer = writable.getWriter()
          const encoder = new TextEncoder()
          ctx.waitUntil((async () => {
            try {
              await executeKgFastPath(fastPath, writer, encoder, env, effectiveUserId)
            } finally {
              await writer.close()
            }
          })())
          return new Response(readable, {
            headers: {
              ...corsHeaders,
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              'Connection': 'keep-alive',
            },
          })
        }
        // --- End fast-path ---

        const { readable, writable } = new TransformStream()
        const writer = writable.getWriter()
        const encoder = new TextEncoder()

        ctx.waitUntil(
          streamingAgentLoop(writer, encoder, chatMessages, systemPrompt, effectiveUserId, env, {
            model: agentModel,
            // Route per message only for the picker's own choice; a saved agent's model is explicit.
            // exactModel: the caller's choice is the model, not a ceiling (Garnet's chat, where
            // picking Opus and getting Haiku read as a fault, 2026-11-17). 'auto' still routes.
            autoRoute: agentModel === model && isRoutable(model) && !(exactModel === true && model !== 'auto'),
            maxTurns: maxTurns || 25,
            mode: planMode ? 'plan' : 'auto',
            toolFilter,
            avatarUrl: agentAvatarUrl,
            graphId: graphId || null,
            // The speech model picked in the app's model settings; applied to transcribe_contact_recording.
            transcribeEngine: isEngine(transcribeEngine) ? transcribeEngine : null,
            activeHtmlNodeId: activeHtmlNodeId || null,
            agentId: agentId || null,
            authContext,
            version: AGENT_VERSION,
            versionNote: AGENT_VERSION_NOTE,
          })
        )

        return new Response(readable, {
          headers: {
            ...corsHeaders,
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
          },
        })
      }

      // GET /recordings — list the user's audio portfolio recordings.
      // Pure lookup; no LLM. Frontend (RecordingsPanel) calls this directly so
      // users can browse their recordings without going through the agent.
      // Reuses executeListRecordings via the executeTool dispatcher (per Lesson 21).
      // Query: userId (required), limit (optional, default 20), query (optional).
      if (pathname === '/recordings' && request.method === 'GET') {
        const userId = url.searchParams.get('userId') || ''
        const limit = Math.min(parseInt(url.searchParams.get('limit') || '20', 10) || 20, 200)
        const query = url.searchParams.get('query') || ''
        if (!userId) {
          return new Response(JSON.stringify({ error: 'userId query param is required' }), {
            status: 400, headers: corsHeaders,
          })
        }
        try {
          const result = await executeTool('list_recordings', { userId, limit, query }, env, {})
          return new Response(JSON.stringify(result), { headers: corsHeaders })
        } catch (err) {
          console.error('[/recordings] error', err)
          return new Response(JSON.stringify({ error: err?.message || 'list recordings failed' }), {
            status: 500, headers: corsHeaders,
          })
        }
      }

      // POST /analyze-session — produce a broad overview of one stored agent chat session.
      // Body: { sessionId, userId? }. userId resolved from auth headers if not in body.
      // No tools — analyzer is text-in / text-out via ANTHROPIC binding.
      if (pathname === '/analyze-session' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const { sessionId, userId: bodyUserId, authToken } = body
        const authContext = authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        // Identity from the caller's credential only, never body.userId (2026-11-23, as /chat).
        const effectiveUserId = authContext?.authenticated ? authContext.userId : null
        if (!effectiveUserId) {
          return new Response(JSON.stringify({
            error: 'Unauthorized — sign in, or send authToken (your emailVerificationToken).'
          }), { status: 401, headers: corsHeaders })
        }
        if (!effectiveUserId || !sessionId) {
          return new Response(JSON.stringify({ error: 'sessionId and userId are required' }), { status: 400, headers: corsHeaders })
        }
        try {
          const result = await analyzeSession({ sessionId, userId: effectiveUserId, env })
          return new Response(JSON.stringify(result), { headers: corsHeaders })
        } catch (err) {
          console.error('[/analyze-session] error', err)
          return new Response(JSON.stringify({ error: err?.message || 'analysis failed' }), { status: 500, headers: corsHeaders })
        }
      }

      // POST /analyze-session/chat — follow-up dialog about the previously analyzed session.
      // Body: { sessionId, history: [{role,content}], message, userId? }
      if (pathname === '/analyze-session/chat' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const { sessionId, history, message, userId: bodyUserId, authToken } = body
        const authContext = authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        // Identity from the caller's credential only, never body.userId (2026-11-23, as /chat).
        const effectiveUserId = authContext?.authenticated ? authContext.userId : null
        if (!effectiveUserId) {
          return new Response(JSON.stringify({
            error: 'Unauthorized — sign in, or send authToken (your emailVerificationToken).'
          }), { status: 401, headers: corsHeaders })
        }
        if (!effectiveUserId || !sessionId || !message) {
          return new Response(JSON.stringify({ error: 'sessionId, userId, and message are required' }), { status: 400, headers: corsHeaders })
        }
        try {
          const result = await analyzeSessionDialog({ sessionId, userId: effectiveUserId, history, message, env })
          return new Response(JSON.stringify(result), { headers: corsHeaders })
        } catch (err) {
          console.error('[/analyze-session/chat] error', err)
          return new Response(JSON.stringify({ error: err?.message || 'analysis dialog failed' }), { status: 500, headers: corsHeaders })
        }
      }

      // POST /meeting-graph — build a STRUCTURED meeting/podcast graph from a transcript that
      // lives in the user's BROWSER.
      //
      // Transcription runs on the user's device and the text is deliberately never sent to the
      // main agent (it is stripped from history — input tokens dominate cost). But this subagent
      // has to READ the transcript to extract themes, decisions and quotes, so unlike
      // save_transcript_to_graph it cannot be satisfied by a pure browser-side write. This
      // endpoint is the seam: the browser posts its stored copy straight here, the subagent
      // consumes it, and the main agent's context never carries the transcript at all.
      // Body: { transcript, recordingName?, playUrl?, targetLanguage?, metaArea?, userId?, authToken? }
      if (pathname === '/meeting-graph' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const { transcript, recordingName, playUrl, targetLanguage, metaArea, userId: bodyUserId, authToken } = body
        const authContext = authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        // Identity from the caller's credential only, never body.userId (2026-11-23, as /chat).
        const effectiveUserId = authContext?.authenticated ? authContext.userId : null
        if (!effectiveUserId) {
          return new Response(JSON.stringify({
            error: 'Unauthorized — sign in, or send authToken (your emailVerificationToken).'
          }), { status: 401, headers: corsHeaders })
        }
        if (!effectiveUserId) {
          return new Response(JSON.stringify({ error: 'userId is required' }), { status: 400, headers: corsHeaders })
        }
        if (typeof transcript !== 'string' || !transcript.trim()) {
          return new Response(JSON.stringify({ error: 'transcript is required' }), { status: 400, headers: corsHeaders })
        }
        try {
          const result = await runMeetingGraphSubagent(
            { transcript, recordingName, playUrl, targetLanguage, metaArea, userId: effectiveUserId },
            env,
            () => {},
          )
          return new Response(JSON.stringify(result), { headers: corsHeaders })
        } catch (err) {
          console.error('[/meeting-graph] error', err)
          return new Response(JSON.stringify({ error: err?.message || 'meeting graph failed' }), { status: 500, headers: corsHeaders })
        }
      }

      // GET /api/usage - Usage & cost dashboard data
      if (pathname === '/api/usage' && request.method === 'GET') {
        const params = url.searchParams
        const days = Math.min(parseInt(params.get('days') || '30', 10), 90)
        const userId = params.get('userId')

        if (!env.STATS_DB) {
          return new Response(JSON.stringify({ error: 'Stats DB not configured' }), { status: 503, headers: corsHeaders })
        }

        const since = new Date(Date.now() - days * 86400_000).toISOString()

        // Totals
        const totals = await env.STATS_DB.prepare(
          `SELECT
            COUNT(*) AS sessions,
            SUM(input_tokens) AS input_tokens,
            SUM(output_tokens) AS output_tokens,
            SUM(cost_usd) AS cost_usd,
            SUM(turns) AS turns,
            AVG(duration_ms) AS avg_duration_ms,
            SUM(fast_path) AS fast_path_sessions
           FROM sessions WHERE started_at >= ? ${userId ? 'AND user_id = ?' : ''}`
        ).bind(...(userId ? [since, userId] : [since])).first()

        // By model
        const byModel = await env.STATS_DB.prepare(
          `SELECT model,
            COUNT(*) AS sessions,
            SUM(input_tokens) AS input_tokens,
            SUM(output_tokens) AS output_tokens,
            SUM(cost_usd) AS cost_usd
           FROM sessions WHERE started_at >= ? ${userId ? 'AND user_id = ?' : ''}
           GROUP BY model ORDER BY cost_usd DESC`
        ).bind(...(userId ? [since, userId] : [since])).all()

        // Daily cost (last N days)
        const dailyCost = await env.STATS_DB.prepare(
          `SELECT substr(started_at, 1, 10) AS day,
            COUNT(*) AS sessions,
            SUM(cost_usd) AS cost_usd,
            SUM(input_tokens) AS input_tokens,
            SUM(output_tokens) AS output_tokens
           FROM sessions WHERE started_at >= ? ${userId ? 'AND user_id = ?' : ''}
           GROUP BY day ORDER BY day ASC`
        ).bind(...(userId ? [since, userId] : [since])).all()

        // Per-day model breakdown (for drill-down)
        const dailyByModel = await env.STATS_DB.prepare(
          `SELECT substr(started_at, 1, 10) AS day, model,
            COUNT(*) AS sessions,
            SUM(cost_usd) AS cost_usd
           FROM sessions WHERE started_at >= ? ${userId ? 'AND user_id = ?' : ''}
           GROUP BY day, model ORDER BY day ASC, cost_usd DESC`
        ).bind(...(userId ? [since, userId] : [since])).all()

        // Top tool calls
        const topTools = await env.STATS_DB.prepare(
          `SELECT tool_name, COUNT(*) AS calls, SUM(CASE WHEN success=1 THEN 1 ELSE 0 END) AS successes
           FROM session_tools WHERE occurred_at >= ?
           GROUP BY tool_name ORDER BY calls DESC LIMIT 20`
        ).bind(since).all()

        // Recent sessions (last 20)
        const recent = await env.STATS_DB.prepare(
          `SELECT id, user_id, started_at, model, turns, input_tokens, output_tokens,
            cost_usd, success, duration_ms, agent_id, max_turns_reached
           FROM sessions WHERE started_at >= ? ${userId ? 'AND user_id = ?' : ''}
           ORDER BY started_at DESC LIMIT 20`
        ).bind(...(userId ? [since, userId] : [since])).all()

        return new Response(JSON.stringify({
          period: { days, since },
          totals,
          byModel: byModel.results || [],
          dailyCost: dailyCost.results || [],
          dailyByModel: dailyByModel.results || [],
          topTools: topTools.results || [],
          recentSessions: recent.results || [],
        }), { headers: corsHeaders })
      }

      // GET /api/cf-billing - Fetch real neuron usage from Cloudflare GraphQL Analytics API
      if (pathname === '/api/cf-billing' && request.method === 'GET') {
        const cfToken = env.CF_API_TOKEN
        const cfAccount = env.CF_ACCOUNT_ID
        if (!cfToken || !cfAccount) {
          return new Response(JSON.stringify({ error: 'CF_API_TOKEN or CF_ACCOUNT_ID not configured' }), { status: 503, headers: corsHeaders })
        }
        const days = Math.min(parseInt(url.searchParams.get('days') || '7', 10), 30)
        const dateFrom = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10)
        const dateTo = new Date().toISOString().slice(0, 10)

        const query = `{
          viewer {
            accounts(filter: { accountTag: "${cfAccount}" }) {
              aiInferenceAdaptiveGroups(
                filter: { date_geq: "${dateFrom}", date_leq: "${dateTo}" }
                limit: 1000
              ) {
                sum { totalNeurons totalInputTokens totalOutputTokens }
                dimensions { modelId date }
              }
            }
          }
        }`

        const cfRes = await fetch('https://api.cloudflare.com/client/v4/graphql', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${cfToken}`,
          },
          body: JSON.stringify({ query }),
        })

        if (!cfRes.ok) {
          const errText = await cfRes.text()
          return new Response(JSON.stringify({ error: `Cloudflare API error: ${cfRes.status}`, detail: errText }), { status: 502, headers: corsHeaders })
        }

        const cfData = await cfRes.json()
        if (cfData.errors) {
          return new Response(JSON.stringify({ error: 'CF GraphQL error', detail: cfData.errors }), { status: 502, headers: corsHeaders })
        }
        const groups = cfData?.data?.viewer?.accounts?.[0]?.aiInferenceAdaptiveGroups || []

        // Aggregate by model
        const byModel = {}
        let totalNeurons = 0
        let totalInputTokens = 0
        let totalOutputTokens = 0
        for (const g of groups) {
          const modelId = g.dimensions?.modelId || 'unknown'
          const neurons = g.sum?.totalNeurons || 0
          const inTok = g.sum?.totalInputTokens || 0
          const outTok = g.sum?.totalOutputTokens || 0
          if (!byModel[modelId]) byModel[modelId] = { modelId, neurons: 0, inputTokens: 0, outputTokens: 0, days: {} }
          byModel[modelId].neurons += neurons
          byModel[modelId].inputTokens += inTok
          byModel[modelId].outputTokens += outTok
          const day = g.dimensions?.date
          if (day) byModel[modelId].days[day] = (byModel[modelId].days[day] || 0) + neurons
          totalNeurons += neurons
          totalInputTokens += inTok
          totalOutputTokens += outTok
        }

        // Neurons pricing: 10,000 free per day, then $0.011 per 1,000 neurons
        // We can't precisely split free vs paid per model, so show raw neurons + cost estimate
        const FREE_NEURONS_PER_DAY = 10_000
        const totalFreeNeurons = FREE_NEURONS_PER_DAY * days
        const billableNeurons = Math.max(0, totalNeurons - totalFreeNeurons)
        const estimatedCostUsd = (billableNeurons / 1_000) * 0.011

        const byModelArr = Object.values(byModel)
          .sort((a, b) => b.neurons - a.neurons)
          .map(m => ({ ...m, days: Object.entries(m.days).map(([date, neurons]) => ({ date, neurons })).sort((a, b) => a.date.localeCompare(b.date)) }))

        return new Response(JSON.stringify({
          period: { days, dateFrom, dateTo },
          totalNeurons,
          totalInputTokens,
          totalOutputTokens,
          freeNeurons: Math.min(totalNeurons, totalFreeNeurons),
          billableNeurons,
          estimatedCostUsd,
          byModel: byModelArr,
        }), { headers: corsHeaders })
      }

      // POST /upload-image - Upload base64 image to photos API, return imgix URL
      if (pathname === '/upload-image' && request.method === 'POST') {
        const body = await request.json()
        const { base64, mediaType, filename } = body
        // Optional: photos-worker /upload adds the image to this album (and makes the album when new).
        const album = typeof body.album === 'string' ? body.album.trim().slice(0, 80) : ''

        if (!base64) {
          return new Response(JSON.stringify({ error: 'base64 is required' }), {
            status: 400, headers: corsHeaders
          })
        }

        // Identity comes from the caller's own credential, never from body.userId.
        //
        // This route used to read `userId` out of the body, look the email up in D1, and post
        // the bytes to photos-worker anonymously. That stopped working when 151aea6 in
        // vegvisr-frontend (2026-09-27) closed the last anonymous write, and every upload here
        // has returned 401 since. The fix is the caller's emailVerificationToken — and taking it
        // from a body field would have meant anyone could upload as anyone by naming their
        // userId, so it is read from the request instead.
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), {
            status: 401, headers: corsHeaders
          })
        }

        // Convert base64 to binary and build FormData
        const binaryData = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
        const blob = new Blob([binaryData], { type: mediaType || 'image/png' })
        const uploadName = filename || `agent-upload-${Date.now()}.${(mediaType || 'image/png').split('/')[1] || 'png'}`

        const formData = new FormData()
        formData.append('file', blob, uploadName)
        if (album) formData.append('album', album)

        // Use service binding (avoids 522 worker-to-worker via public URL)
        let uploadRes = await env.PHOTOS_WORKER.fetch('https://photos-api.vegvisr.org/upload', {
          method: 'POST',
          headers: { 'X-API-Token': callerAuth.token },
          body: formData
        })
        // Album names are shared by all users and owned by whoever made them: 403 means another
        // person owns this name. The image is then saved without an album rather than refused.
        let albumUsed = album
        if (album && uploadRes.status === 403) {
          const plain = new FormData()
          plain.append('file', blob, uploadName)
          uploadRes = await env.PHOTOS_WORKER.fetch('https://photos-api.vegvisr.org/upload', {
            method: 'POST',
            headers: { 'X-API-Token': callerAuth.token },
            body: plain
          })
          albumUsed = ''
        }

        if (!uploadRes.ok) {
          const errText = await uploadRes.text()
          return new Response(JSON.stringify({ error: `Upload failed: ${errText}` }), {
            status: uploadRes.status, headers: corsHeaders
          })
        }

        const uploadData = await uploadRes.json()
        // photos-worker returns { urls: [...], keys: [...] } or { key, r2Key }
        const key = uploadData.keys?.[0] || uploadData.key || uploadData.r2Key || uploadName
        const url = uploadData.urls?.[0] || `https://vegvisr.imgix.net/${key}`

        return new Response(JSON.stringify({ key, url, ...(albumUsed ? { album: albumUsed } : {}) }), { headers: corsHeaders })
      }

      // POST /analyze - Direct semantic analysis (no agent loop)
      if (pathname === '/analyze' && request.method === 'POST') {
        const body = await request.json()
        const { graphId, nodeId } = body

        if (!graphId) {
          return new Response(JSON.stringify({ error: 'graphId is required' }), {
            status: 400, headers: corsHeaders
          })
        }

        try {
          let result
          if (nodeId) {
            result = await executeAnalyzeNode({ graphId, nodeId, analysisType: 'all', store: false, userId: 'viewer' }, env)
          } else {
            result = await executeAnalyzeGraph({ graphId, store: false, userId: 'viewer' }, env)
          }
          return new Response(JSON.stringify(result), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message }), {
            status: 500, headers: corsHeaders
          })
        }
      }

      // POST /enhance-text — AI-enhance a text selection from the visual html-node editor
      // (no agent, no tools, single Claude call). See executeEnhanceText in tool-executors.js.
      if (pathname === '/enhance-text' && request.method === 'POST') {
        const body = await request.json()
        try {
          const result = await executeEnhanceText(body, env)
          return new Response(JSON.stringify(result), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message }), {
            status: 400, headers: corsHeaders
          })
        }
      }

      // GET /layout?contractId=xxx - Get saved node layout
      if (pathname === '/layout' && request.method === 'GET') {
        const contractId = url.searchParams.get('contractId')
        if (!contractId) {
          return new Response(JSON.stringify({ error: 'contractId required' }), {
            status: 400, headers: corsHeaders
          })
        }
        const row = await env.DB.prepare(
          'SELECT layout FROM agent_contracts WHERE id = ?1'
        ).bind(contractId).first()
        return new Response(JSON.stringify({
          contractId,
          layout: row?.layout ? JSON.parse(row.layout) : null
        }), { headers: corsHeaders })
      }

      // PUT /layout - Save node layout positions
      if (pathname === '/layout' && request.method === 'PUT') {
        const body = await request.json()
        const { contractId, layout } = body
        if (!contractId || !layout) {
          return new Response(JSON.stringify({ error: 'contractId and layout required' }), {
            status: 400, headers: corsHeaders
          })
        }
        await env.DB.prepare(
          'UPDATE agent_contracts SET layout = ?1, updated_at = datetime(\'now\') WHERE id = ?2'
        ).bind(JSON.stringify(layout), contractId).run()
        return new Response(JSON.stringify({
          contractId, saved: true
        }), { headers: corsHeaders })
      }

      // POST /build-html-page — Create html-node directly (no agent needed)
      if (pathname === '/build-html-page' && request.method === 'POST') {
        const body = await request.json()
        const { graphId, title, userId } = body

        if (!graphId || !title || !userId) {
          return new Response(JSON.stringify({ error: 'graphId, title, and userId required' }), {
            status: 400, headers: corsHeaders
          })
        }

        try {
          const result = await executeCreateHtmlFromTemplate({
            graphId,
            title,
            templateId: body.templateId || DEFAULT_TEMPLATE_ID,
            description: body.description || '',
            footerText: body.footerText || '',
            sections: body.sections || [],
            headerImage: body.headerImage || null,
          }, env)

          return new Response(JSON.stringify(result), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message }), {
            status: 500, headers: corsHeaders
          })
        }
      }

      // POST /automation/build — Turn a plain-language description into an automation spec
      // (steps + edges) via a one-shot Claude call. Authors only; does NOT run anything.
      // Body: { prompt, userId, tools:[{name,description}] }.
      if (pathname === '/automation/build' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const { prompt, tools } = body
        if (!prompt || typeof prompt !== 'string') {
          return new Response(JSON.stringify({ error: 'prompt required' }), {
            status: 400, headers: corsHeaders
          })
        }
        try {
          const authContext = body.authToken
            ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
            : await resolveAuthorizedCaller(request, env)
          // Identity from the caller's credential only (2026-11-06) — see /automation/run.
          const effectiveUserId = authContext?.authenticated ? authContext.userId : null
          if (!effectiveUserId) {
            return new Response(JSON.stringify({ error: 'Unauthorized — sign in to build an automation.' }), {
              status: 401, headers: corsHeaders
            })
          }
          const callerEmail = authContext.email || null
          const spec = await buildAutomationSpec({ prompt, tools, userId: effectiveUserId, callerEmail, env })
          return new Response(JSON.stringify(spec), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message }), {
            status: 500, headers: corsHeaders
          })
        }
      }

      // POST /automation/run — Execute an automation graph (Phase 1: synchronous, run-now).
      // Body: { graphId, dryRun=true, userId, inputs }. dryRun simulates action steps (no side
      // effects). `inputs` is the run-parameter map resolved as {{input.<key>}} inside step
      // configs; unsupplied keys fall back to the defaults declared on the Start step.
      // Appends an 'automation-run' node to the same graph as run history.
      // POST /admin/set-user-role — the only way to re-rank an existing user.
      if (pathname === '/admin/set-user-role' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        if (!body.email || !body.role) {
          return new Response(JSON.stringify({ error: 'email and role are required' }), { status: 400, headers: corsHeaders })
        }
        let result
        try {
          result = await executeTool('admin_set_user_role', {
            email: body.email,
            role: body.role,
            userId: callerAuth.userId,
          }, env, {})
        } catch (e) {
          return new Response(JSON.stringify({ error: e.message }), { status: 403, headers: corsHeaders })
        }
        return new Response(JSON.stringify(result), {
          status: result?.success === false ? 400 : 200,
          headers: corsHeaders
        })
      }

      // POST /admin/register-user — create or complete a user record.
      //
      // Same reason as /publish/html-node: the MCP server needs this, and a second copy of
      // executeAdminRegisterUser would drift from the original. That function already gets the
      // hard parts right — Superadmin gate, idempotent on email (an existing row is completed,
      // never overwritten, and keeps its token and role), and it deliberately does NOT return
      // emailVerificationToken because a tool result is sent to the model provider and shown in
      // chat. None of that is re-derived here.
      if (pathname === '/admin/register-user' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }

        const body = await request.json().catch(() => ({}))
        if (!body.email) {
          return new Response(JSON.stringify({ error: 'email is required' }), { status: 400, headers: corsHeaders })
        }

        // userId is the VERIFIED caller, never a body field: executeAdminRegisterUser resolves the
        // Superadmin check from it, so taking it from the request body would let anyone who can
        // reach this route name a Superadmin and create accounts.
        let result
        try {
          result = await executeTool('admin_register_user', {
            email: body.email,
            name: body.name,
            phone: body.phone,
            address: body.address,
            street: body.street,
            postal_code: body.postal_code,
            place: body.place,
            city: body.city,
            country: body.country,
            role: body.role,
            group_tags: body.group_tags,
            userId: callerAuth.userId,
          }, env, {})
        } catch (e) {
          return new Response(JSON.stringify({ error: e.message }), { status: 403, headers: corsHeaders })
        }

        return new Response(JSON.stringify(result), {
          status: result?.success === false ? 400 : 200,
          headers: corsHeaders
        })
      }

      // POST /contacts/list and POST /contacts/search — the caller's OWN ContactHub contacts.
      //
      // The MCP server's list_contacts / search_contacts reach these, so the per-user table
      // lookup (resolveContactTableIds) and the SQL search stay in one place — the same
      // executors the Agent-Builder chat uses. The table is resolved from the VERIFIED caller,
      // never a body field, so nobody can read another person's address book by naming them.
      //
      // The reply is a lean projection: identity and reachability fields only. Notes, photo and
      // the interaction history search_contacts embeds for the chat are left out — they are not
      // needed to register someone, and they would put more of other people's lives into a
      // model's context than the question asked for.
      if ((pathname === '/contacts/list' || pathname === '/contacts/search') && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const limit = Math.min(Math.max(Number(body.limit) || 50, 1), 200)
        const parseList = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : [] } catch { return [] } }
        const lean = (c) => {
          const addr = parseList(c.addresses)[0] || null
          return {
            id: c._id || c.id,
            name: c.full_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || null,
            emails: parseList(c.emails).map(e => e?.value).filter(Boolean),
            phones: parseList(c.phones).map(p => p?.value).filter(Boolean),
            labels: parseList(c.labels),
            organization: c.organization || null,
            address: addr ? { street: addr.street || null, postalCode: addr.postalCode || null, city: addr.city || null, country: addr.country || null } : null,
            // When the row was written to the address book — what "how many did I get in October?" counts.
            createdAt: c._created_at || null,
          }
        }
        const requestedWorld = typeof body.world === 'string' && body.world.trim() ? body.world.trim().toLowerCase() : null
        const who = { email: callerAuth.email || '', role: '' }
        try {
          if (pathname === '/contacts/list') {
            if (requestedWorld) {
              const wr = await listWorldContacts(env, who, {
                world: requestedWorld, label: body.label || undefined, limit, offset: Number(body.offset) || 0,
                createdFrom: body.createdFrom || undefined, createdTo: body.createdTo || undefined,
              })
              return new Response(JSON.stringify({ success: true, world: wr.world, contacts: wr.contacts, returned: wr.contacts.length, total: wr.total }), { headers: corsHeaders })
            }
            try {
              const r = await executeTool('list_contacts', {
                userId: callerAuth.userId, label: body.label || undefined, limit, offset: Number(body.offset) || 0,
                createdFrom: body.createdFrom || undefined, createdTo: body.createdTo || undefined,
              }, env, {})
              const contacts = (Array.isArray(r?.contacts) ? r.contacts : []).map(lean)
              return new Response(JSON.stringify({ success: true, contacts, returned: contacts.length, total: Number(r?.total) || contacts.length }), { headers: corsHeaders })
            } catch (e) {
              if (/contact|table/i.test(e.message) && !/^Not a date/.test(e.message)) {
                const wr = await listWorldContacts(env, who, {
                  label: body.label || undefined, limit, offset: Number(body.offset) || 0,
                  createdFrom: body.createdFrom || undefined, createdTo: body.createdTo || undefined,
                })
                if (wr) {
                  return new Response(JSON.stringify({ success: true, world: wr.world, contacts: wr.contacts, returned: wr.contacts.length, total: wr.total }), { headers: corsHeaders })
                }
              }
              throw e
            }
          }
          if (!String(body.query || '').trim()) {
            return new Response(JSON.stringify({ error: 'query is required' }), { status: 400, headers: corsHeaders })
          }
          if (requestedWorld) {
            const wr = await searchWorldContacts(env, who, { world: requestedWorld, query: String(body.query), limit })
            return new Response(JSON.stringify({ success: true, world: wr.world, contacts: wr.contacts, returned: wr.contacts.length, total: wr.total }), { headers: corsHeaders })
          }
          try {
            const r = await executeTool('search_contacts', { userId: callerAuth.userId, query: String(body.query), limit }, env, {})
            const contacts = (Array.isArray(r?.contacts) ? r.contacts : []).map(lean)
            return new Response(JSON.stringify({ success: true, contacts, returned: contacts.length, total: Number(r?.total) || contacts.length }), { headers: corsHeaders })
          } catch (e) {
            if (/contact|table/i.test(e.message)) {
              const wr = await searchWorldContacts(env, who, { query: String(body.query), limit })
              if (wr) {
                return new Response(JSON.stringify({ success: true, world: wr.world, contacts: wr.contacts, returned: wr.contacts.length, total: wr.total }), { headers: corsHeaders })
              }
            }
            throw e
          }
        } catch (e) {
          // No contacts table for this user is an empty address book, not a server fault.
          // A date the caller typed wrong is the caller's to fix.
          const status = e.status || (/^Not a date/.test(e.message) ? 400 : /contact|table/i.test(e.message) ? 404 : 500)
          return new Response(JSON.stringify({ error: e.message }), { status, headers: corsHeaders })
        }
      }

      // POST /contacts/create — add one person to the caller's OWN ContactHub address book.
      //
      // The MCP server's create_contact reaches this, so the table lookup and the duplicate
      // refusal stay in the one executor the Agent-Builder chat also uses. Whose book is written
      // is decided by the verified caller, never a body field. Only the fields below are passed.
      if (pathname === '/contacts/create' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const pick = (k) => (typeof body[k] === 'string' && body[k].trim() ? body[k].trim() : undefined)
        const requestedWorld = pick('world')?.toLowerCase() || null
        const who = { email: callerAuth.email || '', role: '' }
        const createArgs = {
          name: pick('name'), email: pick('email'), phone: pick('phone'),
          company: pick('company'), job_title: pick('job_title'),
          labels: pick('labels'), notes: pick('notes'),
        }
        try {
          if (requestedWorld) {
            const wr = await createWorldContact(env, who, { world: requestedWorld, ...createArgs })
            const status = wr?.duplicate ? 409 : 200
            return new Response(JSON.stringify(wr), { status, headers: corsHeaders })
          }
          try {
            const r = await executeTool('create_contact', { userId: callerAuth.userId, ...createArgs }, env, {})
            const status = r?.duplicate ? 409 : 200
            return new Response(JSON.stringify(r), { status, headers: corsHeaders })
          } catch (e) {
            if (/contacts table/i.test(e.message)) {
              const wr = await createWorldContact(env, who, createArgs)
              if (wr) {
                const status = wr?.duplicate ? 409 : 200
                return new Response(JSON.stringify(wr), { status, headers: corsHeaders })
              }
            }
            throw e
          }
        } catch (e) {
          const status = e.status || (/requires name, email, and phone/.test(e.message) ? 400
            : /contacts table/i.test(e.message) ? 404 : 500)
          return new Response(JSON.stringify({ success: false, error: e.message }), { status, headers: corsHeaders })
        }
      }

      // POST /contacts/labels — add, remove, set, rename, or delete labels on the caller's OWN
      // ContactHub contacts (personal Drizzle table or their World's contacts database).
      if (pathname === '/contacts/labels' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const pick = (k) => (typeof body[k] === 'string' && body[k].trim() ? body[k].trim() : undefined)
        const requestedWorld = pick('world')?.toLowerCase() || null
        const who = { email: callerAuth.email || '', role: '' }
        const labelArgs = {
          action: pick('action'),
          contactId: pick('contactId'),
          contactIds: Array.isArray(body.contactIds) ? body.contactIds : undefined,
          label: pick('label'),
          labels: Array.isArray(body.labels) || typeof body.labels === 'string' ? body.labels : undefined,
          fromLabel: pick('fromLabel'),
          toLabel: pick('toLabel'),
        }
        try {
          if (requestedWorld) {
            const wr = await mutateWorldContactLabels(env, who, { world: requestedWorld, ...labelArgs })
            return new Response(JSON.stringify(wr), { headers: corsHeaders })
          }
          try {
            const r = await executeTool('update_contact_labels', { userId: callerAuth.userId, ...labelArgs }, env, {})
            return new Response(JSON.stringify(r), { headers: corsHeaders })
          } catch (e) {
            if (/contacts table/i.test(e.message)) {
              const wr = await mutateWorldContactLabels(env, who, labelArgs)
              if (wr) return new Response(JSON.stringify(wr), { headers: corsHeaders })
            }
            throw e
          }
        } catch (e) {
          const status = e.status || (/contacts table/i.test(e.message) ? 404 : 500)
          return new Response(JSON.stringify({ success: false, error: e.message }), { status, headers: corsHeaders })
        }
      }

      // POST /contacts/logs, /contacts/recordings, /contacts/transcribe — a contact's interaction
      // history, the recordings among it, and server-side transcription of one of them.
      //
      // The MCP server's get_contact_logs / list_recordings / transcribe_contact_recording reach
      // these, so they run the same executors the Agent-Builder chat uses. Whose tables are read
      // or written is decided by the verified caller (userId), never a body field.
      const contactsReadRoute = { '/contacts/logs': 'get_contact_logs', '/contacts/recordings': 'list_recordings', '/contacts/transcribe': 'transcribe_contact_recording' }[pathname]
      if (contactsReadRoute && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const str = (k) => (typeof body[k] === 'string' && body[k].trim() ? body[k].trim() : undefined)
        const input = { userId: callerAuth.userId }
        // portfolioOnly (2026-12-05): the MCP caller holds no contacts:read, so neither tool may
        // read ContactHub — list_recordings lists the audio portfolio alone and
        // transcribe_contact_recording takes a portfolio recording with no contact and no note.
        if (body.portfolioOnly === true && contactsReadRoute !== 'get_contact_logs') input.portfolioOnly = true
        if (contactsReadRoute === 'get_contact_logs') {
          input.contactId = str('contactId')
          input.limit = Math.min(Math.max(Number(body.limit) || 50, 1), 200)
          if (!input.contactId) return new Response(JSON.stringify({ success: false, error: 'contactId is required' }), { status: 400, headers: corsHeaders })
        } else if (contactsReadRoute === 'list_recordings') {
          input.query = str('query')
          input.limit = Math.min(Math.max(Number(body.limit) || 20, 1), 200)
        } else {
          input.recordingId = str('recordingId')
          input.graphId = str('graphId')
          input.language = str('language')
          input.world = str('world')
          // vegr.ai's MCP tool (2026-12-02): pay only with the caller's own OpenAI key, never the platform's.
          if (body.requireUserKey === true) input.requireUserKey = true
          // The speech model (2026-12-06): openai (whisper-1) | gpt-transcribe | cloudflare. Anything else is the default.
          if (isEngine(body.engine)) input.engine = body.engine
          if (!input.recordingId) return new Response(JSON.stringify({ success: false, error: 'recordingId is required' }), { status: 400, headers: corsHeaders })
        }
        try {
          const r = await executeTool(contactsReadRoute, input, env, {})
          return new Response(JSON.stringify({ success: true, ...r }), { headers: corsHeaders })
        } catch (e) {
          const status = /No interaction|No recording|has no recording|contact_logs table|contacts table/i.test(e.message) ? 404
            : e.code === 'no_key' ? 403
            : /takes at most/.test(e.message) ? 400
            : /required/.test(e.message) ? 400 : 502
          return new Response(JSON.stringify({ success: false, error: e.message }), { status, headers: corsHeaders })
        }
      }

      // POST /realtime/transcribe — server-side transcription of ONE of the caller's own
      // Vegvisr Realtime recordings (MP4/M4A up to 1 GB via streaming HTTP Range audio extraction,
      // or WebM up to 80 MB). Reached by the MCP server's realtime_transcribe_recording tool.
      // Ownership is verified through realtime-worker using the caller's own token.
      if (pathname === '/realtime/transcribe' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const str = (k) => (typeof body[k] === 'string' && body[k].trim() ? body[k].trim() : undefined)
        const rawEngine = body.engine === 'azure-realtime' ? 'azure-eu-transcribe' : body.engine
        const input = {
          key: str('key'),
          language: str('language'),
          graphId: str('graphId'),
          world: str('world'),
          saveToGraph: body.saveToGraph === true,
          force: body.force === true,
          requireUserKey: body.requireUserKey === true,
          ...(isEngine(rawEngine) ? { engine: rawEngine } : {}),
        }
        if (!input.key) {
          return new Response(JSON.stringify({ success: false, error: 'key is required' }), { status: 400, headers: corsHeaders })
        }
        try {
          const r = await transcribeRealtimeRecording(env, callerAuth, input)
          return new Response(JSON.stringify(r), { headers: corsHeaders })
        } catch (e) {
          const status = e.status
            || (e.code === 'no_key' ? 403
              : /No recording with key/i.test(e.message) ? 404
              : /takes at most|required|not been synced|must be the recording/i.test(e.message) ? 400
              : 502)
          return new Response(JSON.stringify({ success: false, error: e.message }), { status, headers: corsHeaders })
        }
      }

      // POST /contacts/recordings/import — copy an audio file from an https URL into the caller's
      // audio portfolio (2026-11-15).
      //
      // The MCP server's import_recording_from_url reaches this. The work is in recording-import.js,
      // shared with dropbox_to_portfolio in /converse; whose portfolio is written is decided by the
      // verified caller.
      if (pathname === '/contacts/recordings/import' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const r = await importRecordingFromUrl(env, { userId: callerAuth.userId, email: callerAuth.email, url: body.url, name: body.name, tags: body.tags })
        if (!r.ok) return new Response(JSON.stringify({ success: false, error: r.error }), { status: r.status || 400, headers: corsHeaders })
        return new Response(JSON.stringify({ success: true, recordingId: r.recordingId, name: r.name, fileName: r.fileName }), { headers: corsHeaders })
      }

      // POST /contacts/recordings/import-dropbox — copy an audio file from the caller's connected
      // Dropbox into their audio portfolio (2026-12-08, for MCP & VEGR Flows).
      if (pathname === '/contacts/recordings/import-dropbox' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const r = await dropboxToPortfolio(env, { userId: callerAuth.userId, email: callerAuth.email }, body)
        if (!r.success) return new Response(JSON.stringify({ success: false, error: r.error }), { status: 400, headers: corsHeaders })
        return new Response(JSON.stringify(r), { headers: corsHeaders })
      }

      // POST /contacts/notes/add — save a note on one contact (a contact_log row of type 'Note').
      //
      // The MCP server's add_contact_note reaches this. Whose book is written is decided by the
      // verified caller; the contact must exist in that book and its name comes from the row.
      if (pathname === '/contacts/notes/add' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        try {
          const r = await executeTool('add_contact_note', {
            userId: callerAuth.userId,
            contactId: typeof body.contactId === 'string' ? body.contactId.trim() : undefined,
            note: typeof body.note === 'string' ? body.note : undefined,
          }, env, {})
          return new Response(JSON.stringify(r), { headers: corsHeaders })
        } catch (e) {
          const status = /No contact with id|contacts table|contact_logs table/i.test(e.message) ? 404
            : /required|must be at most/.test(e.message) ? 400 : 502
          return new Response(JSON.stringify({ success: false, error: e.message }), { status, headers: corsHeaders })
        }
      }

      // POST /contacts/recordings/meeting — a meeting recorded in the VEGR.AI chat (2026-11-27).
      // Body: the raw audio. Query: ext (webm|m4a|mp4|ogg|wav), durationSec, title. Saved on the
      // caller's OWN contact (created from the profile when missing) as a 'Meeting' interaction
      // with the recording, and in the audio portfolio; the answer carries the recordingId for
      // transcribe_contact_recording. Whose book is written comes from the verified caller only.
      if (pathname === '/contacts/recordings/meeting' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const MAX = 80 * 1024 * 1024
        const declared = Number(request.headers.get('content-length')) || 0
        if (declared > MAX) {
          return new Response(JSON.stringify({ success: false, error: `The recording is ${(declared / 1048576).toFixed(1)} MB; at most 80 MB. Nothing was saved.` }), { status: 413, headers: corsHeaders })
        }
        const bytes = new Uint8Array(await request.arrayBuffer())
        if (bytes.byteLength > MAX) {
          return new Response(JSON.stringify({ success: false, error: 'The recording is over 80 MB. Nothing was saved.' }), { status: 413, headers: corsHeaders })
        }
        const q = url.searchParams
        try {
          const r = await executeTool('save_meeting_recording', {
            userId: callerAuth.userId,
            email: callerAuth.email,
            rawBytes: bytes,
            ext: q.get('ext') || '',
            durationSec: Number(q.get('durationSec')) || 0,
            title: q.get('title') || '',
          }, env, {})
          return new Response(JSON.stringify(r), { headers: corsHeaders })
        } catch (e) {
          const status = /empty|no phone|required|contacts table|contact_logs table/i.test(e.message) ? 400 : 502
          return new Response(JSON.stringify({ success: false, error: e.message }), { status, headers: corsHeaders })
        }
      }

      // POST /contacts/report/{set,preview,send} — ContactHub meeting reports → Enkel endring CMS.
      //
      // The MCP server's set_meeting_report / preview_meeting_report / send_meeting_report reach
      // these. Whose book is used comes from the verified caller; the CMS allowlist
      // (COACHING_REPORT_SENDERS) is checked on the verified e-mail inside the executors, never on
      // a body field. Only the fields below are passed through.
      const reportRoute = { '/contacts/report/set': 'set_meeting_report', '/contacts/report/preview': 'preview_meeting_report', '/contacts/report/send': 'send_meeting_report' }[pathname]
      if (reportRoute && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        // callerToken is forwarded to coaching-report-worker, which checks it and its own allowlist too.
        const input = { userId: callerAuth.userId, email: callerAuth.email, callerToken: callerAuth.token, contactId: typeof body.contactId === 'string' ? body.contactId.trim() : undefined }
        if (reportRoute === 'set_meeting_report') {
          input.meetingQuality = body.meetingQuality
          input.meetingDate = body.meetingDate
          input.criticalNote = body.criticalNote
        }
        if (reportRoute === 'send_meeting_report') input.coachingId = body.coachingId
        try {
          const r = await executeTool(reportRoute, input, env, {})
          return new Response(JSON.stringify(r), { headers: corsHeaders })
        } catch (e) {
          const status = e.code === 'FORBIDDEN' ? 403
            : /No contact with id|contacts table/i.test(e.message) ? 404
            : /required|must be|Give at least|Nothing was sent|Nothing was saved/.test(e.message) ? 400 : 502
          return new Response(JSON.stringify({ success: false, error: e.message }), { status, headers: corsHeaders })
        }
      }

      // POST /publish/html-node — publish one html-node to a live host.
      //
      // Exists so the MCP server on knowledge.vegvisr.org can publish WITHOUT a second copy of
      // the publish logic. executePublishHtmlNode is ~250 lines of hard-won rules — the
      // wrong-host guard, the dead-backend probe, gate and version-pill persistence, which of
      // the two proxies signs the token, the read-back verification — and every one of those
      // came from a real failure. A parallel implementation in another worker would drift from
      // them one bug at a time, so there is exactly one implementation and this is the door to it.
      //
      // Auth is the caller's own credential (X-API-Token, or the cookie/bearer). The executor
      // still applies its own Superadmin gate on top; this route does not widen it.
      if (pathname === '/publish/html-node' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }

        const body = await request.json().catch(() => ({}))
        const { graphId, nodeId, host } = body
        if (!graphId || !nodeId || !host) {
          return new Response(JSON.stringify({ error: 'graphId, nodeId and host are required' }), {
            status: 400, headers: corsHeaders
          })
        }

        // force is deliberately NOT forwarded. The wrong-host guard — publish is refused when
        // the host does not match the node's own references — is the whole reason a remote model
        // is allowed to call this at all, so it must not be overridable from here.
        const authContext = await resolveAuthorizedCallerWithCredentials({ authToken: callerAuth.token }, env)
        const result = await executeTool('publish_html_node', {
          graphId,
          nodeId,
          host,
          ...(body.path ? { path: body.path } : {}),
          ...(body.pathMode ? { pathMode: body.pathMode } : {}),
          overwrite: body.overwrite !== false,
          ...(typeof body.version_pill === 'boolean' ? { version_pill: body.version_pill } : {}),
          userId: callerAuth.userId,
          authContext,
        }, env, {})

        return new Response(JSON.stringify(result), {
          status: result?.success === false ? 400 : 200,
          headers: corsHeaders
        })
      }

      // POST /world/create-subdomain — attach a subdomain to a World's brand proxy (for MCP server).
      // Auth is the caller's own credential; executeCreateSubdomain enforces Superadmin or World Founder.
      if (pathname === '/world/create-subdomain' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const subdomain = String(body.subdomain || '').trim().toLowerCase()
        const root_domain = String(body.root_domain || body.rootDomain || '').trim().toLowerCase()
        if (!subdomain || !root_domain) {
          return new Response(JSON.stringify({ error: 'subdomain and root_domain are required' }), {
            status: 400, headers: corsHeaders,
          })
        }
        const authContext = await resolveAuthorizedCallerWithCredentials({ authToken: callerAuth.token }, env)
        const result = await executeTool('create_subdomain', {
          subdomain,
          root_domain,
          userId: callerAuth.userId,
          authContext,
        }, env, {})
        return new Response(JSON.stringify(result), {
          status: result?.success === false ? 400 : 200,
          headers: corsHeaders,
        })
      }

      // POST /component/option — set one listed option of a served component on a live page and
      // republish it (set_component_option, architect 2026-12-06).
      //
      // The door the MCP server on knowledge.vegvisr.org uses, like /publish/html-node above: the
      // caller's own credential, one implementation. WHO may is decided by the executor from the
      // signed-in user — a Superadmin, or the founder of the World the host belongs to — and WHAT
      // may be set by component-options.js. userId comes from the credential, never from the body.
      // POST /component/options — the read half: what is on the page and what it is set to.
      if (pathname === '/component/options' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ success: false, error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        let result
        try {
          result = await executeTool('get_component_options', { host: body.host, userId: callerAuth.userId || callerAuth.email }, env, {})
        } catch (e) {
          result = { success: false, error: e.message || String(e) }
        }
        return new Response(JSON.stringify(result), { status: result?.success === false ? 400 : 200, headers: corsHeaders })
      }

      if (pathname === '/component/option' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ success: false, error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const authContext = await resolveAuthorizedCallerWithCredentials({ authToken: callerAuth.token }, env)
        let result
        try {
          result = await executeTool('set_component_option', {
            host: body.host,
            component: body.component,
            option: body.option,
            value: body.value,
            ...(body.instance !== undefined ? { instance: body.instance } : {}),
            ...(body.dryRun === true ? { dryRun: true } : {}),
            userId: callerAuth.userId || callerAuth.email,
            authContext,
          }, env, {})
        } catch (e) {
          result = { success: false, error: e.message || String(e) }
        }
        return new Response(JSON.stringify(result), {
          status: result?.success === false ? 400 : 200,
          headers: corsHeaders
        })
      }

      // VEmotion composition tools, for the MCP server (dev-worker) — 2026-10-19.
      //
      // Same shape as /publish/html-node: the caller's own credential, the executors untouched.
      // The MCP server forwards here instead of keeping a second copy, so checkVemotionComposition
      // (the gate that refuses blank-canvas compositions) and the meta merge on update stay ONE
      // implementation. Only these tools are reachable; anything else is refused.
      if (pathname === '/vemotion/tool' && request.method === 'POST') {
        const VEMOTION_MCP_TOOLS = new Set([
          'vemotion_list_compositions',
          'vemotion_get_composition',
          'vemotion_save_composition',
          'get_vemotion_reference',
          'vemotion_refit_composition', // 2026-10-19: reformat for Reels/Square from Claude via MCP
          // 2026-10-19: discover / check — read-only, the vocabulary and libraries as data
          'get_vemotion_catalog',
          'list_vemotion_library',
          'get_vemotion_library_item',
          'check_vemotion_composition',
          // 2026-10-19: the Add Layer tabs' media — images (albums, stock, import, generate), video
          // clips, audio recordings, and the facts a layer needs about a file
          'album_list',
          'get_album_images',
          'search_unsplash',
          'search_pexels',
          'photos_upload_from_url',
          'generate_image',
          'vemotion_list_videos',
          'vemotion_import_video',
          'vemotion_list_audio',
          'get_vemotion_media_info',
          'vemotion_set_drawing_pace', // 2026-10-19: the server does the timing arithmetic
          'search_album_images', // 2026-10-19: find photos by their tags
          'tag_album_images',
        ])
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const tool = String(body.tool || '')
        if (!VEMOTION_MCP_TOOLS.has(tool)) {
          return new Response(JSON.stringify({ error: `Not a VEmotion tool reachable here: ${tool || '(none)'}` }), { status: 400, headers: corsHeaders })
        }
        const input = body.input && typeof body.input === 'object' && !Array.isArray(body.input) ? body.input : {}
        // Identity comes from the credential only; whatever the input says about it is dropped.
        delete input.authToken
        delete input.authContext
        delete input.userId
        delete input.userEmail
        try {
          const result = await executeTool(tool, { ...input, authToken: callerAuth.token, userId: callerAuth.userId, ...(callerAuth.email ? { userEmail: callerAuth.email } : {}) }, env, {})
          return new Response(JSON.stringify({ success: true, result }), { headers: corsHeaders })
        } catch (e) {
          return new Response(JSON.stringify({ success: false, error: e.message }), { status: 400, headers: corsHeaders })
        }
      }

      // Set a World's email template / brand / signature, for a caller outside this app.
      //
      // Built 2026-10-03 so the MCP server has one implementation to reach rather than a fourth
      // copy of the node shape. Exactly the shape /publish/html-node established: the caller's
      // own credential, the executor's own gate (Superadmin or that World's founder) untouched,
      // and nothing widened here. The executor also decides ownership of the graph from
      // world_founders, so a remote caller cannot end up owning a World they do not run.
      if (pathname === '/email/world-template' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }

        const body = await request.json().catch(() => ({}))
        if (!body.domain) {
          return new Response(JSON.stringify({ error: 'domain is required' }), { status: 400, headers: corsHeaders })
        }

        const result = await executeTool('set_world_email_template', {
          domain: body.domain,
          ...(body.purpose ? { purpose: body.purpose } : {}),
          ...(body.language ? { language: body.language } : {}),
          ...(body.subject ? { subject: body.subject } : {}),
          ...(body.body ? { body: body.body } : {}),
          ...(body.brand ? { brand: body.brand } : {}),
          ...(body.signature ? { signature: body.signature } : {}),
          userId: callerAuth.userId,
        }, env, {}).catch((e) => ({ success: false, error: e.message }))

        return new Response(JSON.stringify(result), {
          status: result?.success === false ? 400 : 200,
          headers: corsHeaders
        })
      }

      // Read, preview and remove a World's email templates, for the MCP server. Same shape as
      // /email/world-template above: the caller's own credential, the executor's own gate.
      const WORLD_EMAIL_READ_ROUTES = {
        '/email/world-templates': 'get_world_email_templates',
        '/email/world-template/preview': 'preview_world_email_template',
        '/email/world-template/remove': 'remove_world_email_template',
      }
      if (WORLD_EMAIL_READ_ROUTES[pathname] && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        if (!body.domain) {
          return new Response(JSON.stringify({ success: false, error: 'domain is required' }), { status: 400, headers: corsHeaders })
        }
        const result = await executeTool(WORLD_EMAIL_READ_ROUTES[pathname], {
          domain: body.domain,
          ...(body.purpose ? { purpose: body.purpose } : {}),
          ...(body.language ? { language: body.language } : {}),
          userId: callerAuth.userId,
        }, env, {}).catch((e) => ({ success: false, error: e.message }))
        const status = result?.success === false ? (/Only a Superadmin/.test(result.error || '') ? 403 : 400) : 200
        return new Response(JSON.stringify(result), { status, headers: corsHeaders })
      }

      // World member roles, for the MCP server (2026-11-03). Same door as the e-mail template
      // routes above: identity from the caller's own credential only, the executor's own gate
      // (Superadmin or that World's founder) untouched, nothing widened here.
      const WORLD_ROLE_ROUTES = {
        '/world/member-roles': 'list_world_member_roles',
        '/world/member-roles/set': 'set_world_member_roles',
      }
      if (WORLD_ROLE_ROUTES[pathname] && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ success: false, error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        if (!body.domain) {
          return new Response(JSON.stringify({ success: false, error: 'domain is required' }), { status: 400, headers: corsHeaders })
        }
        const result = await executeTool(WORLD_ROLE_ROUTES[pathname], {
          domain: body.domain,
          ...(body.email ? { email: body.email } : {}),
          ...(body.roles !== undefined ? { roles: body.roles } : {}),
          ...(body.mode ? { mode: body.mode } : {}),
          userId: callerAuth.userId,
        }, env, {}).catch((e) => ({ success: false, error: e.message }))
        const status = result?.success === false ? (/Only a Superadmin/.test(result.error || '') ? 403 : 400) : 200
        return new Response(JSON.stringify(result), { status, headers: corsHeaders })
      }

      // Store a mailbox password without a model in the loop.
      //
      // The reason this route exists is L154: on 2026-10-04 the same job was handed to the chat,
      // the model picked set_email_password on name similarity, and it destroyed a World's sender.
      // A credential write should not depend on a model choosing correctly between two similar
      // names. Same shape as /publish/html-node — the caller's own credential, the executor's own
      // gate untouched.
      if (pathname === '/email/mailbox-password' && request.method === 'POST') {
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const body = await request.json().catch(() => ({}))
        const result = await executeTool('set_mailbox_password', {
          mailboxAddress: body.mailboxAddress,
          password: body.password,
          imapHost: body.imapHost,
          ...(body.imapPort ? { imapPort: body.imapPort } : {}),
          ...(body.targetEmail ? { targetEmail: body.targetEmail } : {}),
          userId: callerAuth.userId,
        }, env, {}).catch((e) => ({ success: false, error: e.message }))

        return new Response(JSON.stringify(result), {
          status: result?.success === false ? 400 : 200,
          headers: corsHeaders
        })
      }

      if (pathname === '/automation/run' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const { graphId } = body
        const dryRun = body.dryRun !== false // default true (safe)

        if (!graphId) {
          return new Response(JSON.stringify({ error: 'graphId required' }), {
            status: 400, headers: corsHeaders
          })
        }

        try {
          const authContext = body.authToken
            ? await resolveAuthorizedCallerWithCredentials({ authToken: body.authToken }, env)
            : await resolveAuthorizedCaller(request, env)
          // Identity from the caller's credential only (2026-11-06). The old fallback to
          // body.userId / body.callerEmail let an unauthenticated caller run an automation as
          // any user and pick who a "me" notification goes to.
          const effectiveUserId = authContext?.authenticated ? authContext.userId : null
          if (!effectiveUserId) {
            return new Response(JSON.stringify({ error: 'Unauthorized — sign in to run an automation.' }), {
              status: 401, headers: corsHeaders
            })
          }
          // Caller's email — used to default a "me"/empty notify recipient.
          const callerEmail = authContext.email || null

          // Load the automation graph.
          const graphRes = await env.KG_WORKER.fetch(
            `https://knowledge-graph-worker/getknowgraph?id=${encodeURIComponent(graphId)}`
          )
          const graph = await graphRes.json()
          if (!graphRes.ok) {
            return new Response(JSON.stringify({ error: graph.error || `Failed to load graph (${graphRes.status})` }), {
              status: 404, headers: corsHeaders
            })
          }

          // OpenAPI/registry tools need an operationMap; built-ins ignore it.
          let operationMap = {}
          try { operationMap = (await loadOpenAPITools(env)).operationMap } catch { /* built-ins still work */ }

          // Single-step "Test" path: run just one step, for real. No history node.
          if (body.stepId) {
            const single = await runSingleStep(graph, body.stepId, {
              userId: effectiveUserId, authContext, env, operationMap, callerEmail,
              inputs: body.inputs || null,
            })
            return new Response(JSON.stringify(single), {
              status: single.step ? 200 : 404, headers: corsHeaders
            })
          }

          const run = await runAutomation(graph, {
            dryRun,
            userId: effectiveUserId,
            authContext,
            env,
            operationMap,
            callerEmail,
            inputs: body.inputs || null,
          })

          // Append a run-history node (does not rewrite the graph, so canvas steps are untouched).
          const runNodeId = `run_${Date.now()}`
          const runLabel = `Run ${dryRun ? '(dry)' : ''} — ${run.summary.errors ? 'errors' : 'ok'}`.trim()
          const usedInputs = run.inputs && Object.keys(run.inputs).length ? run.inputs : null
          const runInfo = [
            `**Automation run** ${dryRun ? '(dry-run)' : '(live)'}`,
            `Steps: ${run.summary.total} · executed ${run.summary.executed} · simulated ${run.summary.simulated} · errors ${run.summary.errors}`,
            ...(usedInputs
              ? ['', `Parameters: ${Object.entries(usedInputs).map(([k, v]) => `${k}=${String(v).slice(0, 80)}`).join(' · ')}`]
              : []),
            '',
            ...run.steps.map((s) => `- [${s.status}] ${s.label}: ${s.detail}`),
          ].join('\n')
          try {
            await env.KG_WORKER.fetch('https://knowledge-graph-worker/addNode', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                graphId,
                node: {
                  id: runNodeId,
                  label: runLabel,
                  type: 'automation-run',
                  info: runInfo,
                  visible: true,
                  position: { x: 0, y: 0 },
                  metadata: {
                    kind: 'automation-run',
                    dryRun,
                    ranAt: new Date().toISOString(),
                    ranBy: effectiveUserId,
                    summary: run.summary,
                    steps: run.steps,
                    ...(usedInputs ? { inputs: usedInputs } : {}),
                  },
                },
              }),
            })
          } catch (e) {
            // History is best-effort; the run result still returns.
            console.error('Failed to append run-history node:', e)
          }

          return new Response(JSON.stringify({ ...run, graphId, runNodeId }), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message }), {
            status: 500, headers: corsHeaders
          })
        }
      }

      // GET /template-version — Return current template version(s)
      if (pathname === '/template-version' && request.method === 'GET') {
        const templateId = url.searchParams.get('templateId')
        if (templateId) {
          return new Response(JSON.stringify({
            templateId,
            version: getTemplateVersion(templateId),
          }), { headers: corsHeaders })
        }
        return new Response(JSON.stringify({
          version: getTemplateVersion(DEFAULT_TEMPLATE_ID),
          templates: listTemplates(),
        }), { headers: corsHeaders })
      }

      // GET /templates — List all available templates
      if (pathname === '/templates' && request.method === 'GET') {
        return new Response(JSON.stringify({
          templates: listTemplates(),
        }), { headers: corsHeaders })
      }

      // POST /upgrade-html-node — Upgrade existing html-node to latest template
      // POST /publish — publish an html-node to a live host directly from the Agent-Builder UI.
      // Thin wrapper over the vetted publish_html_node tool (wrong-host guard, dead-URL probe,
      // host-recording all preserved). Body: { graphId, nodeId, host, force?, authToken }.
      if (pathname === '/publish' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const { graphId, nodeId, host, force, authToken, gate, gateRole, gateAppName, gateLogo, gateLang, gateRegisterMode, version_pill } = body
        if (!graphId || !nodeId || !host) {
          return new Response(JSON.stringify({ success: false, error: 'graphId, nodeId and host are required' }), {
            status: 400, headers: corsHeaders
          })
        }
        const authContext = authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        const result = await executeTool('publish_html_node', {
          graphId, nodeId, host, force: force === true,
          // gate omitted → publish_html_node reuses the gate stored for this host.
          ...(typeof gate === 'boolean' ? { gate, gateRole, gateAppName, gateLogo, gateLang, gateRegisterMode } : {}),
          // version_pill omitted → publish_html_node reuses the pill setting stored for this host.
          ...(typeof version_pill === 'boolean' ? { version_pill } : {}),
          authContext, userId: authContext?.authenticated ? authContext.userId : null,
        }, env)
        return new Response(JSON.stringify(result), {
          status: result.success ? 200 : 400, headers: corsHeaders
        })
      }

      // POST /save-component — register/update a Component Registry entry from a build artefact.
      // Thin wrapper over the vetted save_component tool. Exists because a graph-js component is
      // tens of thousands of characters: pushing that through a chat tool-call argument is the
      // escaping hazard the graph-js delivery mode exists to remove (two `Invalid regular
      // expression` failures, 2026-08-19), and save_component's fromUrl escape hatch cannot
      // bootstrap a component that is not served yet. An HTTP body carries the source verbatim.
      // Body: { name, impl, schema?, verify?, delivery?, kind?, authToken }.
      if (pathname === '/save-component' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const { name, impl, schema, verify, delivery, kind, overwrite, description, authToken } = body
        if (!name || !impl) {
          return new Response(JSON.stringify({ success: false, error: 'name and impl are required' }), {
            status: 400, headers: corsHeaders
          })
        }
        const authContext = authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        // overwrite must ride along: a served graph-js component is load-bearing, so the tool
        // refuses to replace an existing verified one without it. Dropping the flag here made a
        // legitimate update look like a failure while the old bytes kept serving.
        const result = await executeTool(kind === 'layout' ? 'save_layout' : 'save_component', {
          name, impl, schema, verify, delivery, description, overwrite: overwrite === true,
          authContext, userId: authContext?.authenticated ? authContext.userId : null,
        }, env)
        return new Response(JSON.stringify(result), {
          status: result.success === false ? 400 : 200, headers: corsHeaders
        })
      }

      // POST /create-subdomain — provision a host (CNAME + route -> brand-worker) from the UI, so a
      // never-published node can go live in one flow. Thin wrapper over the create_subdomain tool.
      // Body: { subdomain, root_domain, zone_id?, authToken }.
      if (pathname === '/create-subdomain' && request.method === 'POST') {
        const body = await request.json().catch(() => ({}))
        const { subdomain, root_domain, zone_id, authToken } = body
        if (!subdomain || !root_domain) {
          return new Response(JSON.stringify({ success: false, error: 'subdomain and root_domain are required' }), {
            status: 400, headers: corsHeaders
          })
        }
        const authContext = authToken
          ? await resolveAuthorizedCallerWithCredentials({ authToken }, env)
          : await resolveAuthorizedCaller(request, env)
        const result = await executeTool('create_subdomain', {
          subdomain, root_domain, zone_id,
          authContext, userId: authContext?.authenticated ? authContext.userId : null,
        }, env)
        return new Response(JSON.stringify(result), {
          status: result.success ? 200 : 400, headers: corsHeaders
        })
      }

      if (pathname === '/upgrade-html-node' && request.method === 'POST') {
        const body = await request.json()
        const { graphId, nodeId } = body

        if (!graphId || !nodeId) {
          return new Response(JSON.stringify({ error: 'graphId and nodeId required' }), {
            status: 400, headers: corsHeaders
          })
        }

        try {
          const getRes = await env.KG_WORKER.fetch(
            `https://knowledge-graph-worker/getknowgraph?id=${encodeURIComponent(graphId)}`
          )
          if (!getRes.ok) throw new Error(`Graph not found (${graphId}, status ${getRes.status})`)
          const graphData = await getRes.json()

          if (!graphData.nodes || !Array.isArray(graphData.nodes)) {
            throw new Error(`Invalid graph data: nodes missing or not array (keys: ${Object.keys(graphData).join(',')})`)
          }

          const nodeIndex = graphData.nodes.findIndex(n => String(n.id) === String(nodeId))
          if (nodeIndex === -1) {
            const nodeIds = graphData.nodes.filter(n => n.type === 'html-node').map(n => n.id)
            throw new Error(`Node ${nodeId} not found in graph ${graphId}. Html-nodes: [${nodeIds.join(', ')}]`)
          }
          const oldNode = graphData.nodes[nodeIndex]
          if (oldNode.type !== 'html-node') throw new Error('Node is not an html-node')

          const oldHtml = oldNode.info || ''
          const titleMatch = oldHtml.match(/<title>([^<]*)<\/title>/)
          const descMatch = oldHtml.match(/<p\s+class="muted[^"]*"[^>]*>([^<]*)<\/p>/)
          const footerMatch = oldHtml.match(/footer-text[^>]*>([^<]*)</)
          const oldVersionMatch = oldHtml.match(/<meta\s+name="template-version"\s+content="([^"]+)"/)

          const title = titleMatch ? titleMatch[1] : oldNode.label || 'Untitled'
          const description = descMatch ? descMatch[1] : ''
          const footerText = footerMatch ? footerMatch[1] : ''
          const oldVersion = oldVersionMatch ? oldVersionMatch[1] : 'none'

          const templateId = extractTemplateId(oldHtml)
          const entry = getTemplate(templateId)

          const headerImgMatch = oldHtml.match(/class="header-image"[^>]*style="[^"]*url\('([^']+)'\)/)
          const headerImage = headerImgMatch ? headerImgMatch[1] : null

          const themeStyleMatch = oldHtml.match(/<style data-vegvisr-theme="[^"]*">[^<]*<\/style>/)
          const savedThemeStyle = themeStyleMatch ? themeStyleMatch[0] : null

          let newHtml = entry.template
          newHtml = newHtml.replaceAll('{{TITLE}}', title)
          newHtml = newHtml.replaceAll('{{DESCRIPTION}}', description)
          newHtml = newHtml.replaceAll('{{FOOTER_TEXT}}', footerText)
          newHtml = newHtml.replaceAll('{{GRAPH_ID_DEFAULT}}', graphId)
          newHtml = newHtml.replaceAll('{{NODE_ID}}', nodeId)

          if (savedThemeStyle) {
            newHtml = newHtml.replace('</head>', savedThemeStyle + '\n</head>')
          }

          if (headerImage) {
            newHtml = newHtml.replace(
              /class="header-image"[^>]*>/,
              `class="header-image" style="background-image:url('${headerImage}');background-size:cover;background-position:center;height:200px;">`
            )
          }

          const newVersion = getTemplateVersion(templateId)

          const currentRes = await env.KG_WORKER.fetch(
            `https://knowledge-graph-worker/getknowgraph?id=${encodeURIComponent(graphId)}`
          )
          const currentData = await currentRes.json()
          if (!currentRes.ok) {
            throw new Error(currentData.error || 'Failed to fetch current graph version')
          }

          const saveRes = await env.KG_WORKER.fetch('https://knowledge-graph-worker/patchNode', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              graphId,
              nodeId,
              fields: { info: newHtml },
              expectedVersion: Number(currentData?.metadata?.version || 0)
            })
          })

          if (!saveRes.ok) {
            const errData = await saveRes.text()
            throw new Error('Failed to save upgraded graph: ' + errData)
          }

          return new Response(JSON.stringify({
            success: true,
            nodeId,
            templateId,
            oldVersion,
            newVersion,
            title,
            htmlSize: newHtml.length,
            message: `Upgraded ${templateId} from v${oldVersion} to v${newVersion}`
          }), { headers: corsHeaders })
        } catch (err) {
          return new Response(JSON.stringify({ error: err.message }), {
            status: 500, headers: corsHeaders
          })
        }
      }

      // GET /tools — List all available tools (hardcoded + dynamic OpenAPI)
      if (pathname === '/tools' && request.method === 'GET') {
        let openAPITools = []
        try {
          const loaded = await loadOpenAPITools(env)
          openAPITools = loaded.tools
        } catch (err) {
          // ignore
        }
        const hardcodedNames = new Set(TOOL_DEFINITIONS.map(t => t.name))
        const dynamicTools = openAPITools.filter(t => !hardcodedNames.has(t.name))
        return new Response(JSON.stringify({
          hardcoded: TOOL_DEFINITIONS.map(t => ({ name: t.name, description: t.description })),
          dynamic: dynamicTools.map(t => ({ name: t.name, description: t.description })),
          total: TOOL_DEFINITIONS.length + dynamicTools.length,
        }), { headers: corsHeaders })
      }

      // GET /agents — List active agents (optionally filtered by owner email)
      if (pathname === '/agents' && request.method === 'GET') {
        const emailFilter = (url.searchParams.get('email') || '').trim().toLowerCase()
        const { results } = emailFilter
          ? await env.DB.prepare(
              `SELECT id, name, description, avatar_url, model, tools, is_active, created_by, metadata
               FROM agent_configs
               WHERE is_active = 1 AND LOWER(COALESCE(created_by, '')) = ?1
               ORDER BY name`
            ).bind(emailFilter).all()
          : await env.DB.prepare(
              `SELECT id, name, description, avatar_url, model, tools, is_active, created_by, metadata
               FROM agent_configs WHERE is_active = 1 ORDER BY name`
            ).all()
        return new Response(JSON.stringify({ agents: results || [] }), { headers: corsHeaders })
      }

      // POST /agents — Create a new agent
      if (pathname === '/agents' && request.method === 'POST') {
        const body = await request.json()
        const { name, description, system_prompt, model, max_tokens, temperature, tools, metadata, avatar_url, created_by } = body
        if (!name) {
          return new Response(JSON.stringify({ error: 'name is required' }), { status: 400, headers: corsHeaders })
        }
        const id = `agent_${crypto.randomUUID().slice(0, 8)}`
        await env.DB.prepare(
          `INSERT INTO agent_configs (id, name, description, system_prompt, model, max_tokens, temperature, tools, metadata, is_active, avatar_url, created_by)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?11)`
        ).bind(
          id,
          name,
          description || '',
          system_prompt || '',
          model || DEFAULT_MODEL,
          max_tokens || 4096,
          temperature ?? 0.3,
          JSON.stringify(tools || []),
          JSON.stringify(metadata || {}),
          avatar_url || null,
          created_by ? String(created_by).trim().toLowerCase() : null
        ).run()
        return new Response(JSON.stringify({ id, name, created: true }), { status: 201, headers: corsHeaders })
      }

      // GET /agent?id=xxx — Get single agent details
      if (pathname === '/agent' && request.method === 'GET') {
        const agentId = url.searchParams.get('id')
        if (!agentId) {
          return new Response(JSON.stringify({ error: 'id query param required' }), { status: 400, headers: corsHeaders })
        }
        const agent = await env.DB.prepare(
          'SELECT * FROM agent_configs WHERE id = ?1'
        ).bind(agentId).first()
        if (!agent) {
          return new Response(JSON.stringify({ error: 'Agent not found' }), { status: 404, headers: corsHeaders })
        }
        return new Response(JSON.stringify({ agent }), { headers: corsHeaders })
      }

      // PUT /agent — Update agent fields
      if (pathname === '/agent' && request.method === 'PUT') {
        const body = await request.json()
        const { id: agentId } = body
        if (!agentId) {
          return new Response(JSON.stringify({ error: 'id is required' }), { status: 400, headers: corsHeaders })
        }
        // Reject unknown / retired model names up-front. KNOWN_MODELS holds the
        // current stable set; anything else (including old -YYYYMMDD snapshots
        // Anthropic has retired) is blocked so we can't save broken configs.
        if (body.model !== undefined && body.model !== null && body.model !== '' && !KNOWN_MODELS.has(body.model)) {
          return new Response(JSON.stringify({
            error: `Unknown model: ${body.model}. Use one of: ${Array.from(KNOWN_MODELS).join(', ')}.`,
            allowedModels: Array.from(KNOWN_MODELS),
          }), { status: 400, headers: corsHeaders })
        }
        const allowedFields = ['name', 'description', 'system_prompt', 'model', 'max_tokens', 'temperature', 'avatar_url', 'is_active']
        const sets = []
        const values = []
        for (const key of allowedFields) {
          if (body[key] !== undefined) {
            sets.push(`${key} = ?`)
            values.push(body[key])
          }
        }
        if (body.tools !== undefined) { sets.push('tools = ?'); values.push(JSON.stringify(body.tools)) }
        if (body.metadata !== undefined) { sets.push('metadata = ?'); values.push(JSON.stringify(body.metadata)) }
        if (sets.length === 0) {
          return new Response(JSON.stringify({ error: 'No fields to update' }), { status: 400, headers: corsHeaders })
        }

        // Block name changes for registered chat bots. chat_bots.username is
        // derived from name; renaming would orphan every prior @mention in old
        // group messages (the literal text remains but no bot row matches it).
        // Once a bot, the name is locked. Other fields can still be edited.
        if (body.name !== undefined) {
          const current = await env.DB.prepare(
            'SELECT name, metadata FROM agent_configs WHERE id = ?'
          ).bind(agentId).first()
          if (current) {
            let currentMeta = {}
            try { currentMeta = current.metadata ? JSON.parse(current.metadata) : {} } catch { currentMeta = {} }
            const newName = String(body.name).trim()
            if (currentMeta.chatBotId && newName !== current.name) {
              return new Response(JSON.stringify({
                error: 'Cannot rename a registered chat bot. The bot username is derived from the name and renaming would break every prior @mention. Deactivate the bot and create a new agent if you need a different name.'
              }), { status: 400, headers: corsHeaders })
            }
          }
        }

        values.push(agentId)
        await env.DB.prepare(
          `UPDATE agent_configs SET ${sets.join(', ')} WHERE id = ?`
        ).bind(...values).run()

        // Sync chat_bots row when this agent is registered as a chat bot.
        // chat_bots is created on /register-agent-bot and that path was the only
        // point that ever copied agent fields across. Subsequent edits to the
        // agent never propagated, leaving the bot row stale. Sync here so any
        // edit to the agent's user-facing fields reaches the chat surface too.
        //
        // Field mapping:
        //   agent_configs.name              -> chat_bots.name
        //   agent_configs.avatar_url        -> chat_bots.avatar_url
        //   agent_configs.system_prompt     -> chat_bots.system_prompt
        //   agent_configs.model             -> chat_bots.model
        //   agent_configs.tools (JSON str)  -> chat_bots.tools (JSON str)
        //   agent_configs.temperature       -> chat_bots.temperature
        //   metadata.botGraphId             -> chat_bots.graph_id
        //
        // chat_bots.username is NOT synced — it stays at whatever
        // /register-agent-bot set on creation. Renames are blocked at the top of
        // this handler, so username never needs to follow name.
        //
        // NOT synced:
        //   chat_bots.max_turns — no equivalent in agent_configs (agent_configs
        //                         has max_tokens, a different concept). Stays at
        //                         whatever value /register-agent-bot set.
        try {
          const updatedAgent = await env.DB.prepare(
            `SELECT name, avatar_url, system_prompt, model, tools, temperature, metadata
             FROM agent_configs WHERE id = ?`
          ).bind(agentId).first()

          if (updatedAgent) {
            let meta = {}
            try { meta = updatedAgent.metadata ? JSON.parse(updatedAgent.metadata) : {} } catch { meta = {} }
            let chatBotId = meta.chatBotId

            // Fallback: agents created before chatBotId was tracked have an
            // empty metadata. Match by name to the most recent active bot row,
            // then self-heal by backfilling chatBotId so future edits take the
            // fast path.
            if (!chatBotId && updatedAgent.name) {
              const candidate = await env.CHAT_DB.prepare(
                `SELECT id FROM chat_bots WHERE name = ? AND is_active = 1 ORDER BY created_at DESC LIMIT 1`
              ).bind(updatedAgent.name).first()
              if (candidate) {
                chatBotId = candidate.id
                meta.chatBotId = chatBotId
                await env.DB.prepare('UPDATE agent_configs SET metadata = ? WHERE id = ?')
                  .bind(JSON.stringify(meta), agentId).run()
              }
            }

            if (chatBotId) {
              const graphId = meta.botGraphId ? (String(meta.botGraphId).trim() || null) : null

              await env.CHAT_DB.prepare(
                `UPDATE chat_bots
                 SET name = ?, avatar_url = ?, system_prompt = ?, model = ?,
                     tools = ?, temperature = ?, graph_id = ?, updated_at = ?
                 WHERE id = ?`
              ).bind(
                updatedAgent.name,
                updatedAgent.avatar_url || null,
                updatedAgent.system_prompt || '',
                updatedAgent.model || null,
                updatedAgent.tools || '[]',
                updatedAgent.temperature ?? null,
                graphId,
                Date.now(),
                chatBotId
              ).run()
            }
          }
        } catch (syncErr) {
          // Sync failure must not break the agent update itself — the agent_configs
          // write already succeeded. Log and move on; user can re-save to retry.
          console.error('chat_bots sync failed:', syncErr)
        }

        return new Response(JSON.stringify({ id: agentId, updated: true }), { headers: corsHeaders })
      }

      // DELETE /agent — Soft-delete agent (set is_active = 0)
      if (pathname === '/agent' && request.method === 'DELETE') {
        const body = await request.json()
        const { id: agentId } = body
        if (!agentId) {
          return new Response(JSON.stringify({ error: 'id is required' }), { status: 400, headers: corsHeaders })
        }
        await env.DB.prepare(
          'UPDATE agent_configs SET is_active = 0 WHERE id = ?1'
        ).bind(agentId).run()
        return new Response(JSON.stringify({ id: agentId, deleted: true }), { headers: corsHeaders })
      }

      // ── Chat Bot management proxies (via CHAT_WORKER) ──

      // Helper: resolve user profile for CHAT_WORKER auth
      async function resolveProfileForProxy(userId) {
        if (!userId) return null
        try {
          // Try by user_id first, then by email
          let row = await env.DB.prepare('SELECT user_id, email, phone FROM config WHERE user_id = ?').bind(userId).first()
          if (!row) row = await env.DB.prepare('SELECT user_id, email, phone FROM config WHERE email = ?').bind(userId).first()
          if (!row) {
            // Try smsgway profile API as fallback
            const profileRes = await fetch(`https://smsgway.vegvisr.org/api/auth/profile?userId=${encodeURIComponent(userId)}`)
            if (profileRes.ok) {
              const p = await profileRes.json()
              if (p.phone) return { user_id: p.user_id || userId, email: p.email || userId, phone: p.phone }
            }
            return null
          }
          return { user_id: row.user_id || userId, email: row.email || userId, phone: row.phone }
        } catch { return null }
      }

      // GET /chat-groups — list groups via CHAT_WORKER
      if (pathname === '/chat-groups' && request.method === 'GET') {
        const userId = url.searchParams.get('userId')
        const profile = userId ? await resolveProfileForProxy(userId) : null
        if (!profile) {
          return new Response(JSON.stringify({ error: 'Could not resolve user profile. Pass ?userId=<email>' }), { status: 400, headers: corsHeaders })
        }
        const qs = `user_id=${encodeURIComponent(profile.user_id)}&phone=${encodeURIComponent(profile.phone)}&email=${encodeURIComponent(profile.email)}`
        const res = await env.CHAT_WORKER.fetch(`https://group-chat-worker/groups?${qs}`)
        const data = await res.text()
        return new Response(data, { status: res.status, headers: corsHeaders })
      }

      // GET /agent-bot-groups?agentId=X — get groups where agent's bot is registered
      if (pathname === '/agent-bot-groups' && request.method === 'GET') {
        const agentId = url.searchParams.get('agentId')
        const userId = url.searchParams.get('userId')
        if (!agentId) return new Response(JSON.stringify({ error: 'agentId required' }), { status: 400, headers: corsHeaders })

        // Look up the agent's chat_bot_id from metadata
        const agent = await env.DB.prepare('SELECT metadata FROM agent_configs WHERE id = ?').bind(agentId).first()
        const meta = agent?.metadata ? JSON.parse(agent.metadata) : {}
        const chatBotId = meta.chatBotId

        if (!chatBotId) {
          // No bot registered yet — return empty
          return new Response(JSON.stringify({ groups: [] }), { headers: corsHeaders })
        }

        // Get bot details (includes groups) from CHAT_WORKER
        const profile = userId ? await resolveProfileForProxy(userId) : null
        if (!profile) {
          return new Response(JSON.stringify({ error: 'Could not resolve user profile. Pass ?userId=<email>' }), { status: 400, headers: corsHeaders })
        }
        const qs = `user_id=${encodeURIComponent(profile.user_id)}&phone=${encodeURIComponent(profile.phone)}&email=${encodeURIComponent(profile.email)}`
        const res = await env.CHAT_WORKER.fetch(`https://group-chat-worker/bots/${chatBotId}?${qs}`)
        const data = await res.json()
        if (!res.ok) {
          return new Response(JSON.stringify({ groups: [] }), { headers: corsHeaders })
        }
        const groups = (data.groups || []).map(g => ({ groupId: g.id, groupName: g.name }))
        return new Response(JSON.stringify({ groups }), { headers: corsHeaders })
      }

      // POST /register-agent-bot — create bot via CHAT_WORKER and add to group
      if (pathname === '/register-agent-bot' && request.method === 'POST') {
        const body = await request.json()
        const { agentId, groupId, botName, graphId, userId } = body
        if (!agentId) return new Response(JSON.stringify({ error: 'agentId required' }), { status: 400, headers: corsHeaders })

        const profile = userId ? await resolveProfileForProxy(userId) : null
        if (!profile) {
          return new Response(JSON.stringify({ error: 'Could not resolve user profile. Include userId in request.' }), { status: 400, headers: corsHeaders })
        }

        // Check if agent already has a bot
        const agent = await env.DB.prepare('SELECT metadata FROM agent_configs WHERE id = ?').bind(agentId).first()
        const meta = agent?.metadata ? JSON.parse(agent.metadata) : {}
        let chatBotId = meta.chatBotId

        if (!chatBotId) {
          // Create the bot via CHAT_WORKER
          const agentConfig = await env.DB.prepare('SELECT name, avatar_url FROM agent_configs WHERE id = ?').bind(agentId).first()
          const username = (botName || agentConfig?.name || 'agent').toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 30)

          const createRes = await env.CHAT_WORKER.fetch('https://group-chat-worker/bots', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              user_id: profile.user_id,
              phone: profile.phone,
              email: profile.email,
              name: botName || agentConfig?.name || 'Agent Bot',
              username,
              graph_id: graphId || undefined,
              avatar_url: agentConfig?.avatar_url || undefined,
              tools: [],
            })
          })
          const createData = await createRes.json()
          if (!createRes.ok) {
            return new Response(JSON.stringify({ error: createData.error || 'Failed to create bot' }), { status: 500, headers: corsHeaders })
          }
          chatBotId = createData.bot.id

          // Store chatBotId in agent metadata
          meta.chatBotId = chatBotId
          if (graphId) meta.botGraphId = graphId
          await env.DB.prepare('UPDATE agent_configs SET metadata = ? WHERE id = ?')
            .bind(JSON.stringify(meta), agentId).run()
        }

        // Add bot to group if groupId provided
        if (groupId) {
          const addRes = await env.CHAT_WORKER.fetch(`https://group-chat-worker/groups/${groupId}/bots`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              user_id: profile.user_id,
              phone: profile.phone,
              email: profile.email,
              bot_id: chatBotId,
            })
          })
          const addData = await addRes.json()
          if (!addRes.ok) {
            return new Response(JSON.stringify({ error: addData.error || 'Bot created but failed to add to group', chatBotId }), { status: 500, headers: corsHeaders })
          }
        }

        return new Response(JSON.stringify({ success: true, chatBotId, agentId, groupId }), { headers: corsHeaders })
      }

      // POST /unregister-agent-bot — remove bot from a group
      if (pathname === '/unregister-agent-bot' && request.method === 'POST') {
        const body = await request.json()
        const { agentId, groupId, userId } = body
        if (!agentId || !groupId) return new Response(JSON.stringify({ error: 'agentId and groupId required' }), { status: 400, headers: corsHeaders })

        const profile = userId ? await resolveProfileForProxy(userId) : null
        if (!profile) {
          return new Response(JSON.stringify({ error: 'Could not resolve user profile. Include userId in request.' }), { status: 400, headers: corsHeaders })
        }

        // Get chatBotId from agent metadata
        const agent = await env.DB.prepare('SELECT metadata FROM agent_configs WHERE id = ?').bind(agentId).first()
        const meta = agent?.metadata ? JSON.parse(agent.metadata) : {}
        const chatBotId = meta.chatBotId
        if (!chatBotId) {
          return new Response(JSON.stringify({ error: 'Agent has no registered bot' }), { status: 400, headers: corsHeaders })
        }

        const qs = `user_id=${encodeURIComponent(profile.user_id)}&phone=${encodeURIComponent(profile.phone)}&email=${encodeURIComponent(profile.email)}`
        const res = await env.CHAT_WORKER.fetch(`https://group-chat-worker/groups/${groupId}/bots/${chatBotId}?${qs}`, {
          method: 'DELETE'
        })
        const data = await res.json()
        if (!res.ok) {
          return new Response(JSON.stringify({ error: data.error || 'Failed to remove bot from group' }), { status: 500, headers: corsHeaders })
        }

        return new Response(JSON.stringify({ success: true, agentId, groupId, chatBotId }), { headers: corsHeaders })
      }

      // POST /bot-respond — Chatbot subagent: generate and post bot response
      if (pathname === '/bot-respond' && request.method === 'POST') {
        const body = await request.json()
        const { bot, group_id, group_name, trigger_message, recent_messages, placeholder_id } = body

        if (!bot || !group_id) {
          return new Response(JSON.stringify({ error: 'bot and group_id are required' }), {
            status: 400, headers: corsHeaders
          })
        }

        try {
          const result = await runChatbotSubagent(
            {
              bot,
              groupId: group_id,
              groupName: group_name || 'Unknown Group',
              triggerMessage: trigger_message,
              recentMessages: recent_messages || [],
            },
            env,
            executeTool
          )

          if (!result.success || !result.response) {
            return new Response(JSON.stringify({
              success: false,
              error: result.error || 'Bot generated no response',
              turns: result.turns,
            }), { status: 500, headers: corsHeaders })
          }

          // Post the bot's response back to the group via CHAT_WORKER. When a
          // placeholder_id is present, /bot-message finalizes the existing
          // 'bot_thinking' row in place instead of inserting a new one.
          if (env.CHAT_WORKER) {
            const postRes = await env.CHAT_WORKER.fetch('https://group-chat-worker/bot-message', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                bot_id: bot.id,
                group_id,
                body: result.response,
                placeholder_id: placeholder_id || undefined,
              }),
            })
            const postData = await postRes.json()
            if (!postRes.ok) {
              return new Response(JSON.stringify({
                success: false,
                error: postData.error || 'Failed to post bot message',
                response: result.response,
                turns: result.turns,
              }), { status: 500, headers: corsHeaders })
            }

            return new Response(JSON.stringify({
              success: true,
              message_id: postData.message?.id,
              bot_name: bot.name,
              bot_username: bot.username,
              response: result.response,
              turns: result.turns,
            }), { headers: corsHeaders })
          }

          // No CHAT_WORKER binding — return response for caller to post
          return new Response(JSON.stringify({
            success: true,
            response: result.response,
            turns: result.turns,
            bot_name: bot.name,
            note: 'CHAT_WORKER not bound — response not posted automatically',
          }), { headers: corsHeaders })
        } catch (err) {
          console.error('[bot-respond] Error:', err)
          return new Response(JSON.stringify({ error: err.message }), {
            status: 500, headers: corsHeaders
          })
        }
      }

      // GET /openapi.json - OpenAPI 3.0 specification
      if (pathname === '/openapi.json' && request.method === 'GET') {
        const spec = {
          openapi: '3.0.3',
          info: {
            title: 'Agent Worker API',
            version: '1.0.0',
            description: 'HTTP API for the Vegvisr Agent Worker — agent execution, streaming chat, image upload, semantic analysis, HTML building, template management, agent CRUD, chat-bot management, and health checks.',
          },
          servers: [{ url: '/' }],
          paths: {
            '/api/data-node/submit': {
              post: {
                summary: 'Submit a record to a data-node',
                description: 'Public form submission endpoint. Landing pages POST here to append records to data-nodes (no auth required).',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['graphId', 'nodeId', 'record'],
                    properties: {
                      graphId: { type: 'string' },
                      nodeId: { type: 'string' },
                      record: { type: 'object', description: 'Arbitrary key-value record to append' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Record saved', content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, recordId: { type: 'string' }, recordCount: { type: 'integer' } } } } } },
                  '400': { description: 'Missing required fields' },
                  '404': { description: 'Graph or data-node not found' },
                  '500': { description: 'Failed to save record' },
                },
              },
            },
            '/execute': {
              post: {
                summary: 'Execute an agent',
                description: 'Run a configured agent with a given task. Returns the agent execution result.',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['agentId', 'task', 'userId'],
                    properties: {
                      agentId: { type: 'string' },
                      task: { type: 'string' },
                      userId: { type: 'string' },
                      contractId: { type: 'string', description: 'Optional contract ID override' },
                      graphId: { type: 'string', description: 'Optional target graph ID (auto-generated if omitted)' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Agent execution result', content: { 'application/json': { schema: { type: 'object' } } } },
                  '400': { description: 'Missing required fields' },
                  '404': { description: 'Agent not found or inactive' },
                },
              },
            },
            '/chat': {
              post: {
                summary: 'Streaming conversational agent chat (SSE)',
                description: 'Send messages and receive a Server-Sent Events stream with agent responses and tool calls.',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['userId', 'messages'],
                    properties: {
                      userId: { type: 'string' },
                      messages: { type: 'array', items: { type: 'object', properties: { role: { type: 'string' }, content: { type: 'string' } } } },
                      graphId: { type: 'string' },
                      model: { type: 'string', description: 'Model ID override' },
                      maxTurns: { type: 'integer', description: 'Max agent turns (default 8)' },
                      agentId: { type: 'string', description: 'Load per-agent config (system prompt, tools, model)' },
                      activeHtmlNodeId: { type: 'string', description: 'Active HTML node context' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'SSE stream', content: { 'text/event-stream': { schema: { type: 'string' } } } },
                  '400': { description: 'Missing required fields' },
                },
              },
            },
            '/upload-image': {
              post: {
                summary: 'Upload a base64 image',
                description: 'Upload a base64-encoded image to the photos API and return an imgix URL.',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['userId', 'base64'],
                    properties: {
                      userId: { type: 'string' },
                      base64: { type: 'string', description: 'Base64-encoded image data' },
                      mediaType: { type: 'string', description: 'MIME type (default image/png)' },
                      filename: { type: 'string' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Upload result', content: { 'application/json': { schema: { type: 'object', properties: { key: { type: 'string' }, url: { type: 'string' } } } } } },
                  '400': { description: 'Missing required fields' },
                },
              },
            },
            '/analyze': {
              post: {
                summary: 'Direct semantic analysis',
                description: 'Run semantic analysis on a graph or a specific node (no agent loop).',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['graphId'],
                    properties: {
                      graphId: { type: 'string' },
                      nodeId: { type: 'string', description: 'If provided, analyze a single node; otherwise analyze the whole graph' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Analysis result', content: { 'application/json': { schema: { type: 'object' } } } },
                  '400': { description: 'Missing graphId' },
                  '500': { description: 'Analysis error' },
                },
              },
            },
            '/layout': {
              get: {
                summary: 'Get saved node layout',
                description: 'Retrieve saved node layout positions for an agent contract.',
                parameters: [
                  { name: 'contractId', in: 'query', required: true, schema: { type: 'string' } },
                ],
                responses: {
                  '200': { description: 'Layout data', content: { 'application/json': { schema: { type: 'object', properties: { contractId: { type: 'string' }, layout: { type: 'object', nullable: true } } } } } },
                  '400': { description: 'Missing contractId' },
                },
              },
              put: {
                summary: 'Save node layout positions',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['contractId', 'layout'],
                    properties: {
                      contractId: { type: 'string' },
                      layout: { type: 'object', description: 'Node position data' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Layout saved', content: { 'application/json': { schema: { type: 'object', properties: { contractId: { type: 'string' }, saved: { type: 'boolean' } } } } } },
                  '400': { description: 'Missing required fields' },
                },
              },
            },
            '/build-html-page': {
              post: {
                summary: 'Create an html-node directly (no agent needed)',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['graphId', 'title', 'userId'],
                    properties: {
                      graphId: { type: 'string' },
                      title: { type: 'string' },
                      userId: { type: 'string' },
                      templateId: { type: 'string', description: 'Template to use (uses default if omitted)' },
                      description: { type: 'string' },
                      footerText: { type: 'string' },
                      sections: { type: 'array', items: { type: 'object' } },
                      headerImage: { type: 'string', nullable: true },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'HTML node created', content: { 'application/json': { schema: { type: 'object' } } } },
                  '400': { description: 'Missing required fields' },
                  '500': { description: 'Creation error' },
                },
              },
            },
            '/template-version': {
              get: {
                summary: 'Get current template version(s)',
                parameters: [
                  { name: 'templateId', in: 'query', required: false, schema: { type: 'string' }, description: 'Specific template ID. If omitted, returns default template version and all template listings.' },
                ],
                responses: {
                  '200': { description: 'Template version info', content: { 'application/json': { schema: { type: 'object', properties: { templateId: { type: 'string' }, version: { type: 'string' }, templates: { type: 'array', items: { type: 'object' } } } } } } },
                },
              },
            },
            '/templates': {
              get: {
                summary: 'List all available templates',
                responses: {
                  '200': { description: 'Template list', content: { 'application/json': { schema: { type: 'object', properties: { templates: { type: 'array', items: { type: 'object' } } } } } } },
                },
              },
            },
            '/upgrade-html-node': {
              post: {
                summary: 'Upgrade existing html-node to latest template',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['graphId', 'nodeId'],
                    properties: {
                      graphId: { type: 'string' },
                      nodeId: { type: 'string' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Upgrade result', content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, nodeId: { type: 'string' }, templateId: { type: 'string' }, oldVersion: { type: 'string' }, newVersion: { type: 'string' }, title: { type: 'string' }, htmlSize: { type: 'integer' }, message: { type: 'string' } } } } } },
                  '500': { description: 'Upgrade error' },
                },
              },
            },
            '/tools': {
              get: {
                summary: 'List all available tools',
                description: 'Returns hardcoded tool definitions and dynamically loaded OpenAPI tools.',
                responses: {
                  '200': { description: 'Tool listing', content: { 'application/json': { schema: { type: 'object', properties: { hardcoded: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } } } }, dynamic: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } } } }, total: { type: 'integer' } } } } } },
                },
              },
            },
            '/agents': {
              get: {
                summary: 'List all active agents',
                responses: {
                  '200': { description: 'Agent list', content: { 'application/json': { schema: { type: 'object', properties: { agents: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, avatar_url: { type: 'string', nullable: true }, model: { type: 'string' }, tools: { type: 'string' }, is_active: { type: 'integer' } } } } } } } } },
                },
              },
              post: {
                summary: 'Create a new agent',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['name'],
                    properties: {
                      name: { type: 'string' },
                      description: { type: 'string' },
                      system_prompt: { type: 'string' },
                      model: { type: 'string', description: 'Default: claude-haiku-4-5-20251001' },
                      max_tokens: { type: 'integer', description: 'Default: 4096' },
                      temperature: { type: 'number', description: 'Default: 0.3' },
                      tools: { type: 'array', items: { type: 'string' } },
                      metadata: { type: 'object' },
                      avatar_url: { type: 'string', nullable: true },
                    },
                  } } },
                },
                responses: {
                  '201': { description: 'Agent created', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, created: { type: 'boolean' } } } } } },
                  '400': { description: 'Missing name' },
                },
              },
            },
            '/agent': {
              get: {
                summary: 'Get single agent details',
                parameters: [
                  { name: 'id', in: 'query', required: true, schema: { type: 'string' } },
                ],
                responses: {
                  '200': { description: 'Agent details', content: { 'application/json': { schema: { type: 'object', properties: { agent: { type: 'object' } } } } } },
                  '400': { description: 'Missing id' },
                  '404': { description: 'Agent not found' },
                },
              },
              put: {
                summary: 'Update agent fields',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['id'],
                    properties: {
                      id: { type: 'string' },
                      name: { type: 'string' },
                      description: { type: 'string' },
                      system_prompt: { type: 'string' },
                      model: { type: 'string' },
                      max_tokens: { type: 'integer' },
                      temperature: { type: 'number' },
                      avatar_url: { type: 'string' },
                      is_active: { type: 'integer' },
                      tools: { type: 'array', items: { type: 'string' } },
                      metadata: { type: 'object' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Agent updated', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' }, updated: { type: 'boolean' } } } } } },
                  '400': { description: 'Missing id or no fields' },
                },
              },
              delete: {
                summary: 'Soft-delete agent (set is_active = 0)',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['id'],
                    properties: {
                      id: { type: 'string' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Agent deleted', content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'string' }, deleted: { type: 'boolean' } } } } } },
                  '400': { description: 'Missing id' },
                },
              },
            },
            '/chat-groups': {
              get: {
                summary: 'List chat groups for a user',
                description: 'Proxy to CHAT_WORKER to list groups the user belongs to.',
                parameters: [
                  { name: 'userId', in: 'query', required: true, schema: { type: 'string' }, description: 'User email or ID' },
                ],
                responses: {
                  '200': { description: 'Group list from CHAT_WORKER' },
                  '400': { description: 'Could not resolve user profile' },
                },
              },
            },
            '/agent-bot-groups': {
              get: {
                summary: 'Get groups where agent bot is registered',
                parameters: [
                  { name: 'agentId', in: 'query', required: true, schema: { type: 'string' } },
                  { name: 'userId', in: 'query', required: true, schema: { type: 'string' } },
                ],
                responses: {
                  '200': { description: 'Group list', content: { 'application/json': { schema: { type: 'object', properties: { groups: { type: 'array', items: { type: 'object', properties: { groupId: { type: 'string' }, groupName: { type: 'string' } } } } } } } } },
                  '400': { description: 'Missing agentId or user profile' },
                },
              },
            },
            '/register-agent-bot': {
              post: {
                summary: 'Create bot via CHAT_WORKER and add to group',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['agentId'],
                    properties: {
                      agentId: { type: 'string' },
                      groupId: { type: 'string', description: 'Optional group to add bot to' },
                      botName: { type: 'string' },
                      graphId: { type: 'string' },
                      userId: { type: 'string' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Bot registered', content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, chatBotId: { type: 'string' }, agentId: { type: 'string' }, groupId: { type: 'string' } } } } } },
                  '400': { description: 'Missing agentId or user profile' },
                  '500': { description: 'Registration error' },
                },
              },
            },
            '/unregister-agent-bot': {
              post: {
                summary: 'Remove bot from a group',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['agentId', 'groupId'],
                    properties: {
                      agentId: { type: 'string' },
                      groupId: { type: 'string' },
                      userId: { type: 'string' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Bot removed from group', content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, agentId: { type: 'string' }, groupId: { type: 'string' }, chatBotId: { type: 'string' } } } } } },
                  '400': { description: 'Missing required fields or no bot registered' },
                  '500': { description: 'Removal error' },
                },
              },
            },
            '/bot-respond': {
              post: {
                summary: 'Generate and post bot response via chatbot subagent',
                requestBody: {
                  required: true,
                  content: { 'application/json': { schema: {
                    type: 'object',
                    required: ['bot', 'group_id'],
                    properties: {
                      bot: { type: 'object', description: 'Bot config (id, name, username, etc.)' },
                      group_id: { type: 'string' },
                      group_name: { type: 'string' },
                      trigger_message: { type: 'object', description: 'Message that triggered the bot' },
                      recent_messages: { type: 'array', items: { type: 'object' }, description: 'Recent conversation context' },
                    },
                  } } },
                },
                responses: {
                  '200': { description: 'Bot response generated and posted', content: { 'application/json': { schema: { type: 'object', properties: { success: { type: 'boolean' }, message_id: { type: 'string' }, bot_name: { type: 'string' }, bot_username: { type: 'string' }, response: { type: 'string' }, turns: { type: 'integer' } } } } } },
                  '400': { description: 'Missing bot or group_id' },
                  '500': { description: 'Bot response error' },
                },
              },
            },
            '/introspect': {
              get: {
                summary: 'Full agent self-knowledge and introspection',
                description: 'Returns the agent complete internal configuration: all workers (with live health), subagents (with system prompts, tools, models), tool definitions, databases, frontend apps, credentials, node types, and templates. All data read dynamically from graph_system_registry + live service bindings.',
                responses: {
                  '200': { description: 'Agent introspection data', content: { 'application/json': { schema: {
                    type: 'object',
                    properties: {
                      agent: { type: 'object', properties: { name: { type: 'string' }, version: { type: 'string' }, registrySource: { type: 'string' }, selfModifiable: { type: 'boolean' } } },
                      workers: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, binding: { type: 'string' }, domain: { type: 'string', nullable: true }, status: { type: 'string' }, endpointCount: { type: 'integer' } } } },
                      subagents: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, delegationTool: { type: 'string' }, model: { type: 'string' }, tools: { type: 'array', items: { type: 'string' } }, source: { type: 'string', enum: ['graph', 'code'] } } } },
                      tools: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, parameters: { type: 'array', items: { type: 'string' } } } } },
                      databases: { type: 'array', items: { type: 'object' } },
                      apps: { type: 'array', items: { type: 'object' } },
                      credentials: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, configured: { type: 'boolean' }, usedBy: { type: 'string' } } } },
                      summary: { type: 'object' },
                      message: { type: 'string' },
                    },
                  } } } },
                  '500': { description: 'Introspection failed' },
                },
              },
            },
            '/health': {
              get: {
                summary: 'Health check',
                responses: {
                  '200': { description: 'Worker is healthy', content: { 'application/json': { schema: { type: 'object', properties: { status: { type: 'string' }, worker: { type: 'string' }, timestamp: { type: 'string', format: 'date-time' } } } } } },
                },
              },
            },
            '/openapi.json': {
              get: {
                summary: 'OpenAPI 3.0 specification',
                responses: {
                  '200': { description: 'This OpenAPI spec', content: { 'application/json': { schema: { type: 'object' } } } },
                },
              },
            },
          },
        }
        return new Response(JSON.stringify(spec, null, 2), { headers: corsHeaders })
      }

      // GET /introspect - Full agent self-knowledge (reads from graph_system_registry)
      if (pathname === '/introspect' && request.method === 'GET') {
        try {
          // 1. Fetch registry graph
          let registryNodes = []
          try {
            const regRes = await env.KG_WORKER.fetch('https://knowledge-graph-worker/getknowgraph?id=graph_system_registry')
            if (regRes.ok) {
              const regData = await regRes.json()
              registryNodes = regData.nodes || []
            }
          } catch {}

          const byType = (type) => registryNodes.filter(n => n.type === type)

          // 2. Workers — from graph + live health
          const workerNodes = byType('system-worker')
          const workers = await Promise.all(workerNodes.map(async (node) => {
            const meta = node.metadata || {}
            const binding = meta.binding
            if (!binding || binding === 'self') return { id: node.id, name: meta.name || node.label, binding, status: 'self', endpointCount: 0 }
            const fetcher = env[binding]
            if (!fetcher) return { id: node.id, name: meta.name || node.label, binding, status: 'no-binding', endpointCount: 0 }
            const workerName = meta.name || node.label
            try {
              let hRes = await fetcher.fetch(`https://${workerName}/health`)
              if (!hRes.ok) hRes = await fetcher.fetch(`https://${workerName}/api/health`)
              const hData = hRes.ok ? await hRes.json() : {}
              const healthy = hData.status === 'healthy' || hData.status === 'ok' || hData.ok === true || hData.endpoints
              let endpointCount = 0
              try {
                const specRes = await fetcher.fetch(`https://${workerName}/openapi.json`)
                if (specRes.ok) {
                  const spec = await specRes.json()
                  if (spec.paths) {
                    for (const methods of Object.values(spec.paths)) {
                      endpointCount += Object.keys(methods).length
                    }
                  }
                }
              } catch {}
              return { id: node.id, name: workerName, binding, domain: meta.domain || null, status: healthy ? 'healthy' : 'unhealthy', endpointCount }
            } catch {
              return { id: node.id, name: workerName, binding, status: 'unreachable', endpointCount: 0 }
            }
          }))

          // 3. Subagents — from graph (full config)
          const subagentNodes = byType('system-subagent')
          const subagents = subagentNodes.map(n => ({
            id: n.id,
            name: n.label,
            description: n.info,
            delegationTool: n.metadata?.delegationTool,
            model: n.metadata?.model,
            maxTurns: n.metadata?.maxTurns,
            tools: n.metadata?.tools || [],
            triggerPatterns: n.metadata?.triggerPatterns || [],
            file: n.metadata?.file,
            source: (n.info && n.info.length > 200) ? 'graph' : 'code',
          }))

          // 4. Tools — from code (TOOL_DEFINITIONS)
          const { TOOL_DEFINITIONS } = await import('./tool-definitions.js')
          const tools = TOOL_DEFINITIONS.map(t => ({
            name: t.name,
            description: t.description,
            parameters: t.input_schema?.properties ? Object.keys(t.input_schema.properties) : [],
          }))

          // 5. Databases, apps, credentials from graph
          const databases = byType('system-database').map(n => ({
            id: n.id, name: n.metadata?.name || n.label, binding: n.metadata?.binding, purpose: n.info,
          }))
          const apps = byType('system-app').map(n => ({
            id: n.id, name: n.label, url: n.metadata?.url, repo: n.metadata?.repo, framework: n.metadata?.framework,
          }))
          const credentials = byType('system-credential').map(n => ({
            name: n.label, envName: n.metadata?.envName, configured: !!(n.metadata?.envName && env[n.metadata.envName]), usedBy: n.metadata?.usedBy,
          }))
          const nodeTypes = byType('system-nodetype').map(n => n.label)
          const templates = byType('system-template').map(n => ({ id: n.id, name: n.label, description: n.info }))

          const healthyCount = workers.filter(w => w.status === 'healthy').length
          const totalEndpoints = workers.reduce((sum, w) => sum + (w.endpointCount || 0), 0)

          return new Response(JSON.stringify({
            agent: {
              name: 'agent-worker',
              version: '2.0.0',
              registrySource: 'graph_system_registry',
              selfModifiable: true,
            },
            workers,
            subagents,
            tools,
            databases,
            nodeTypes,
            templates,
            apps,
            credentials,
            summary: {
              workers: workers.length,
              workersHealthy: healthyCount,
              totalEndpoints,
              subagents: subagents.length,
              tools: tools.length,
              databases: databases.length,
              nodeTypes: nodeTypes.length,
              templates: templates.length,
              apps: apps.length,
              credentialsConfigured: credentials.filter(c => c.configured).length,
              credentialsTotal: credentials.length,
            },
            message: `Agent introspection: ${workers.length} workers (${healthyCount} healthy, ${totalEndpoints} endpoints), ${subagents.length} subagents, ${tools.length} tools, ${databases.length} databases, ${apps.length} frontend apps. Config source: graph_system_registry.`,
          }, null, 2), { headers: corsHeaders })
        } catch (error) {
          return new Response(JSON.stringify({ error: 'Introspection failed', details: error.message }), { status: 500, headers: corsHeaders })
        }
      }

      // GET /health - Health check
      if (pathname === '/health' && request.method === 'GET') {
        return new Response(JSON.stringify({
          status: 'healthy',
          worker: 'agent-worker',
          timestamp: new Date().toISOString()
        }), { headers: corsHeaders })
      }


      // POST /generate-image — direct Workers AI image call, no AI SDK involved.
      // Which parameters each model takes, and the clamping, live in image-models.js so a test
      // can assert them without a Workers runtime.
      if (pathname === '/generate-image' && request.method === 'POST') {
        const body = await request.json()
        if (!body.prompt) return new Response(JSON.stringify({ error: 'prompt is required' }), { status: 400, headers: corsHeaders })

        // Same rule as /upload-image: the upload runs as the caller, on a credential read from
        // the request. Checked BEFORE the model runs — this route used to generate an image and
        // only then discover it could not store it, which burned the expensive half for nothing.
        const callerAuth = await resolveCallerAuth(request, env)
        if (!callerAuth.token) {
          return new Response(JSON.stringify({ error: callerAuth.error }), { status: 401, headers: corsHeaders })
        }
        const userId = callerAuth.userId || 'unknown'

        const startTime = Date.now()
        const built = buildImageInput(body.model, body)
        if (built.error) {
          return new Response(JSON.stringify({ error: built.error, supported: built.supported }), { status: 400, headers: corsHeaders })
        }
        // built.model, not body.model: a retired model is run on the default, and modelNote says so.
        const { model: imageModel, modelNote, input: imageInput, prompt, negativePromptIgnored, stepsIgnored } = built

        const imageResponse = await env.AI.run(imageModel, imageModelInput(imageModel, imageInput))

        // The two response shapes are NOT interchangeable, confirmed by real calls on 2026-09-30:
        //   Lucid Origin  → application/json, { image: '<base64 JPEG>' }
        //   Phoenix 1.0   → image/jpeg, raw bytes (ReadableStream over the binding), like SDXL
        // Both branches below are live paths, not defensive padding.
        const buffer = await imageBytesFrom(imageResponse)
        // JPEG from the Leonardo models; the FLUX.2 models are not documented either way, so the
        // bytes decide the stored extension and type.
        const imageType = sniffImageType(buffer)
        if (!imageType) {
          return new Response(JSON.stringify({ error: `${imageModel} returned non-image data` }), { status: 502, headers: corsHeaders })
        }

        // The stored name is derived from the model that actually made the image. It was
        // hardcoded to "sdxl-", which mislabelled every Lucid Origin file in the album and
        // would have done the same to Phoenix.
        const modelSlug = imageModel.split('/').pop().replace(/[^a-z0-9.-]+/gi, '-')
        const basename = `${modelSlug}-${Date.now()}`
        const formData = new FormData()
        formData.append('file', new File([buffer], `${basename}.${imageType.ext}`, { type: imageType.mime }))
        formData.append('filename', basename)
        formData.append('album', 'agent-generated')

        const uploadRes = await env.PHOTOS_WORKER.fetch('https://vegvisr-photos-worker/upload', {
          method: 'POST',
          headers: { 'X-API-Token': callerAuth.token },
          body: formData
        })
        const uploadData = await uploadRes.json().catch(() => ({}))
        if (!uploadRes.ok) return new Response(JSON.stringify({ error: uploadData.error || 'Upload failed' }), { status: 500, headers: corsHeaders })

        const url = uploadData.urls?.[0]
        if (!url) return new Response(JSON.stringify({ error: 'No URL returned from upload' }), { status: 500, headers: corsHeaders })

        // Track usage in STATS_DB
        if (env.STATS_DB) {
          const now = new Date().toISOString()
          env.STATS_DB.prepare(
            `INSERT INTO sessions (id, user_id, started_at, ended_at, duration_ms,
              turns, fast_path, model, input_tokens, output_tokens, tool_calls, success,
              agent_id, version, version_note, cost_usd)
             VALUES (?, ?, ?, ?, ?, 1, 1, ?, 0, 0, '[]', 1, 'workers-ai', 'v-wai-1', 'Image generation', 0)`
          ).bind(
            crypto.randomUUID(), userId,
            new Date(startTime).toISOString(), now, Date.now() - startTime,
            imageModel
          ).run().catch(e => console.error('[stats] image gen insert failed:', e.message))
        }

        // Echo the parameters as SENT, after gating and clamping, so the caller can see when a
        // value was changed or dropped instead of assuming its request went through verbatim.
        return new Response(JSON.stringify({
          url,
          prompt,
          model: imageModel,
          ...(modelNote ? { model_note: modelNote } : {}),
          width: imageInput.width,
          height: imageInput.height,
          negative_prompt: imageInput.negative_prompt ?? null,
          guidance: imageInput.guidance ?? null,
          num_steps: imageInput.num_steps ?? imageInput.steps ?? null,
          ...(stepsIgnored ? { steps_note: `${imageModel.split('/').pop()} always runs ${built.limits.fixedSteps} steps; the step count or quality level asked for was not sent.` } : {}),
          seed: imageInput.seed ?? null,
          ...(negativePromptIgnored
            ? { warning: `${imageModel} has no negative_prompt parameter — that field was not sent.` }
            : {}),
        }), { headers: corsHeaders })
      }

      return new Response(JSON.stringify({
        error: 'Not found',
        available_endpoints: ['/execute', '/chat', '/agents', '/agent', '/layout', '/build-html-page', '/template-version', '/templates', '/tools', '/upgrade-html-node', '/bot-respond', '/introspect', '/health', '/openapi.json']
      }), { status: 404, headers: corsHeaders })

    } catch (error) {
      return new Response(JSON.stringify({
        error: error.message,
        stack: error.stack
      }), { status: 500, headers: corsHeaders })
    }
  }
}

// Durable Object export — required for Cloudflare Workers to instantiate VegvisrAgent
export { VegvisrAgent, BrowserBridge }
