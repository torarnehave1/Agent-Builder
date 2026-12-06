import { getStoredTranscribeEngine, openAiModelFor, transcribePieceCloudflare } from '../lib/transcribeEngine';
import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { findToolCallIndex } from '../lib/toolCallPairing';
import { logToAutomation, type AutomationDraft, type GraphTarget, type LoggedCall } from '../lib/logToAutomation';
import { holdLargePaste } from '../lib/largePaste';
import { getApiToken } from '../lib/auth';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import SessionAnalysisPanel from './SessionAnalysisPanel';
import RecordingsPanel from './RecordingsPanel';
import JsonViewerModal from './JsonViewerModal';
import { NodeTypeCard, type NodeTypeCardData } from './NodeTypeCard';
import { providerOf } from '../lib/modelProvider';
import { kgAuthHeaders, kgJsonHeaders } from '../lib/kgAuth';
// rehype-sanitize removed: agent-generated content is trusted,
// and the sanitizer was stripping graph viewer hrefs from links


const AGENT_API = 'https://agent.vegvisr.org';
const KG_API = 'https://knowledge.vegvisr.org';
const CHAT_HISTORY_API = 'https://api.vegvisr.org/chat-history';
const AUDIO_ENDPOINT = 'https://openai.vegvisr.org/audio';
const CHUNK_DURATION_SECONDS = 120;

interface AudioFileInfo {
  file: File;
  name: string;
  size: number;
  type: string;
  duration: number | null;
}

function historyFetch(path: string, userId: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers as HeadersInit || {});
  headers.set('x-user-id', userId);
  headers.set('Content-Type', 'application/json');
  return fetch(`${CHAT_HISTORY_API}${path}`, { ...options, headers });
}

interface SessionInfo {
  id: string;
  title: string;
  updatedAt: string;
}

interface Props {
  userId: string;
  userEmail?: string;
  graphId: string;
  onGraphChange: (graphId: string) => void;
  agentId?: string | null;
  agentAvatarUrl?: string | null;
  onPreview?: (html: string, previewVars?: Record<string, string>) => void;
  consoleErrors?: string[] | null;
  onConsoleErrorsHandled?: () => void;
  onActiveHtmlNode?: (nodeId: string | null, graphId?: string | null) => void;
  model?: string;
  pendingGraphContext?: { id: string; title: string } | null;
  onPendingGraphContextProcessed?: () => void;
  activeContext?: { title: string; description?: string; starterPrompts: string[]; capabilities?: { name: string; summary: string }[] } | null;
  /** Hand a draft automation, built from this session's tool calls, to the Automation tab. */
  onCreateAutomation?: (draft: AutomationDraft) => void;
}

interface ToolCall {
  id: string;
  // The model's own tool-call id, echoed by the worker on tool_call / tool_progress /
  // tool_result. Pairing by NAME alone put a result on the wrong call whenever two
  // calls to the same tool ran in parallel (2026-09-02). Optional: an older worker,
  // or a replayed history, may not send it.
  callId?: string;
  tool: string;
  input: unknown;
  status: 'running' | 'success' | 'error';
  summary?: string;
  result?: unknown;
  progress?: string;
}


interface ImageAttachment {
  type: 'url' | 'base64';
  url?: string;
  mediaType?: string;
  data?: string;
  label?: string;
}

interface FileAttachment {
  name: string;
  mediaType: string;
  data: string; // base64 for PDF, plain text for text files
  size: number;
}

// Which model the worker's automatic choice (model-router.js) picked for one message.
interface ModelChoice {
  model: string;
  tier?: 'simple' | 'complex';
  reason?: string;
  via?: 'classifier' | 'fallback' | 'ceiling';
}

const MODEL_LABELS: Record<string, string> = {
  'claude-haiku-5-5': 'Haiku 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-opus-5-5': 'Opus 5.5',
  'claude-haiku-4-5-20251001': 'Haiku 4.5', 'claude-sonnet-4-6': 'Sonnet 4.6', 'claude-opus-4-6': 'Opus 4.6',
};

function ModelChoiceLine({ c }: { c: ModelChoice }) {
  const label = MODEL_LABELS[c.model] || c.model;
  const why = c.via === 'fallback' ? 'automatic choice unavailable — using the stronger model'
    : c.tier === 'complex' ? 'complex task' : c.tier === 'simple' ? 'simple task' : '';
  return (
    <div className="mb-2 text-[11px] app-text-muted" title={c.reason || ''}>
      Model: <span className="font-medium">{label}</span>{why ? ` · ${why}` : ''}{c.reason && c.via === 'classifier' ? ` (${c.reason})` : ''}
    </div>
  );
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  images?: ImageAttachment[];
  files?: FileAttachment[];
  toolCalls?: ToolCall[];
  modelChoice?: ModelChoice;
}

interface StreamEvent {
  type: 'thinking' | 'tool_call' | 'tool_result' | 'tool_progress' | 'text' | 'done' | 'error' | 'suggestions' | 'agent_info' | 'model_choice';
  data: Record<string, unknown>;
}

interface AssistantState {
  text: string;
  toolCalls: ToolCall[];
  thinking: boolean;
  error?: string;
  modelChoice?: ModelChoice;
}

// One recording waiting to be transcribed in this browser. The agent emits one per
// recording; they are queued and processed sequentially.
interface ClientTranscriptionJob {
  audioUrl: string;
  recordingId: string | null;
  displayName: string | null;
  language: string | null;
  saveToGraph: boolean;
  graphTitle: string | null;
}

interface GraphInfo {
  id: string;
  title?: string;
  metadata?: { title?: string } | null;
}

// Summary rows from /getknowgraphsummaries carry the title in `metadata.title`, with a flat
// `title` alongside it. There is no flattened `metadata_title` field — reading one showed ids.
const graphTitle = (g?: GraphInfo | null): string | undefined =>
  g?.metadata?.title || g?.title || undefined;

interface CapabilityQuestion {
  id?: string;
  question?: string;
  kind?: string;
  options?: string[];
  recommended?: string;
  reason?: string;
}

interface CapabilityWorkflowState {
  request: string;
  capabilityType?: string;
  templateType?: string;
  deliveryMode?: string;
  targetScope?: string;
  readyToScaffold: boolean;
  requiredQuestions: CapabilityQuestion[];
  optionalQuestions: CapabilityQuestion[];
  workerName?: string;
  endpointPath?: string;
  actionType?: string;
  deploymentUrl?: string;
  deploymentError?: string;
  phases: Array<{ id: string; label: string; status: 'pending' | 'running' | 'success' | 'error' }>;
  currentLabel: string;
}

const CAPABILITY_TOOLS = new Set([
  'create_capability_blueprint',
  'build_capability_worker_scaffold',
  'deploy_worker',
]);

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function normalizeQuestions(value: unknown): CapabilityQuestion[] {
  return Array.isArray(value)
    ? value.map((item) => asRecord(item) as CapabilityQuestion)
    : [];
}

function getCapabilityToolContext(tc: ToolCall): string | null {
  if (!CAPABILITY_TOOLS.has(tc.tool)) return null;
  const result = asRecord(tc.result);

  if (tc.tool === 'create_capability_blueprint') {
    const request = typeof result.request === 'string' ? result.request : '';
    const capabilityType = typeof result.capabilityType === 'string' ? result.capabilityType : '';
    const templateType = typeof result.templateType === 'string' ? result.templateType : '';
    const deliveryMode = typeof result.deliveryMode === 'string' ? result.deliveryMode : '';
    const targetScope = typeof result.targetScope === 'string' ? result.targetScope : '';
    const readyToScaffold = result.readyToScaffold === true ? 'true' : 'false';
    const requiredQuestions = normalizeQuestions(result.requiredQuestions).map((q) => q.id || q.question || '').filter(Boolean);
    const optionalQuestions = normalizeQuestions(result.optionalQuestions).map((q) => q.id || q.question || '').filter(Boolean);
    return [
      '[CAPABILITY_BLUEPRINT]',
      `status=${tc.status}`,
      request ? `request=${request}` : null,
      capabilityType ? `capabilityType=${capabilityType}` : null,
      templateType ? `templateType=${templateType}` : null,
      deliveryMode ? `deliveryMode=${deliveryMode}` : null,
      targetScope ? `targetScope=${targetScope}` : null,
      `readyToScaffold=${readyToScaffold}`,
      requiredQuestions.length > 0 ? `requiredQuestions=${requiredQuestions.join(',')}` : null,
      optionalQuestions.length > 0 ? `optionalQuestions=${optionalQuestions.join(',')}` : null,
      tc.summary ? `summary=${tc.summary}` : null,
      '[/CAPABILITY_BLUEPRINT]',
    ].filter(Boolean).join('\n');
  }

  if (tc.tool === 'build_capability_worker_scaffold') {
    const workerName = typeof result.workerName === 'string' ? result.workerName : '';
    const endpointPath = typeof result.endpointPath === 'string' ? result.endpointPath : '';
    const actionType = typeof result.actionType === 'string' ? result.actionType : '';
    return [
      '[CAPABILITY_SCAFFOLD]',
      `status=${tc.status}`,
      workerName ? `workerName=${workerName}` : null,
      endpointPath ? `endpointPath=${endpointPath}` : null,
      actionType ? `actionType=${actionType}` : null,
      tc.summary ? `summary=${tc.summary}` : null,
      '[/CAPABILITY_SCAFFOLD]',
    ].filter(Boolean).join('\n');
  }

  if (tc.tool === 'deploy_worker') {
    const workerName = typeof result.workerName === 'string' ? result.workerName : '';
    const url = typeof result.url === 'string' ? result.url : '';
    const error = typeof result.error === 'string' ? result.error : '';
    return [
      '[CAPABILITY_DEPLOY]',
      `status=${tc.status}`,
      workerName ? `workerName=${workerName}` : null,
      url ? `url=${url}` : null,
      error ? `error=${error}` : null,
      tc.summary ? `summary=${tc.summary}` : null,
      '[/CAPABILITY_DEPLOY]',
    ].filter(Boolean).join('\n');
  }

  return null;
}

// Compact, faithful record of the tools an assistant turn ran — replayed into
// history so the agent REMEMBERS what it already did across turns (fixes the
// drift/forgetting/confabulation from prose-only replay). Kept short: key scalar
// inputs + summary + any result ids (graphId/nodeId/url/…). No nested dumps.
function compactToolInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const parts: string[] = [];
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (k === 'userId' || k === 'authContext' || k === 'authToken') continue;
    let s: string;
    if (typeof v === 'string') s = v.length > 60 ? v.slice(0, 57) + '…' : v;
    else if (typeof v === 'number' || typeof v === 'boolean') s = String(v);
    else continue; // skip nested objects/arrays in the compact view
    parts.push(`${k}=${s}`);
  }
  return parts.join(', ');
}

function toolResultIds(result: unknown): string {
  const r = asRecord(result);
  return ['graphId', 'nodeId', 'url', 'compositionId', 'id', 'key']
    .filter((k) => typeof r[k] === 'string' && r[k])
    .map((k) => `${k}=${String(r[k])}`)
    .join(', ');
}

function buildToolActionRecord(toolCalls: ToolCall[]): string {
  if (!toolCalls.length) return '';
  const lines = toolCalls.map((tc) => {
    const inp = compactToolInput(tc.input);
    const ids = toolResultIds(tc.result);
    const summary = tc.summary || (tc.status === 'error' ? 'failed' : 'done');
    const tail = [summary, ids].filter(Boolean).join(' · ');
    return `- ${tc.tool}(${inp})${tc.status === 'error' ? ' [ERROR]' : ''} → ${tail}`;
  });
  return `[Actions you already completed this turn — this is your memory. Do NOT repeat work already done here; build on it.]\n${lines.join('\n')}`;
}

function deriveCapabilityWorkflow(messages: ChatMessage[], current: AssistantState | null): CapabilityWorkflowState | null {
  const allToolCalls: ToolCall[] = [];
  for (const msg of messages) {
    if (msg.toolCalls?.length) allToolCalls.push(...msg.toolCalls);
  }
  if (current?.toolCalls?.length) allToolCalls.push(...current.toolCalls);

  const relevant = allToolCalls.filter((tc) => CAPABILITY_TOOLS.has(tc.tool));
  if (relevant.length === 0) return null;

  const phases: CapabilityWorkflowState['phases'] = [
    { id: 'design', label: 'Design', status: 'pending' },
    { id: 'clarify', label: 'Clarify', status: 'pending' },
    { id: 'scaffold', label: 'Scaffold', status: 'pending' },
    { id: 'deploy', label: 'Deploy', status: 'pending' },
    { id: 'complete', label: 'Complete', status: 'pending' },
  ];

  let workflow: CapabilityWorkflowState | null = null;

  for (const tc of relevant) {
    const result = asRecord(tc.result);

    if (tc.tool === 'create_capability_blueprint' && tc.status === 'success') {
      const requiredQuestions = normalizeQuestions(result.requiredQuestions);
      const optionalQuestions = normalizeQuestions(result.optionalQuestions);
      const readyToScaffold = result.readyToScaffold === true;
      workflow = {
        request: typeof result.request === 'string' ? result.request : 'New capability',
        capabilityType: typeof result.capabilityType === 'string' ? result.capabilityType : undefined,
        templateType: typeof result.templateType === 'string' ? result.templateType : undefined,
        deliveryMode: typeof result.deliveryMode === 'string' ? result.deliveryMode : undefined,
        targetScope: typeof result.targetScope === 'string' ? result.targetScope : undefined,
        readyToScaffold,
        requiredQuestions,
        optionalQuestions,
        phases: phases.map((phase) => ({ ...phase })),
        currentLabel: readyToScaffold ? 'Design complete. Ready to scaffold.' : 'Waiting for clarification.',
      };
      workflow.phases[0].status = 'success';
      workflow.phases[1].status = requiredQuestions.length > 0 ? 'running' : 'success';
      workflow.phases[2].status = readyToScaffold ? 'running' : 'pending';
      continue;
    }

    if (!workflow) continue;

    if (tc.tool === 'build_capability_worker_scaffold') {
      if (tc.status === 'running') {
        workflow.phases[2].status = 'running';
        workflow.currentLabel = 'Generating worker scaffold.';
      } else if (tc.status === 'success') {
        workflow.workerName = typeof result.workerName === 'string' ? result.workerName : workflow.workerName;
        workflow.endpointPath = typeof result.endpointPath === 'string' ? result.endpointPath : workflow.endpointPath;
        workflow.actionType = typeof result.actionType === 'string' ? result.actionType : workflow.actionType;
        workflow.phases[1].status = 'success';
        workflow.phases[2].status = 'success';
        workflow.phases[3].status = 'running';
        workflow.currentLabel = 'Scaffold complete. Ready to deploy.';
      } else if (tc.status === 'error') {
        workflow.phases[2].status = 'error';
        workflow.currentLabel = tc.summary || 'Scaffold failed.';
      }
    }

    if (tc.tool === 'deploy_worker') {
      if (tc.status === 'running') {
        workflow.phases[3].status = 'running';
        workflow.currentLabel = 'Deploying worker.';
      } else if (tc.status === 'success') {
        workflow.deploymentUrl = typeof result.url === 'string' ? result.url : undefined;
        workflow.workerName = typeof result.workerName === 'string' ? result.workerName : workflow.workerName;
        workflow.phases[3].status = 'success';
        workflow.phases[4].status = 'success';
        workflow.currentLabel = 'Capability deployed.';
      } else if (tc.status === 'error') {
        workflow.deploymentError = typeof result.error === 'string'
          ? result.error
          : (tc.summary || 'Deployment failed.');
        workflow.phases[3].status = 'error';
        workflow.currentLabel = workflow.deploymentError;
      }
    }
  }

  return workflow;
}

function CapabilityWorkflowCard({ workflow }: { workflow: CapabilityWorkflowState }) {
  const statusClasses: Record<'pending' | 'running' | 'success' | 'error', string> = {
    pending: 'app-border app-surface app-text-soft',
    running: 'border-sky-400/30 bg-sky-400/[0.10] text-sky-300',
    success: 'border-emerald-400/30 bg-emerald-400/[0.10] text-emerald-300',
    error: 'border-rose-400/30 bg-rose-400/[0.10] text-rose-300',
  };

  return (
    <div className="max-w-[900px] mx-auto rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="text-[11px] uppercase tracking-[0.18em] text-amber-300/80 font-semibold">Capability Workflow</div>
          <div className="text-sm app-text font-medium mt-1">{workflow.request}</div>
          <div className="text-xs app-text-muted mt-1">
            {workflow.capabilityType || 'capability'}
            {workflow.deliveryMode ? ` • ${workflow.deliveryMode}` : ''}
            {workflow.targetScope ? ` • scope: ${workflow.targetScope}` : ''}
            {workflow.workerName ? ` • ${workflow.workerName}` : ''}
            {workflow.endpointPath ? ` • ${workflow.endpointPath}` : ''}
          </div>
        </div>
        <div className="text-xs app-text-muted max-w-[280px]">{workflow.currentLabel}</div>
      </div>

      <div className="flex flex-wrap gap-2 mt-3">
        {workflow.phases.map((phase) => (
          <div
            key={phase.id}
            className={`px-2.5 py-1 rounded-full border text-[11px] font-medium ${statusClasses[phase.status]}`}
          >
            {phase.label}
          </div>
        ))}
      </div>

      {workflow.requiredQuestions.length > 0 && (
        <div className="mt-3 text-xs app-text-muted">
          <div className="app-text-strong font-medium mb-1">Missing details</div>
          {workflow.requiredQuestions.map((question, index) => (
            <div key={`${question.id || question.question || index}`} className="mb-1">
              {index + 1}. {question.question}
              {question.options && question.options.length > 0 && (
                <span className="app-text-soft"> ({question.options.join(', ')})</span>
              )}
            </div>
          ))}
        </div>
      )}

      {workflow.optionalQuestions.length > 0 && workflow.requiredQuestions.length === 0 && workflow.phases[4].status !== 'success' && (
        <div className="mt-3 text-xs app-text-muted">
          Optional decision: {workflow.optionalQuestions[0].question}
        </div>
      )}

      {workflow.deploymentUrl && (
        <div className="mt-3 text-xs text-emerald-300">
          Live: <a className="underline" href={workflow.deploymentUrl} target="_blank" rel="noopener noreferrer">{workflow.deploymentUrl}</a>
        </div>
      )}
    </div>
  );
}

// ---------- Helpers ----------

function extractSvgFromResult(tc: ToolCall): string | null {
  if (!tc.result || tc.status !== 'success') return null;
  const r = asRecord(tc.result);
  const body = typeof r.response === 'string' ? r.response
             : typeof r.body === 'string' ? r.body
             : null;
  if (!body) return null;
  const trimmed = body.trim();
  if (trimmed.startsWith('<svg') || trimmed.startsWith('<?xml')) return trimmed;
  return null;
}

// ---------- Tool Call Card ----------

function ToolCallCard({ tc, userId, onPreview, onActiveHtmlNode, onSend }: { tc: ToolCall; userId: string; onPreview?: (html: string, previewVars?: Record<string, string>) => void; onActiveHtmlNode?: (nodeId: string | null, graphId?: string | null) => void; onSend?: (text: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [savedAsTemplate, setSavedAsTemplate] = useState(false);
  const [svgOpen, setSvgOpen] = useState(false);
  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  let inputStr = '';
  try { inputStr = JSON.stringify(tc.input, null, 2); } catch { inputStr = String(tc.input); }
  let resultStr = '';
  if (tc.result) {
    try { resultStr = JSON.stringify(tc.result, null, 2).slice(0, 1000); } catch { resultStr = String(tc.result); }
  }

  const input = tc.input as Record<string, unknown>;
  const fields = (input.fields || {}) as Record<string, unknown>;
  const isPatchWithHtml = tc.tool === 'patch_node' && typeof fields.info === 'string' && (fields.info as string).includes('<html');
  const isHtmlNode = tc.tool === 'create_html_node'
    || (tc.tool === 'create_node' && (input.nodeType === 'html-node' || input.type === 'html-node'))
    || tc.tool === 'create_html_from_template'
    || isPatchWithHtml;
  const canPreview = isHtmlNode && tc.status === 'success';
  const svgContent = extractSvgFromResult(tc);
  const canSvgPreview = !!svgContent;

  // Vemotion: when a composition is saved, refit-saved, or generated from a
  // parametric structure, embed the player. All three return a compositionId +
  // editorUrl on success. (refit returns a compositionId only in save-mode;
  // generate always saves. The inline-composition JSON block below is skipped
  // when the tool input has no `composition` — e.g. generate sends only params.)
  const isVemotionSave = (
    tc.tool === 'vemotion_save_composition'
    || tc.tool === 'vemotion_refit_composition'
    || tc.tool === 'vemotion_generate_structure'
  ) && tc.status === 'success';
  const vemotionResult = (tc.result || {}) as Record<string, unknown>;
  const vemotionCompositionId = typeof vemotionResult.compositionId === 'string' ? vemotionResult.compositionId : '';
  const vemotionComposition = (input.composition && typeof input.composition === 'object') ? input.composition : null;
  const vemotionName = typeof input.name === 'string' ? input.name : (typeof vemotionResult.name === 'string' ? vemotionResult.name : 'Composition');
  const vemotionEditorUrl = typeof vemotionResult.editorUrl === 'string' ? vemotionResult.editorUrl : (vemotionCompositionId ? `https://vemotion.vegvisr.org/?compositionId=${vemotionCompositionId}` : '');
  const vemotionEmbedUrl = vemotionCompositionId ? `https://vemotion.vegvisr.org/?compositionId=${encodeURIComponent(vemotionCompositionId)}&embed=1` : '';

  const isTemplatePicker = tc.tool === 'list_challenge_templates' && tc.status === 'success';
  // Nodetyper (2026-10-18): create_node_type / change_node_type_look carry a preview card.
  const nodeTypeCard = tc.status === 'success' ? ((tc.result as Record<string, unknown> | undefined)?.nodeTypeCard as NodeTypeCardData | undefined) : undefined;
  const templatePickerItems = isTemplatePicker
    ? ((tc.result as Record<string, unknown>)?.templates as Array<{ key: string; name: string; description: string; preview_html: string }> | undefined) ?? []
    : [];

  const saveAsTemplate = async () => {
    // Get the HTML content from whichever tool was used
    const htmlContent = (input.htmlContent || input.content || input.info || fields.info || '') as string;
    const label = (input.label || input.title || 'Custom App Template') as string;
    const nodeId = (input.nodeId || input.node_id || `node-${Date.now()}`) as string;
    try {
      const res = await fetch('https://knowledge.vegvisr.org/addTemplate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Token': userId },
        body: JSON.stringify({
          name: label,
          node: { id: nodeId, label, type: 'html-node', info: htmlContent },
          category: 'Custom Apps',
          userId,
          ai_instructions: { description: `Custom HTML app template: ${label}`, sourceGraphId: input.graphId },
        }),
      });
      if (res.ok) setSavedAsTemplate(true);
    } catch { /* silently fail */ }
  };

  // A tool that reports on a World returns a multi-line REPORT, not a status word: every check with
  // its detail, the next action, and a link into the setup guide. The header stays a one-line chip
  // (the first line), and the rest gets its own block with newlines preserved and the links live —
  // rendered inline in the header it collapsed into an unreadable paragraph (2026-09-24).
  const summaryText = typeof tc.summary === 'string' ? tc.summary : '';
  const summaryHead = summaryText.split('\n')[0];
  const summaryBody = summaryText.split('\n').slice(1).join('\n').trimEnd();
  const linkify = (text: string) =>
    text.split(/(https?:\/\/[^\s]+)/g).map((part, i) =>
      /^https?:\/\//.test(part) ? (
        <a key={i} href={part} target="_blank" rel="noreferrer" className="text-sky-400 underline break-all">{part}</a>
      ) : (
        <span key={i}>{part}</span>
      )
    );

  return (
    <div className="my-2 border app-border rounded-lg overflow-hidden text-[13px]">
      <button
        type="button"
        onClick={() => setExpanded(p => !p)}
        className="w-full flex items-center gap-2 px-3 py-2 app-surface app-hover-surface-strong cursor-pointer select-none text-left"
      >
        <span className="text-sm">&#x1f527;</span>
        <span className="font-semibold app-text">{tc.tool}</span>
        <span className={`ml-auto text-xs truncate max-w-[60%] ${tc.status === 'running' ? 'text-sky-400' : tc.status === 'success' ? 'text-emerald-400' : 'text-rose-400'}`}>
          {tc.status === 'running' ? (typeof tc.progress === 'string' ? tc.progress : 'Running...') : tc.status === 'success' ? (summaryHead || 'Done') : 'Failed'}
        </span>
        <span className={`text-[10px] app-text-soft transition-transform ${expanded ? 'rotate-90' : ''}`}>&#x25B6;</span>
      </button>
      {tc.status === 'success' && summaryBody && (
        <div className="px-3 py-2 border-t app-border">
          <pre className="whitespace-pre-wrap break-words app-text-muted text-xs m-0 font-mono leading-relaxed">{linkify(summaryBody)}</pre>
        </div>
      )}
      {expanded && (
        <div className="px-3 py-2 border-t app-border app-surface">
          <pre className="whitespace-pre-wrap break-all app-text-muted font-mono text-xs m-0">{inputStr}</pre>
          {resultStr && (
            <>
              <hr className="border-none border-t app-border my-1.5" />
              <pre className="whitespace-pre-wrap break-all app-text-muted font-mono text-xs m-0">{resultStr}</pre>
            </>
          )}
        </div>
      )}
      {canPreview && (
        <div className="flex items-center gap-2 mx-3 my-2">
          {onPreview && (
            <button type="button" onClick={() => {
              const html = (input.htmlContent || input.content || input.info || fields.info || '') as string;
              const result = (tc.result || {}) as Record<string, unknown>;
              const nId = (input.nodeId || input.node_id || result.nodeId || '') as string;
              if (nId) onActiveHtmlNode?.(nId, (input.graphId as string) || (result.graphId as string) || null);
              if (html) onPreview(html);
            }}
              className="px-2 py-1 text-xs rounded bg-sky-600/20 text-sky-300 hover:bg-sky-600/30 border border-sky-500/20">
              Preview
            </button>
          )}
          {canPreview && !savedAsTemplate && (
            <button type="button" onClick={saveAsTemplate}
              className="px-2 py-1 text-xs rounded bg-violet-600/20 text-violet-300 hover:bg-violet-600/30 border border-violet-500/20">
              Save as Template
            </button>
          )}
          {savedAsTemplate && (
            <span className="inline-block text-xs text-emerald-400">Saved as template</span>
          )}
        </div>
      )}
      {canSvgPreview && (
        <div className="mx-3 my-2">
          <button
            type="button"
            onClick={() => setSvgOpen(v => !v)}
            className="px-2 py-1 text-xs rounded bg-violet-600 app-text hover:bg-violet-500"
          >
            {svgOpen ? 'Hide SVG' : 'Preview SVG'}
          </button>
          {svgOpen && (
            <div className="mt-2 rounded overflow-hidden border app-border app-surface p-4 flex items-center justify-center max-h-[500px] overflow-y-auto">
              <div dangerouslySetInnerHTML={{ __html: svgContent! }} />
            </div>
          )}
        </div>
      )}
      {isVemotionSave && vemotionCompositionId && (
        <div className="mx-3 my-2">
          <div className="rounded-lg overflow-hidden border app-border bg-black">
            <iframe
              src={vemotionEmbedUrl}
              title={`Vemotion preview: ${vemotionName}`}
              className="w-full block"
              style={{ aspectRatio: '16 / 9', border: 0 }}
              loading="lazy"
              allow="autoplay; fullscreen"
            />
          </div>
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            {vemotionComposition && (
              <button
                type="button"
                onClick={() => setJsonModalOpen(true)}
                className="px-2 py-1 text-xs rounded bg-sky-600/20 text-sky-300 hover:bg-sky-600/30 border border-sky-500/20"
              >
                View JSON
              </button>
            )}
            {vemotionEditorUrl && (
              <a
                href={vemotionEditorUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2 py-1 text-xs rounded bg-violet-600/20 text-violet-300 hover:bg-violet-600/30 border border-violet-500/20"
              >
                Open in editor &#8599;
              </a>
            )}
            <span className="text-[10px] app-text-faint ml-auto truncate" title={vemotionCompositionId}>
              {vemotionCompositionId}
            </span>
          </div>
          {vemotionComposition && (
            <JsonViewerModal
              open={jsonModalOpen}
              title={`Composition JSON — ${vemotionName}`}
              value={vemotionComposition}
              onClose={() => setJsonModalOpen(false)}
            />
          )}
        </div>
      )}
      {nodeTypeCard && <NodeTypeCard card={nodeTypeCard} onSend={onSend} />}
      {isTemplatePicker && templatePickerItems.length > 0 && (
        <div className="mx-3 my-3">
          <div className="text-[11px] font-semibold app-text-soft uppercase tracking-wide mb-2">Choose a template</div>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
            {templatePickerItems.map((t) => (
              <div key={t.key} className="border app-border rounded-lg overflow-hidden flex flex-col">
                <div className="relative bg-white" style={{ height: 220 }}>
                  <iframe
                    srcDoc={t.preview_html}
                    title={`Preview: ${t.name}`}
                    sandbox="allow-scripts"
                    className="absolute inset-0 w-full h-full border-0"
                    style={{ transformOrigin: 'top left', pointerEvents: 'none' }}
                  />
                </div>
                <div className="p-2 app-surface flex flex-col gap-1 flex-1">
                  <div className="text-[13px] font-semibold app-text">{t.name}</div>
                  <div className="text-[11px] app-text-soft flex-1">{t.description}</div>
                  {onSend && (
                    <button
                      type="button"
                      onClick={() => onSend(`Use the "${t.name}" template (key: ${t.key})`)}
                      className="mt-1 w-full py-1.5 text-xs rounded bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600/30 border border-emerald-500/20 font-medium"
                    >
                      Use this template
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Graph Card ----------

function extractText(children: React.ReactNode): string {
  if (typeof children === 'string') return children;
  if (Array.isArray(children)) return children.map(extractText).join('');
  if (children && typeof children === 'object' && 'props' in children) {
    return extractText((children as React.ReactElement<{ children?: React.ReactNode }>).props.children);
  }
  return String(children || '');
}

interface GraphMeta {
  title: string;
  description: string;
  category: string;
  metaArea?: string;
  nodeCount: number;
  nodeTypes: string[];
}

function GraphCard({ graphId, title, href }: { graphId: string; title: string; href: string }) {
  const [meta, setMeta] = useState<GraphMeta | null>(null);
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => {
    if (!graphId) return;
    fetch(`${KG_API}/getknowgraph?id=${encodeURIComponent(graphId)}`, { headers: kgAuthHeaders() })
      .then(r => r.json())
      .then(data => {
        const nodes = data.nodes || [];
        const types = [...new Set(nodes.map((n: { type?: string }) => n.type).filter(Boolean))] as string[];
        setMeta({
          title: data.metadata?.title || title,
          description: data.metadata?.description || '',
          category: data.metadata?.category || '',
          metaArea: data.metadata?.metaArea || '',
          nodeCount: nodes.length,
          nodeTypes: types,
        });
      })
      .catch(() => {});
  }, [graphId, title]);

  const categoryTags = meta?.category ? meta.category.split(/\s+/).filter(t => t.startsWith('#')) : [];

  return (
    <>
      <div className="my-3 p-4 rounded-lg border border-sky-400/20 bg-sky-400/[0.06]">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="app-text font-semibold text-sm">{meta?.title || title}</div>
            {meta?.description && (
              <div className="app-text-soft text-xs mt-1 line-clamp-2">{meta.description}</div>
            )}
            <div className="flex flex-wrap gap-1.5 mt-2">
              {meta?.metaArea && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-semibold">#{meta.metaArea}</span>
              )}
              {categoryTags.map(tag => (
                <span key={tag} className="px-1.5 py-0.5 rounded-full bg-violet-500/20 text-violet-300 text-[10px] font-medium">{tag}</span>
              ))}
              {meta?.nodeTypes.map(type => (
                <span key={type} className="px-1.5 py-0.5 rounded-full app-surface-strong app-text-soft text-[10px]">{type}</span>
              ))}
              {meta && (
                <span className="px-1.5 py-0.5 rounded-full app-surface-strong app-text-soft text-[10px]">{meta.nodeCount} nodes</span>
              )}
            </div>
          </div>
          <div className="flex flex-col gap-1.5 flex-shrink-0 mt-1">
            <button
              type="button"
              onClick={() => setPreviewing(true)}
              className="px-3 py-1.5 rounded-md bg-emerald-600/20 text-emerald-400 text-xs font-medium hover:bg-emerald-600/30 transition-colors"
            >
              Preview
            </button>
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-md bg-sky-400/20 text-sky-400 text-xs font-medium hover:bg-sky-400/30 transition-colors text-center no-underline"
            >
              View →
            </a>
          </div>
        </div>
      </div>
      {previewing && (
        <GraphPreviewLazy graphId={graphId} title={meta?.title || title} onClose={() => setPreviewing(false)} />
      )}
    </>
  );
}

// Lazy-load GraphPreview to keep initial bundle small
import { lazy, Suspense } from 'react';
const GraphPreviewComponent = lazy(() => import('./GraphPreview'));
function GraphPreviewLazy(props: { graphId: string; title: string; onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <GraphPreviewComponent {...props} />
    </Suspense>
  );
}

// Pre-process markdown: convert any link containing a UUID into a proper viewer URL
// so rehype-sanitize won't strip it and the custom component can detect it
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const MEDIA_EXT_RE = /\.(mp4|webm|mov|m4v|avi|mkv|mp3|wav|m4a|ogg|flac|jpg|jpeg|png|gif|webp|svg|pdf)(\?.*)?$/i;
const MEDIA_HOST_RE = /(realtimevideos|videos|video|recordings|audio|images|imgix|cdn)\.vegvisr\.org$/i;

function preprocessGraphLinks(text: string): string {
  return text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, title, url) => {
    // Skip media/file URLs — UUIDs in filenames are not graph IDs
    try {
      const u = new URL(url);
      if (MEDIA_HOST_RE.test(u.hostname) || MEDIA_EXT_RE.test(u.pathname)) {
        return match;
      }
    } catch { /* not a parseable URL — fall through */ }
    const uuidMatch = url.match(UUID_RE);
    if (uuidMatch) {
      return `[${title}](https://www.vegvisr.org/gnew-viewer?graphId=${uuidMatch[0]})`;
    }
    return match;
  });
}

const markdownComponents = {
  a: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { children?: React.ReactNode }) => {
    if (href) {
      try {
        const url = new URL(href);
        // Video URLs → inline player
        if (/\.(mp4|webm|mov|m4v)$/i.test(url.pathname)) {
          return (
            <span className="block my-2">
              <video controls preload="metadata" className="w-full max-w-2xl rounded border app-border" src={href} />
              <span className="block text-[11px] app-text-soft mt-0.5 truncate">{extractText(children) || url.pathname.split('/').pop()}</span>
            </span>
          );
        }
        // Audio URLs → inline player
        if (url.hostname === 'audio.vegvisr.org' || (url.hostname.includes('vegvisr') && /\.(webm|wav|mp3|m4a|ogg|flac)$/i.test(url.pathname))) {
          return (
            <span className="block my-2">
              <audio controls preload="none" className="w-full max-w-md" src={href} />
              <span className="block text-[11px] app-text-soft mt-0.5 truncate">{extractText(children) || url.pathname.split('/').pop()}</span>
            </span>
          );
        }
        if (url.hostname.includes('vegvisr.org')) {
          // Skip GraphCard for media subdomains and file paths
          if (MEDIA_HOST_RE.test(url.hostname) || MEDIA_EXT_RE.test(url.pathname)) {
            return <a href={href} target="_blank" rel="noopener noreferrer" {...props}>{children}</a>;
          }
          const graphId = url.searchParams.get('graphId') || url.searchParams.get('id');
          if (graphId) {
            const viewerHref = `https://www.vegvisr.org/gnew-viewer?graphId=${graphId}`;
            const title = extractText(children);
            return <GraphCard graphId={graphId} title={title} href={viewerHref} />;
          }
        }
      } catch { /* not a valid URL, render normally */ }
    }
    return <a href={href} target="_blank" rel="noopener noreferrer" {...props}>{children}</a>;
  },
  code: ({ className, children, ...props }: React.HTMLAttributes<HTMLElement> & { children?: React.ReactNode }) => {
    const raw = typeof children === 'string' ? children.trim() : '';
    const isSvg = raw.startsWith('<svg') || raw.startsWith('<?xml');
    return (
      <span>
        <code className={className} {...props}>{children}</code>
        {isSvg && (
          <span className="block mt-2 rounded overflow-hidden border app-border app-surface p-4 flex items-center justify-center max-h-[500px] overflow-y-auto">
            <span dangerouslySetInnerHTML={{ __html: raw }} />
          </span>
        )}
      </span>
    );
  },
};

// ---------- Thinking Indicator ----------

function ThinkingIndicator() {
  return (
    <div className="flex gap-1 py-1">
      <span className="w-2 h-2 rounded-full bg-sky-400 opacity-40 animate-[pulse_1.4s_ease-in-out_infinite]" />
      <span className="w-2 h-2 rounded-full bg-sky-400 opacity-40 animate-[pulse_1.4s_ease-in-out_infinite_0.2s]" />
      <span className="w-2 h-2 rounded-full bg-sky-400 opacity-40 animate-[pulse_1.4s_ease-in-out_infinite_0.4s]" />
    </div>
  );
}

// ---------- Main Component ----------

export default function AgentChat({ userId, userEmail, graphId, onGraphChange, agentId, agentAvatarUrl, onPreview, consoleErrors, onConsoleErrorsHandled, onActiveHtmlNode, model, pendingGraphContext, onPendingGraphContextProcessed, activeContext, onCreateAutomation }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const [current, setCurrent] = useState<AssistantState | null>(null);
  const [graphs, setGraphs] = useState<GraphInfo[]>([]);
  const [showLog, setShowLog] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [recordingsOpen, setRecordingsOpen] = useState(false);
  const [htmlNodePicker, setHtmlNodePicker] = useState<Array<{ id: string; label: string; info: string }> | null>(null);
  const [automationDialog, setAutomationDialog] = useState(false);
  // Choices for the conversion. Defaults: only this request's calls (a 100-message session is
  // rarely one automation), and the graph as a run parameter so the result is reusable.
  const [autoScope, setAutoScope] = useState<'session' | 'last'>('last');
  const [autoGraphTarget, setAutoGraphTarget] = useState<GraphTarget>('ask');
  const [autoParameterize, setAutoParameterize] = useState(true);
  const [autoKeepReads, setAutoKeepReads] = useState(false);
  const [autoFlatten, setAutoFlatten] = useState(true);
  const lastAgentGraphRef = useRef<string | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  // Bot @mention state
  const [bots, setBots] = useState<Array<{ id: string; name: string; username: string; avatar_url?: string }>>([]);
  useEffect(() => {
    if (!userId) return;
    fetch(`${AGENT_API}/bots?userId=${encodeURIComponent(userId)}`)
      .then(r => r.json())
      .then(data => { if (data.bots) { const filtered = data.bots.filter((b: { is_active?: boolean }) => b.is_active !== false); console.log('[AgentChat] bots loaded:', filtered.map((b: { username: string }) => b.username)); setBots(filtered); } })
      .catch(() => {});
  }, [userId]);

  // Agent execution mode — 'plan' (read-only, proposes only) | 'auto' (executes).
  // Persisted so the user's choice survives reloads. Defaults to 'auto' to
  // preserve existing behavior; flip to 'plan' for full control with no writes.
  const [agentMode, setAgentMode] = useState<'plan' | 'auto'>(() => {
    try { return localStorage.getItem('agentMode') === 'plan' ? 'plan' : 'auto'; } catch { return 'auto'; }
  });
  useEffect(() => {
    try { localStorage.setItem('agentMode', agentMode); } catch { /* ignore */ }
  }, [agentMode]);

  // Prompt suggestions state
  const [suggestions, setSuggestions] = useState<string[]>([]);

  // Theme picker cards — populated from a list_theme_graphs tool_result (themeOptions payload)
  const [themeOptions, setThemeOptions] = useState<{
    graphId: string | null;
    themes: { nodeId: string; name: string; palette: string[] }[];
  } | null>(null);

  // Subagent progress badge — shown above input while active
  const [subagentProgress, setSubagentProgress] = useState<string | null>(null);

  // Agent avatar state (from props or SSE agent_info event)
  const [agentAvatar, setAgentAvatar] = useState<string | null>(agentAvatarUrl || null);

  // Display graph context from portfolio selection
  const [displayGraphContext, setDisplayGraphContext] = useState<{ id: string; title: string } | null>(null);
  const [previewingGraphContext, setPreviewingGraphContext] = useState(false);

  // Image attachment state
  const [pendingImages, setPendingImages] = useState<ImageAttachment[]>([]);
  const [imageDragActive, setImageDragActive] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  // File attachment state (PDF, text files)
  const [pendingFiles, setPendingFiles] = useState<FileAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const vCardInputRef = useRef<HTMLInputElement>(null);

  // Audio transcription state (same UX as GrokChatPanel)
  const [selectedAudioFile, setSelectedAudioFile] = useState<AudioFileInfo | null>(null);
  const [audioProcessing, setAudioProcessing] = useState(false);
  const [audioTranscriptionStatus, setAudioTranscriptionStatus] = useState('');
  const [audioChunkProgress, setAudioChunkProgress] = useState({ current: 0, total: 0 });
  const [audioAutoDetect, setAudioAutoDetect] = useState(true);
  const [audioLanguage, setAudioLanguage] = useState('no');
  const capabilityWorkflow = deriveCapabilityWorkflow(messages, current);

  const audioLanguageOptions = [
    { code: 'no', label: 'Norwegian' },
    { code: 'en', label: 'English' },
    { code: 'sv', label: 'Swedish' },
    { code: 'da', label: 'Danish' },
    { code: 'de', label: 'German' },
    { code: 'fr', label: 'French' },
    { code: 'es', label: 'Spanish' },
    { code: 'it', label: 'Italian' },
  ];

  // Keep ref in sync for use inside callbacks
  useEffect(() => { sessionIdRef.current = sessionId; }, [sessionId]);

  // --- Manual fix: user clicks "Fix" button in HtmlPreview to send errors to agent ---
  const lastHtmlNodeIdRef = useRef<string | null>(null);
  // Real brand vars from the graph's email-brand node, stashed when opening an email preview so the
  // preview renders the World's actual brand (html-nodes ignore them — they lack {brand*} tokens).
  const lastBrandVarsRef = useRef<Record<string, string> | undefined>(undefined);

  // Transcripts produced on this device, keyed by a short handle (tx_1, tx_2, ...).
  // The transcription body is stripped from the history sent to Claude (it is huge and
  // input tokens dominate cost), so the agent can never quote it back. Instead each
  // transcript keeps a handle that DOES survive stripping, and `save_transcript_to_graph`
  // asks this client to write the stored text into a node — the text never passes
  // through the model at all. Before this, the stripped message pointed the agent at a
  // "Save to Graph" button that did not exist, and the agent asked the user to paste
  // back a transcript that was sitting in the same conversation (2026-09-10).
  const transcriptStoreRef = useRef<Map<string, { title: string; text: string; audioUrl: string; recordingId: string | null; kind?: 'recording' | 'paste' }>>(new Map());
  const transcriptSeqRef = useRef(0);

  // Resolve a `[transcript:tx_N]` handle to the stored text. An unknown or missing handle
  // falls back to the most recent transcript, which is what "save the transcription" means
  // when only one is in play.
  const resolveStoredTranscript = useCallback((handle: string | null) => {
    const store = transcriptStoreRef.current;
    const key = handle && store.has(handle) ? handle : [...store.keys()].pop() || null;
    return key ? { handle: key, entry: store.get(key)! } : null;
  }, []);

  useEffect(() => {
    if (!consoleErrors || consoleErrors.length === 0 || streaming) return;

    onConsoleErrorsHandled?.();

    const nodeRef = lastHtmlNodeIdRef.current;
    const graphRef = lastAgentGraphRef.current || graphId;
    const errorMsg = [
      'The HTML preview is showing these runtime errors:',
      '',
      ...[...new Set(consoleErrors)].map(e => `- ${e}`),
      '',
      ...(nodeRef && graphRef ? [
        `The HTML source is in graph "${graphRef}", node "${nodeRef}".`,
        'Use delegate_to_html_builder to fix these errors. Pass the graphId, nodeId, task description, and consoleErrors.',
      ] : [
        'Use delegate_to_html_builder to fix these errors. Pass the graphId, nodeId (from the error context), task description, and consoleErrors.',
      ]),
    ].join('\n');

    setTimeout(() => sendMessage(errorMsg), 100);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consoleErrors, streaming]);

  // Handle pending graph context from portfolio selection
  useEffect(() => {
    if (!pendingGraphContext) return;
    // Display graph link as a visual reference (doesn't count toward message tokens)
    setDisplayGraphContext(pendingGraphContext);
    setTimeout(() => {
      textareaRef.current?.focus();
      onPendingGraphContextProcessed?.();
    }, 100);
  }, [pendingGraphContext, onPendingGraphContextProcessed]);

  // Load graph list
  useEffect(() => {
    // Without the role header the worker lists PUBLISHED graphs only — drafts never appear.
    fetch(`${KG_API}/getknowgraphsummaries?offset=0&limit=200`, { headers: kgAuthHeaders() })
      .then(r => r.json())
      .then(data => { if (data.results) setGraphs(data.results); })
      .catch(() => {});
  }, []);

  // If the selected graph is not in the fetched list (e.g. user has >200 graphs),
  // fetch its metadata so the dropdown and banner can display its title.
  useEffect(() => {
    if (!graphId) return;
    setGraphs(prev => {
      if (prev.some(g => g.id === graphId)) return prev;
      fetch(`${KG_API}/getknowgraph?id=${encodeURIComponent(graphId)}`, { headers: kgAuthHeaders() })
        .then(r => r.json())
        .then(data => {
          const title = (data.metadata?.title as string) || graphId;
          setGraphs(p => p.some(g => g.id === graphId) ? p : [...p, { id: graphId, title }]);
        })
        .catch(() => {});
      return prev;
    });
  }, [graphId]);

  // Load agent chat sessions
  useEffect(() => {
    if (!userId) return;
    historyFetch('/agent-sessions', userId)
      .then(r => r.json())
      .then(data => {
        const agentSessions = (data.sessions || [])
          .map((s: { id: string; title?: string; updated_at?: string }) => ({
            id: s.id,
            title: s.title || 'Untitled',
            updatedAt: s.updated_at || '',
          }));
        setSessions(agentSessions);
      })
      .catch((err) => console.error('[AgentChat] Failed to load sessions:', err));
  }, [userId]);

  // Load a saved session's messages
  const loadSession = useCallback(async (sid: string) => {
    try {
      const res = await historyFetch(`/messages?sessionId=${sid}&decrypt=1&limit=200`, userId);
      const data = await res.json();
      const loaded: ChatMessage[] = (data.messages || [])
        .reverse()
        .map((m: { role: string; content?: string; proffData?: { toolCalls?: ToolCall[] } }) => ({
          role: m.role as 'user' | 'assistant',
          content: m.content || '',
          toolCalls: m.proffData?.toolCalls || undefined,
        }));
      setMessages(loaded);
      setSessionId(sid);
      setSessionsOpen(false);
    } catch { /* ignore */ }
  }, [userId]);

  // Delete a session
  const deleteSession = useCallback(async (sid: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await historyFetch(`/sessions/${sid}`, userId, { method: 'DELETE' });
      setSessions(prev => prev.filter(s => s.id !== sid));
      if (sessionIdRef.current === sid) { setSessionId(null); setMessages([]); }
    } catch { /* ignore */ }
  }, [userId]);

  // Rename a session
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameSession = useCallback(async (sid: string) => {
    const title = renameValue.trim();
    if (!title) { setRenamingSessionId(null); return; }
    try {
      await historyFetch(`/sessions/${sid}`, userId, { method: 'PATCH', body: JSON.stringify({ title }) });
      setSessions(prev => prev.map(s => s.id === sid ? { ...s, title } : s));
    } catch { /* ignore */ }
    setRenamingSessionId(null);
  }, [userId, renameValue]);

  // Close sessions dropdown on outside click
  useEffect(() => {
    if (!sessionsOpen) return;
    const close = () => setSessionsOpen(false);
    const timer = setTimeout(() => document.addEventListener('click', close), 0);
    return () => { clearTimeout(timer); document.removeEventListener('click', close); };
  }, [sessionsOpen]);

  // Auto-scroll
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, current]);

  // Auto-resize textarea
  const handleInput = useCallback((value: string) => {
    setInput(value);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 200) + 'px';
    }
  }, []);

  // Build copyable log from messages
  const buildLog = useCallback(() => {
    const lines: string[] = [];
    lines.push(`=== Agent Chat Log ===`);
    lines.push(`Time: ${new Date().toISOString()}`);
    // Provider + model belong in the log because tool-selection behaviour differs between them:
    // on 2026-08-17 Grok answered "register a user" by scaffolding and DEPLOYING a duplicate
    // worker instead of calling the existing admin_register_user tool; Haiku called the tool on
    // the first try with the same prompt. Without these two lines the log looks identical either
    // way, and the cause gets misattributed to the wording of the prompt.
    lines.push(`Provider: ${providerOf(model)}`);
    lines.push(`Model: ${model || '(default — chosen by the worker)'}`);
    lines.push(`Graph: ${graphId || '(none)'}`);
    lines.push(`User: ${userId}`);
    lines.push('');

    for (const msg of messages) {
      lines.push(`--- ${msg.role.toUpperCase()} ---`);
      if (msg.modelChoice) {
        lines.push(`  [MODEL] ${msg.modelChoice.model} (${msg.modelChoice.tier || '?'}, ${msg.modelChoice.via || '?'}${msg.modelChoice.reason ? `: ${msg.modelChoice.reason}` : ''})`);
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          lines.push(`  [TOOL] ${tc.tool} (${tc.status})`);
          try { lines.push(`    Input: ${JSON.stringify(tc.input)}`); } catch { /* skip */ }
          if (tc.summary) lines.push(`    Summary: ${tc.summary}`);
          if (tc.result) {
            try { lines.push(`    Result: ${JSON.stringify(tc.result).slice(0, 500)}`); } catch { /* skip */ }
          }
        }
      }
      lines.push(msg.content);
      lines.push('');
    }

    // Include current streaming state if active
    if (current) {
      lines.push(`--- ASSISTANT (streaming) ---`);
      if (current.toolCalls.length > 0) {
        for (const tc of current.toolCalls) {
          lines.push(`  [TOOL] ${tc.tool} (${tc.status})`);
          try { lines.push(`    Input: ${JSON.stringify(tc.input)}`); } catch { /* skip */ }
          if (tc.summary) lines.push(`    Summary: ${tc.summary}`);
          if (tc.result) {
            try { lines.push(`    Result: ${JSON.stringify(tc.result).slice(0, 500)}`); } catch { /* skip */ }
          }
        }
      }
      if (current.text) lines.push(current.text);
      if (current.error) lines.push(`  [ERROR] ${current.error}`);
    }

    return lines.join('\n');
  }, [messages, current, graphId, userId, model]);

  const copyLog = useCallback(() => {
    const log = buildLog();
    navigator.clipboard.writeText(log).then(() => {
      alert('Chat log copied to clipboard!');
    }).catch(() => {
      // Fallback: show in a prompt
      prompt('Copy this log:', log);
    });
  }, [buildLog]);

  // Flatten this session's tool calls, oldest first, for the automation converter. A run that
  // worked is a working automation — its params executed, unlike the ones /automation/build asks
  // Claude to plan against a schema. `result` here is the SSE payload, not the full tool output;
  // logToAutomation is written against that limit.
  const sessionCalls = useCallback((scope: 'session' | 'last' = 'session'): LoggedCall[] => {
    // 'last' starts at the final user message: one request's worth of work, which is what a
    // long session usually means by "make this an automation".
    let from = 0;
    if (scope === 'last') {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (messages[i].role === 'user') { from = i; break; }
      }
    }
    const out: LoggedCall[] = [];
    for (const m of messages.slice(from)) {
      for (const tc of m.toolCalls || []) {
        out.push({ tool: tc.tool, input: tc.input, status: tc.status, result: tc.result });
      }
    }
    return out;
  }, [messages]);

  const automatableCount = useMemo(
    () => sessionCalls('session').filter((c) => c.status === 'success').length,
    [sessionCalls],
  );
  const lastTurnCount = useMemo(
    () => sessionCalls('last').filter((c) => c.status === 'success').length,
    [sessionCalls],
  );
  // Delegated calls in the chosen scope. Each one left intact runs a whole AI subagent on
  // every run of the automation, so the toggle only appears when there is one to decide about.
  const delegateCount = useMemo(
    () => sessionCalls(autoScope).filter((c) => c.status === 'success' && c.tool.startsWith('delegate_to_')).length,
    [sessionCalls, autoScope],
  );

  // The prompt that titles the automation and seeds parameter detection: the request the
  // converted calls belong to, not always the session's first message.
  const automationPrompt = useCallback((scope: 'session' | 'last') => {
    const users = messages.filter((m) => m.role === 'user');
    return (scope === 'last' ? users[users.length - 1] : users[0])?.content;
  }, [messages]);

  const automationOptions = useMemo(() => {
    const contextGraphId = graphId || lastAgentGraphRef.current || undefined;
    return {
      prompt: automationPrompt(autoScope),
      graphTarget: autoGraphTarget,
      contextGraphId,
      contextGraphTitle: graphTitle(graphs.find((g) => g.id === contextGraphId)),
      parameterize: autoParameterize,
      keepReads: autoKeepReads,
      flattenDelegates: autoFlatten,
    };
  }, [automationPrompt, autoScope, autoGraphTarget, autoParameterize, autoKeepReads, autoFlatten, graphId, graphs]);

  // Recomputed on every toggle: pure function, no network, no model.
  const automationPreview = useMemo(
    () => (automationDialog ? logToAutomation(sessionCalls(autoScope), automationOptions) : null),
    [automationDialog, sessionCalls, autoScope, automationOptions],
  );

  const makeAutomation = useCallback(() => {
    if (!onCreateAutomation) return;
    onCreateAutomation(logToAutomation(sessionCalls(autoScope), automationOptions));
    setAutomationDialog(false);
  }, [onCreateAutomation, sessionCalls, autoScope, automationOptions]);

  // Parse SSE stream
  const parseSSE = useCallback(async (
    reader: ReadableStreamDefaultReader<Uint8Array>,
    onEvent: (ev: StreamEvent) => void,
  ) => {
    const decoder = new TextDecoder();
    let buffer = '';
    let currentEvent = '';
    let eventCount = 0;
    let lastEventType = '';
    let gotDone = false;
    const sseStart = Date.now();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('event: ')) {
          currentEvent = line.slice(7);
        } else if (line.startsWith('data: ')) {
          try {
            const data = JSON.parse(line.slice(6));
            eventCount++;
            lastEventType = currentEvent;
            if (currentEvent === 'done') gotDone = true;
            onEvent({ type: currentEvent as StreamEvent['type'], data });
          } catch {
            console.warn('[AgentChat SSE] malformed JSON:', line.slice(6).slice(0, 200));
          }
        }
      }
    }

    const elapsed = ((Date.now() - sseStart) / 1000).toFixed(1);
    console.log(`[AgentChat SSE] stream ended — ${eventCount} events, ${elapsed}s, lastEvent=${lastEventType}, gotDone=${gotDone}`);
    if (!gotDone) {
      console.warn('[AgentChat SSE] stream ended WITHOUT done event — possible timeout or error');
    }
  }, []);

  // ── Audio helpers (ported from GrokChatPanel) ──────────────────

  const getAudioDurationSeconds = useCallback((file: File) => {
    return new Promise<number>((resolve, reject) => {
      try {
        const audio = document.createElement('audio');
        audio.preload = 'metadata';
        audio.onloadedmetadata = () => {
          URL.revokeObjectURL(audio.src);
          resolve(audio.duration || 0);
        };
        audio.onerror = (event) => {
          URL.revokeObjectURL(audio.src);
          reject((event as ErrorEvent).error || new Error('Unable to read audio metadata'));
        };
        audio.src = URL.createObjectURL(file);
      } catch (err) {
        reject(err as Error);
      }
    });
  }, []);

  const formatFileSize = useCallback((bytes: number) => {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
    const value = bytes / Math.pow(1024, exponent);
    return `${value.toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
  }, []);

  const formatDuration = useCallback((seconds: number | null) => {
    if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return 'unknown';
    const totalSeconds = Math.floor(seconds);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    if (hours > 0) {
      return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
  }, []);

  const formatChunkTimestamp = useCallback((seconds = 0) => {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }, []);

  const handleAudioFileSelect = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setAudioTranscriptionStatus('');
    setAudioChunkProgress({ current: 0, total: 0 });

    try {
      const duration = await getAudioDurationSeconds(file).catch(() => null);
      setSelectedAudioFile({
        file,
        name: file.name || 'audio-file',
        size: file.size,
        type: file.type || 'audio/wav',
        duration: typeof duration === 'number' && Number.isFinite(duration) ? duration : null,
      });
      setAudioAutoDetect(true);
      setAudioLanguage('no');
    } catch {
      setSelectedAudioFile(null);
      setAudioTranscriptionStatus('Failed to read audio file');
    }
  }, [getAudioDurationSeconds]);

  const clearSelectedAudio = useCallback(() => {
    setSelectedAudioFile(null);
    setAudioProcessing(false);
    setAudioTranscriptionStatus('');
    setAudioChunkProgress({ current: 0, total: 0 });
  }, []);

  const audioBufferToWavBlob = useCallback((audioBuffer: AudioBuffer) => {
    return new Promise<Blob>((resolve) => {
      const numberOfChannels = audioBuffer.numberOfChannels;
      const sampleRate = audioBuffer.sampleRate;
      const length = audioBuffer.length;
      const buffer = new ArrayBuffer(44 + length * numberOfChannels * 2);
      const view = new DataView(buffer);

      const writeString = (offset: number, str: string) => {
        for (let i = 0; i < str.length; i++) {
          view.setUint8(offset + i, str.charCodeAt(i));
        }
      };

      writeString(0, 'RIFF');
      view.setUint32(4, 36 + length * numberOfChannels * 2, true);
      writeString(8, 'WAVE');
      writeString(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, numberOfChannels, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * numberOfChannels * 2, true);
      view.setUint16(32, numberOfChannels * 2, true);
      view.setUint16(34, 16, true);
      writeString(36, 'data');
      view.setUint32(40, length * numberOfChannels * 2, true);

      let offset = 44;
      for (let i = 0; i < length; i++) {
        for (let channel = 0; channel < numberOfChannels; channel++) {
          const sample = Math.max(-1, Math.min(1, audioBuffer.getChannelData(channel)[i]));
          view.setInt16(offset, sample * 0x7fff, true);
          offset += 2;
        }
      }

      resolve(new Blob([buffer], { type: 'audio/wav' }));
    });
  }, []);

  const splitAudioIntoChunks = useCallback(async (
    file: File,
    chunkDurationSeconds = CHUNK_DURATION_SECONDS,
    onProgress?: (progress: { phase: string; current?: number; total?: number }) => void,
  ) => {
    const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) throw new Error('Browser does not support audio processing');

    const arrayBuffer = await file.arrayBuffer();
    const audioContext = new AudioContextClass();

    try {
      const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);
      const sampleRate = audioBuffer.sampleRate;
      const chunkSamples = chunkDurationSeconds * sampleRate;
      const totalSamples = audioBuffer.length;
      const totalChunks = Math.max(Math.ceil(totalSamples / chunkSamples), 1);

      onProgress?.({ phase: 'info', total: totalChunks });

      const chunks: Array<{ blob: Blob; startTime: number; endTime: number }> = [];
      for (let i = 0; i < totalChunks; i++) {
        const startSample = i * chunkSamples;
        const endSample = Math.min(startSample + chunkSamples, totalSamples);
        const chunkLength = endSample - startSample;
        const chunkBuffer = audioContext.createBuffer(
          audioBuffer.numberOfChannels,
          chunkLength,
          sampleRate,
        );

        for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
          const channelData = audioBuffer.getChannelData(channel);
          const chunkData = chunkBuffer.getChannelData(channel);
          for (let sample = 0; sample < chunkLength; sample++) {
            chunkData[sample] = channelData[startSample + sample];
          }
        }

        const blob = await audioBufferToWavBlob(chunkBuffer);
        chunks.push({
          blob,
          startTime: startSample / sampleRate,
          endTime: endSample / sampleRate,
        });

        onProgress?.({ phase: 'creating', current: i + 1, total: totalChunks });
      }

      return chunks;
    } finally {
      await audioContext.close();
    }
  }, [audioBufferToWavBlob]);

  // languageOverride: an explicit hint (e.g. the agent's `language: "no"`), used instead of
  // the picker state. The agent-driven path used to set audioLanguage state and call straight
  // afterwards, but this callback closes over that state from render — the update never
  // reached it and every agent-requested language hint was dropped (2026-09-10).
  const callWhisperTranscription = useCallback(async (blob: Blob, fileName: string, languageOverride?: string | null) => {
    const whisperLanguage = languageOverride || (!audioAutoDetect && audioLanguage ? audioLanguage : '');
    // The transcription model picked in Model settings (2026-12-06).
    const engine = getStoredTranscribeEngine();
    if (engine === 'cloudflare') return transcribePieceCloudflare(blob, fileName, whisperLanguage, getApiToken() || '');
    const formData = new FormData();
    formData.append('file', blob, fileName);
    formData.append('model', openAiModelFor(engine));
    formData.append('userId', userId);
    if (whisperLanguage) {
      formData.append('language', whisperLanguage);
    }

    // The login token is what lets openai-worker use the person's own OpenAI key; a bare userId
    // is no longer trusted there (2026-11-30).
    const apiToken = getApiToken();
    const response = await fetch(AUDIO_ENDPOINT, {
      method: 'POST',
      headers: apiToken ? { 'X-API-Token': apiToken } : undefined,
      body: formData,
    });

    const payloadText = await response.text();
    let parsed: Record<string, unknown> | null;
    try {
      parsed = JSON.parse(payloadText);
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      const detail = (parsed?.error as string) || (parsed?.message as string) || payloadText || 'Audio transcription failed';
      throw new Error(typeof detail === 'string' ? detail : 'Audio transcription failed');
    }

    return parsed || { text: payloadText };
  }, [userId, audioAutoDetect, audioLanguage]);

  const startAudioTranscription = useCallback(async () => {
    if (!selectedAudioFile || audioProcessing) return;

    setAudioProcessing(true);
    setAudioTranscriptionStatus('Preparing audio...');
    setAudioChunkProgress({ current: 0, total: 0 });

    const { file, name } = selectedAudioFile;

    // Add user message to chat
    const userMsg: ChatMessage = { role: 'user', content: `Transcribe audio: "${name}"` };
    setMessages(prev => [...prev, userMsg]);

    try {
      const duration = selectedAudioFile.duration ?? (await getAudioDurationSeconds(file).catch(() => null));
      const hasDuration = typeof duration === 'number' && Number.isFinite(duration);
      const shouldChunk = hasDuration ? duration > CHUNK_DURATION_SECONDS : file.size > 8 * 1024 * 1024;

      let transcriptText: string;

      if (shouldChunk) {
        // Chunked transcription with progress
        setAudioTranscriptionStatus('Splitting audio into chunks...');
        const chunks = await splitAudioIntoChunks(file, CHUNK_DURATION_SECONDS, (progress) => {
          if (progress.phase === 'creating') {
            setAudioTranscriptionStatus(`Preparing chunk ${progress.current}/${progress.total}...`);
          }
        });

        if (!chunks.length) throw new Error('Audio could not be chunked');

        setAudioChunkProgress({ current: 0, total: chunks.length });
        const segments: string[] = [];
        const baseName = name.includes('.') ? name.substring(0, name.lastIndexOf('.')) : name;

        for (let i = 0; i < chunks.length; i++) {
          setAudioChunkProgress({ current: i + 1, total: chunks.length });
          setAudioTranscriptionStatus(`Processing chunk ${i + 1}/${chunks.length}...`);

          try {
            const chunkResult = await callWhisperTranscription(
              chunks[i].blob,
              `${baseName || 'audio'}_chunk_${i + 1}.wav`,
            );
            const chunkText = ((chunkResult.text as string) || '').trim();
            const chunkLabel = `[${formatChunkTimestamp(chunks[i].startTime)} - ${formatChunkTimestamp(chunks[i].endTime)}]`;
            if (chunkText) {
              segments.push(`${chunkLabel} ${chunkText}`);
            }
            setAudioTranscriptionStatus(`Completed chunk ${i + 1}/${chunks.length}`);
          } catch (error) {
            const chunkLabel = `[${formatChunkTimestamp(chunks[i].startTime)} - ${formatChunkTimestamp(chunks[i].endTime)}]`;
            segments.push(`${chunkLabel} [Error: ${error instanceof Error ? error.message : 'unknown'}]`);
            setAudioTranscriptionStatus(`Chunk ${i + 1}/${chunks.length} failed`);
          }
        }

        transcriptText = segments.join('\n\n');
      } else {
        // Single file transcription
        setAudioTranscriptionStatus('Uploading and transcribing...');
        const result = await callWhisperTranscription(file, name);
        transcriptText = ((result.text as string) || '').trim();
      }

      // Detect language label
      const langLabel = audioAutoDetect ? 'Auto-detected' : (audioLanguageOptions.find(o => o.code === audioLanguage)?.label || audioLanguage);

      // Add assistant message with transcription
      const assistantMsg: ChatMessage = {
        role: 'assistant',
        content: `**Transcription of "${name}"**\nLanguage: ${langLabel}\n\n${transcriptText || '(No speech detected)'}`,
      };
      setMessages(prev => [...prev, assistantMsg]);

      clearSelectedAudio();
    } catch (error) {
      setAudioTranscriptionStatus(`Transcription failed: ${error instanceof Error ? error.message : 'unknown error'}`);
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: `Transcription failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      }]);
    } finally {
      setAudioProcessing(false);
      setAudioTranscriptionStatus('');
      setAudioChunkProgress({ current: 0, total: 0 });
    }
  }, [selectedAudioFile, audioProcessing, userId, audioAutoDetect, audioLanguage, audioLanguageOptions, getAudioDurationSeconds, splitAudioIntoChunks, callWhisperTranscription, formatChunkTimestamp, clearSelectedAudio]);

  // ── Image attachment helpers ──────────────────────────────────────
  // Only a string that IS one web address counts. `includes('imgix.net')` on the whole paste turned a
  // prompt that merely mentioned an imgix logo URL into a broken image attachment named "div>" and
  // threw the text away (nibi.no email template, 2026-09-15).
  const isImageUrl = useCallback((url: string) => /^https?:\/\/\S+$/i.test(url) && (/\.(jpg|jpeg|png|gif|webp|svg|bmp|avif)(\?|#|$)/i.test(url) || /^https?:\/\/[^/\s]*imgix\.net\//i.test(url)), []);

  const addImageFromUrl = useCallback((url: string, label?: string) => {
    setPendingImages(prev => [...prev, { type: 'url', url, label: label || url.split('/').pop() || 'image' }]);
  }, []);

  const addImageFromFile = useCallback(async (file: File) => {
    // Show a temporary preview while uploading
    const tempUrl = URL.createObjectURL(file);
    setPendingImages(prev => [...prev, { type: 'url', url: tempUrl, label: `Uploading ${file.name}...` }]);

    try {
      // Read file as base64
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(',')[1]);
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });

      // Upload to photos API via agent-worker
      // X-API-Token is required: agent-worker signs the photos upload as the caller, and
      // takes the identity from this header rather than from body.userId.
      const apiToken = getApiToken();
      if (!apiToken) throw new Error('Not signed in — log in again to upload an image.');

      const res = await fetch(`${AGENT_API}/upload-image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Token': apiToken },
        body: JSON.stringify({ userId, base64, mediaType: file.type || 'image/png', filename: file.name }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Upload failed' }));
        throw new Error(err.error || `Upload failed (${res.status})`);
      }

      const data = await res.json();
      const imgixUrl = data.url;

      // Replace temp preview with real imgix URL
      setPendingImages(prev => prev.map(img =>
        img.url === tempUrl ? { type: 'url', url: imgixUrl, label: file.name } : img
      ));
    } catch (err) {
      // Remove failed upload from pending and show error
      setPendingImages(prev => prev.filter(img => img.url !== tempUrl));
      const msg = err instanceof Error ? err.message : 'Upload failed';
      setUploadError(msg);
      setTimeout(() => setUploadError(null), 5000);
      console.error('Image upload failed:', err);
    } finally {
      URL.revokeObjectURL(tempUrl);
    }
  }, [userId]);

  const handleImageDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setImageDragActive(false);

    // Check for photos-vegvisr app drag data (application/x-photo-keys or application/x-photo-key)
    const keysJson = e.dataTransfer.getData('application/x-photo-keys');
    const singleKey = e.dataTransfer.getData('application/x-photo-key');
    if (keysJson || singleKey) {
      const keys: string[] = keysJson ? JSON.parse(keysJson) : [singleKey].filter(Boolean);
      for (const key of keys) {
        addImageFromUrl(`https://vegvisr.imgix.net/${key}`, key);
      }
      return;
    }

    // Check for URL drops
    const textData = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
    if (textData) {
      const urls = textData.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
      const imageUrls = urls.filter(u => isImageUrl(u));
      if (imageUrls.length > 0) {
        for (const url of imageUrls) addImageFromUrl(url);
        return;
      }
    }

    // Check for file drops
    const files = Array.from(e.dataTransfer.files || []).filter(f => f.type.startsWith('image/'));
    for (const file of files) addImageFromFile(file);
  }, [addImageFromUrl, addImageFromFile, isImageUrl]);

  const handleImagePaste = useCallback((e: React.ClipboardEvent) => {
    const clipboard = e.clipboardData;
    if (!clipboard) return;

    // Check for pasted image files
    const files: File[] = [];
    for (const item of Array.from(clipboard.items || [])) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      for (const file of files) addImageFromFile(file);
      return;
    }

    // Check for pasted image URL
    const text = clipboard.getData('text/plain');
    if (text && isImageUrl(text.trim())) {
      e.preventDefault();
      addImageFromUrl(text.trim());
    }
  }, [addImageFromFile, addImageFromUrl, isImageUrl]);

  const handleImageFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []).filter(f => f.type.startsWith('image/'));
    for (const file of files) addImageFromFile(file);
    if (e.target) e.target.value = '';
  }, [addImageFromFile]);

  const removeImage = useCallback((index: number) => {
    setPendingImages(prev => prev.filter((_, i) => i !== index));
  }, []);

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    for (const file of files) {
      const isPdf = file.type === 'application/pdf';
      const lowerName = file.name.toLowerCase();
      const isVCard = lowerName.endsWith('.vcf') || lowerName.endsWith('.vcard') || file.type === 'text/vcard';
      const isText = file.type === 'text/plain' || isVCard || lowerName.endsWith('.txt') || lowerName.endsWith('.md') || lowerName.endsWith('.csv') || lowerName.endsWith('.json') || lowerName.endsWith('.xml') || lowerName.endsWith('.html') || lowerName.endsWith('.css') || lowerName.endsWith('.js') || lowerName.endsWith('.ts');
      if (!isPdf && !isText) continue;

      const reader = new FileReader();
      if (isPdf) {
        reader.onload = () => {
          const base64 = (reader.result as string).split(',')[1];
          setPendingFiles(prev => [...prev, {
            name: file.name,
            mediaType: 'application/pdf',
            data: base64,
            size: file.size,
          }]);
        };
        reader.readAsDataURL(file);
      } else {
        reader.onload = () => {
          setPendingFiles(prev => [...prev, {
            name: file.name,
            mediaType: isVCard ? 'text/vcard' : (file.type || 'text/plain'),
            data: reader.result as string,
            size: file.size,
          }]);
          if (isVCard) setInput(prev => prev.trim() || 'Importer kontakten fra den vedlagte vCard-filen.');
        };
        reader.readAsText(file);
      }
    }
    if (e.target) e.target.value = '';
  }, []);

  const handleVCardSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setPendingFiles(prev => [...prev, {
        name: file.name,
        mediaType: 'text/vcard',
        data: reader.result as string,
        size: file.size,
      }]);
      setInput(prev => prev.trim() || 'Importer kontakten fra den vedlagte vCard-filen.');
    };
    reader.readAsText(file);
    e.target.value = '';
  }, []);

  const removeFile = useCallback((index: number) => {
    setPendingFiles(prev => prev.filter((_, i) => i !== index));
  }, []);

  const sendMessage = useCallback(async (overrideText?: string) => {
    const text = (overrideText || input).trim();
    const images = pendingImages;
    const files = pendingFiles;
    if ((!text && images.length === 0 && files.length === 0) || streaming) return;

    setInput('');
    setSuggestions([]);
    setThemeOptions(null);
    setPendingImages([]);
    setPendingFiles([]);
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    setStreaming(true);

    // Lazy session creation
    let activeSession = sessionIdRef.current;
    if (!activeSession) {
      try {
        const sRes = await historyFetch('/sessions', userId, {
          method: 'POST',
          body: JSON.stringify({
            graphId: graphId || null,
            provider: 'agent',
            title: text.slice(0, 60),
          }),
        });
        const sData = await sRes.json();
        activeSession = sData.session?.id || null;
        if (activeSession) {
          setSessionId(activeSession);
          setSessions(prev => [{ id: activeSession!, title: text.slice(0, 60), updatedAt: new Date().toISOString() }, ...prev]);
        }
      } catch { /* continue without persistence */ }
    }

    // A wall of pasted text must not travel through the model. An 80 KB transcript pasted into one
    // turn blew past the edge timeout twice on 2026-09-12 and never reached a node. Hold the body in
    // this browser under the SAME tx_N handle transcriptions use, send a short stand-in, and let
    // save_transcript_to_graph place it — one mechanism, not two (L57).
    const heldPaste = holdLargePaste(text, `tx_${transcriptSeqRef.current + 1}`);
    if (heldPaste) {
      transcriptSeqRef.current += 1;
      transcriptStoreRef.current.set(heldPaste.handle, {
        title: heldPaste.title, text: heldPaste.text, audioUrl: '', recordingId: null, kind: 'paste',
      });
    }

    const fileLabel = files.length > 0 ? `(${files.map(f => f.name).join(', ')} attached)` : '';
    const contentLabel = heldPaste
      ? heldPaste.standIn
      : (text || (images.length > 0 ? '(image attached)' : fileLabel || '(file attached)'));
    const userMsg: ChatMessage = { role: 'user', content: contentLabel, images: images.length > 0 ? images : undefined, files: files.length > 0 ? files : undefined };
    const updatedMessages = [...messages, userMsg];
    setMessages(updatedMessages);

    // Build multimodal content for the API when images or files are present
    const apiMessages = updatedMessages.map(m => {
      // Strip transcription body from messages sent to Claude — saves tokens.
      // The text stays in this browser and is placed via save_transcript_to_graph.
      if (m.role === 'assistant' && typeof m.content === 'string' && m.content.startsWith('**Audio Transcription**')) {
        // The body is stripped (huge, and input tokens dominate cost) but the first line
        // carries the [transcript:tx_N] handle. Name the tool that acts on that handle —
        // this used to point at a "Save to Graph" button that does not exist, so the agent
        // had no way to reach the text and asked the user to paste it back (2026-09-10).
        const firstNewline = m.content.indexOf('\n\n');
        const summary = firstNewline > 0 ? m.content.slice(0, firstNewline) : m.content.slice(0, 120);
        return {
          role: m.role,
          content: summary + '\n\n(Full transcription text is held in the user\'s browser, not here. To put it in a node, call save_transcript_to_graph with the transcript id shown above — never ask the user to paste the text.)',
        };
      }
      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        // Faithful action record for ALL tools (the memory fix) + the structured
        // capability context for the 3 workflow tools that still need their fields.
        const actionRecord = buildToolActionRecord(m.toolCalls);
        const capabilityToolContext = m.toolCalls
          .map(getCapabilityToolContext)
          .filter((value): value is string => Boolean(value))
          .join('\n');
        const extra = [actionRecord, capabilityToolContext].filter(Boolean).join('\n\n');
        const contentWithToolContext = extra
          ? `${m.content || 'Tool-assisted assistant turn.'}\n\n${extra}`
          : m.content;
        return { role: m.role, content: contentWithToolContext };
      }
      const hasImages = m.images && m.images.length > 0;
      const hasFiles = m.files && m.files.length > 0;
      if (hasImages || hasFiles) {
        const contentBlocks: unknown[] = [];

        // Add image blocks
        if (m.images) {
          for (const img of m.images) {
            contentBlocks.push({ type: 'image', source: { type: 'url', url: img.url } });
          }
        }

        // Add file blocks (PDF as document, text inline)
        if (m.files) {
          for (const file of m.files) {
            if (file.mediaType === 'application/pdf') {
              contentBlocks.push({
                type: 'document',
                source: { type: 'base64', media_type: 'application/pdf', data: file.data },
              });
            } else {
              // Text files: include content inline
              contentBlocks.push({
                type: 'text',
                text: `--- File: ${file.name} ---\n${file.data}\n--- End of ${file.name} ---`,
              });
            }
          }
        }

        // Add user text
        const imageMeta = m.images ? m.images.map((img, i) =>
          `[Image ${i + 1}: ${img.url} — use this URL for graph nodes (type: markdown-image, path: "${img.url}")]`
        ).join('\n') : '';
        const fileMeta = m.files ? m.files.map((f, i) =>
          `[File ${i + 1}: ${f.name} (${(f.size / 1024).toFixed(1)} KB)]`
        ).join('\n') : '';
        const meta = [imageMeta, fileMeta].filter(Boolean).join('\n');
        const userText = m.content || (hasImages ? 'What do you see in this image?' : 'Please analyze the attached file(s).');
        contentBlocks.push({ type: 'text', text: meta ? `${meta}\n\n${userText}` : userText });
        return { role: m.role, content: contentBlocks };
      }
      return { role: m.role, content: m.content };
    });

    // Persist user message
    if (activeSession) {
      historyFetch('/messages', userId, {
        method: 'POST',
        body: JSON.stringify({ sessionId: activeSession, role: 'user', content: heldPaste ? heldPaste.standIn : (text || '(image attached)') }),
      }).catch(() => {});
    }

    const state: AssistantState = { text: '', toolCalls: [], thinking: false };
    setCurrent(state);

    let finalToolCalls: ToolCall[] = [];
    let finalModelChoice: ModelChoice | undefined;
    // A QUEUE, not a single slot. The agent routinely fires one transcribe_audio per
    // recording in the same turn; with a single slot each tool_result overwrote the
    // previous one and only the last recording was ever transcribed (2026-09-10).
    const pendingClientTranscriptions: ClientTranscriptionJob[] = [];
    let pendingTranscriptSave: { transcriptId: string | null; graphId: string | null; graphTitle: string | null; nodeLabel: string | null } | null = null;
    let pendingMeetingGraph: { transcriptId: string | null; recordingName: string | null; playUrl: string | null; targetLanguage: string | null; metaArea: string | null } | null = null;

    const abort = new AbortController();
    abortRef.current = abort;

    try {
      // Detect @botname at the start of the message
      const botMention = text.match(/^@(\S+)\s*([\s\S]*)$/);
      const mentionedBot = botMention ? bots.find(b => b.username.toLowerCase() === botMention[1].toLowerCase()) : null;
      const botMessage = mentionedBot ? (botMention![2] || '').trim() || text : null;
      console.log('[AgentChat] bot detection:', { text: text.slice(0, 50), botsLoaded: bots.length, botMention: botMention?.[1], mentionedBot: mentionedBot?.username, botMessage, routeTo: mentionedBot ? '/bot-chat' : '/chat' });

      // ── Local Ollama path ──────────────────────────────────────────────────
      if (model?.startsWith('ollama/')) {
        const ollamaModel = model.replace('ollama/', '');
        const KG_BASE = 'https://knowledge.vegvisr.org';

        // KG tool definitions (Ollama / OpenAI function-calling format)
        const ollamaTools = [
          {
            type: 'function',
            function: {
              name: 'create_graph',
              description: 'Create a new knowledge graph. The graph ID is assigned automatically — do not choose one.',
              parameters: {
                type: 'object',
                properties: {
                  title: { type: 'string', description: 'Title of the graph' },
                  description: { type: 'string', description: 'Short description (optional)' },
                },
                required: ['title'],
              },
            },
          },
          {
            type: 'function',
            function: {
              name: 'create_node',
              description: 'Add a fulltext node (markdown content) to an existing knowledge graph',
              parameters: {
                type: 'object',
                properties: {
                  graphId: { type: 'string', description: 'The graph ID to add the node to' },
                  label: { type: 'string', description: 'Title/label for the node' },
                  content: { type: 'string', description: 'Markdown content for the node' },
                },
                required: ['graphId', 'label', 'content'],
              },
            },
          },
          {
            type: 'function',
            function: {
              name: 'read_graph',
              description: 'Read the contents of an existing knowledge graph by its ID',
              parameters: {
                type: 'object',
                properties: {
                  graphId: { type: 'string', description: 'The ID of the graph to read' },
                },
                required: ['graphId'],
              },
            },
          },
        ];

        // Auto-load Gemma Rules graph as system context (best-effort, silent on failure)
        let rulesSystemMessage = '';
        try {
          const rulesRes = await fetch(`${KG_BASE}/getknowgraph?id=gemma_rules`, { headers: kgAuthHeaders() });
          if (rulesRes.ok) {
            const rulesGraph = await rulesRes.json() as { nodes?: Array<{ label?: string; info?: string }> };
            const ruleNodes = (rulesGraph.nodes || [])
              .filter(n => n.info)
              .map(n => `### ${n.label || 'Rule'}\n${n.info}`)
              .join('\n\n');
            if (ruleNodes) {
              rulesSystemMessage = `You are an AI agent with the following operating rules:\n\n${ruleNodes}\n\nFollow these rules for every response.`;
            }
          }
        } catch { /* rules graph not found — proceed without */ }

        // Flatten messages for Ollama (no multimodal blocks)
        const ollamaMessages: Array<{ role: string; content: string }> = apiMessages.map(m => ({
          role: m.role as string,
          content: Array.isArray(m.content)
            ? (m.content as Array<{ type: string; text?: string }>).map(c => c.text ?? '').join('')
            : (m.content as string),
        }));

        // Prepend rules as system message if loaded
        if (rulesSystemMessage) {
          ollamaMessages.unshift({ role: 'system', content: rulesSystemMessage });
        }

        // Agentic loop — up to 5 turns to handle tool calls
        let assistantText = '';
        let toolCallsForUI: ToolCall[] = [];

        for (let turn = 0; turn < 5; turn++) {
          setCurrent({ text: assistantText, toolCalls: toolCallsForUI, thinking: turn > 0 });

          const ollamaRes = await fetch('http://localhost:11434/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: ollamaModel, messages: ollamaMessages, tools: ollamaTools, stream: false }),
            signal: abort.signal,
          });

          if (!ollamaRes.ok) throw new Error(`Ollama request failed: ${ollamaRes.status}. Is Ollama running at localhost:11434?`);

          const ollamaData = await ollamaRes.json() as {
            message: {
              role: string;
              content: string;
              tool_calls?: Array<{ function: { name: string; arguments: Record<string, unknown> } }>;
            };
          };

          const msg = ollamaData.message;
          // Add assistant turn to conversation history
          ollamaMessages.push({ role: msg.role, content: msg.content || '' });

          // No tool calls → final text answer
          if (!msg.tool_calls || msg.tool_calls.length === 0) {
            assistantText = msg.content || '';
            setCurrent({ text: assistantText, toolCalls: toolCallsForUI, thinking: false });
            break;
          }

          // Execute each tool call against the KG API
          for (const tc of msg.tool_calls) {
            const { name, arguments: args } = tc.function;
            const tcId = `tc_${Date.now()}_${toolCallsForUI.length}`;
            toolCallsForUI = [...toolCallsForUI, { id: tcId, tool: name, input: args, status: 'running' }];
            setCurrent({ text: '', toolCalls: toolCallsForUI, thinking: false });

            let toolResult: Record<string, unknown>;
            try {
              if (name === 'create_graph') {
                const graphId = `graph_${Date.now()}`;
                const kgRes = await fetch(`${KG_BASE}/saveGraphWithHistory`, {
                  method: 'POST',
                  headers: kgJsonHeaders(),
                  body: JSON.stringify({
                    id: graphId,
                    graphData: {
                      nodes: [],
                      edges: [],
                      metadata: { title: args.title as string, description: (args.description as string) || '', metaArea: 'GENERAL' },
                    },
                    override: true,
                  }),
                });
                const kgData = await kgRes.json() as Record<string, unknown>;
                toolResult = { success: true, graphId, ...kgData };
                lastAgentGraphRef.current = graphId;
                onGraphChange(graphId);
              } else if (name === 'create_node') {
                const nodeId = `node_${Date.now()}`;
                const kgRes = await fetch(`${KG_BASE}/addNode`, {
                  method: 'POST',
                  headers: kgJsonHeaders(),
                  body: JSON.stringify({
                    graphId: args.graphId,
                    node: { id: nodeId, label: args.label, type: 'fulltext', info: args.content, visible: true, position: { x: 0, y: 0 } },
                  }),
                });
                const kgData = await kgRes.json() as Record<string, unknown>;
                toolResult = { success: true, nodeId, ...kgData };
              } else if (name === 'read_graph') {
                const kgRes = await fetch(`${KG_BASE}/getknowgraph?id=${encodeURIComponent(args.graphId as string)}`, { headers: kgAuthHeaders() });
                const kgData = await kgRes.json() as { nodes?: unknown[]; edges?: unknown[]; metadata?: Record<string, unknown> };
                const nodeSummaries = (kgData.nodes || []).map((n: unknown) => {
                  const node = n as Record<string, unknown>;
                  return { id: node.id, label: node.label, type: node.type, info: typeof node.info === 'string' ? node.info.slice(0, 500) : '' };
                });
                toolResult = { success: true, graphId: args.graphId, metadata: kgData.metadata, nodes: nodeSummaries };
              } else {
                toolResult = { error: `Unknown tool: ${name}` };
              }
            } catch (toolErr) {
              toolResult = { error: toolErr instanceof Error ? toolErr.message : String(toolErr) };
            }

            // Update tool status in UI
            const tcStatus: 'success' | 'error' = toolResult.error ? 'error' : 'success';
            const tcSummary = toolResult.error ? String(toolResult.error)
              : toolResult.graphId && name === 'create_graph' ? `Created graph: ${toolResult.graphId}`
              : toolResult.nodeId ? `Created node: ${toolResult.nodeId}`
              : name === 'read_graph' ? `Read graph: ${args.graphId} (${(toolResult.nodes as unknown[])?.length ?? 0} nodes)`
              : 'Done';
            toolCallsForUI = toolCallsForUI.map(t => t.id === tcId ? { ...t, status: tcStatus, summary: tcSummary } : t);
            setCurrent({ text: '', toolCalls: toolCallsForUI, thinking: false });

            // Feed tool result back into the conversation
            ollamaMessages.push({ role: 'tool', content: JSON.stringify(toolResult) });
          }
        }

        setMessages(prev => [...prev, { role: 'assistant', content: assistantText, toolCalls: toolCallsForUI.length > 0 ? toolCallsForUI : undefined }]);
        if (activeSession) {
          historyFetch('/messages', userId, {
            method: 'POST',
            body: JSON.stringify({ sessionId: activeSession, role: 'assistant', content: assistantText, provider: 'ollama' }),
          }).catch(() => {});
        }

        abortRef.current = null;
        setCurrent(null);
        setStreaming(false);
        setSubagentProgress(null);
        return;
      }
      // ── End Ollama path ────────────────────────────────────────────────────

      const res = mentionedBot ? await fetch(`${AGENT_API}/bot-chat`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          // /bot-chat answers only a signed-in caller (2026-11-23).
          authToken: getApiToken() || undefined,
          botId: mentionedBot.id,
          message: botMessage,
          conversationHistory: messages.filter(m => !m.images).map(m => ({ role: m.role, content: m.content })),
        }),
        signal: abort.signal,
      }) : await fetch(`${AGENT_API}/chat`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          messages: apiMessages,
          mode: agentMode,
          workContext: activeContext ? {
            title: activeContext.title,
            description: activeContext.description || '',
            capabilities: (activeContext.capabilities || []).map(c => ({ name: c.name, summary: c.summary })),
          } : undefined,
          graphId: lastAgentGraphRef.current || graphId || undefined,
          agentId: agentId || undefined,
          activeHtmlNodeId: lastHtmlNodeIdRef.current || undefined,
          model: model || undefined,
          // The transcription model picked in Model settings; applied to transcribe_contact_recording.
          transcribeEngine: getStoredTranscribeEngine() || undefined,
          // Pass auth token explicitly so agent can call authenticated tools
          authToken: (() => {
            try {
              const user = JSON.parse(localStorage.getItem('user') || '{}');
              return user.emailVerificationToken || '';
            } catch {
              return '';
            }
          })(),
        }),
        signal: abort.signal,
      });

      if (!res.ok) {
        let errMsg = `Request failed: ${res.status}`;
        try {
          const err = await res.json();
          const e = err.error;
          errMsg = typeof e === 'string' ? e : (e && typeof e === 'object' ? JSON.stringify(e) : errMsg);
        } catch { /* use default */ }
        throw new Error(errMsg);
      }

      const reader = res.body!.getReader();
      let assistantText = '';

      await parseSSE(reader, (ev) => {
        // Auto-switch graph context when agent reads or creates in a graph
        if (ev.type === 'tool_call') {
          const toolName = ev.data.tool as string;
          const inp = ev.data.input as Record<string, unknown>;
          if (inp.graphId && typeof inp.graphId === 'string') {
            if (['read_graph', 'read_graph_content', 'create_graph', 'create_html_node', 'create_node', 'create_html_from_template', 'edit_html_node'].includes(toolName)) {
              lastAgentGraphRef.current = inp.graphId as string;
              onGraphChange(inp.graphId as string);
            }
          }
        }

        // The graph context must follow the agent even when a tool reports FAILURE, and even when
        // no preview pane is mounted. All of this used to live inside the `success && onPreview`
        // gate below: a create that came back success:false (the kg-subagent called a correctly
        // created EMPTY graph a failed task) therefore never switched the selection. The next turn
        // was posted with the OLD graphId, the agent wrote into the previous graph, and then told
        // the user the context was correct (2026-09-12).
        if (ev.type === 'tool_result') {
          const toolName = ev.data.tool as string;
          const resultGraphId = (ev.data as Record<string, unknown>).graphId as string | undefined;
          const GRAPH_CONTEXT_TOOLS = [
            'create_graph', 'delegate_to_kg', 'delegate_to_video', 'delegate_to_meeting_graph',
            'delegate_to_youtube_graph', 'create_html_node', 'create_html_from_template',
          ];
          if (resultGraphId && GRAPH_CONTEXT_TOOLS.includes(toolName) && lastAgentGraphRef.current !== resultGraphId) {
            lastAgentGraphRef.current = resultGraphId;
            onGraphChange(resultGraphId);
          }
        }

        // Auto-open preview when an HTML node is created or patched
        // Also enable the dev loop so console errors get fed back to the agent
        if (ev.type === 'tool_result' && ev.data.success && onPreview) {
          const toolName = ev.data.tool as string;
          if (toolName === 'create_html_node' || toolName === 'create_html_from_template') {
            // Read nodeId from result first (executor may auto-generate it), fall back to input
            const resultNodeId = (ev.data as Record<string, unknown>).nodeId as string | undefined;
            const resultGraphId = ((ev.data as Record<string, unknown>).graphId as string) || lastAgentGraphRef.current || null;
            if (resultNodeId) { lastHtmlNodeIdRef.current = resultNodeId; onActiveHtmlNode?.(resultNodeId, resultGraphId); }
            setCurrent(prev => {
              if (!prev) return prev;
              const tc = [...prev.toolCalls].reverse().find(t => t.tool === toolName && t.status === 'running');
              if (tc) {
                const inp = tc.input as Record<string, unknown>;
                if (!resultNodeId && inp.nodeId) { lastHtmlNodeIdRef.current = inp.nodeId as string; onActiveHtmlNode?.(inp.nodeId as string, (inp.graphId as string) || lastAgentGraphRef.current || null); }
                const html = (inp.htmlContent || inp.content || inp.info || '') as string;
                if (html) setTimeout(() => onPreview(html), 0);
              }
              return prev;
            });
          } else if (toolName === 'set_world_email_template') {
            // Email templates reuse the html-node editor: open the email BODY in HtmlPreview,
            // pinned to the email-template node so an edit saves back to node.info (the body).
            const rd = ev.data as Record<string, unknown>;
            const nId = rd.nodeId as string | undefined;
            const gId = (rd.graphId as string) || lastAgentGraphRef.current || null;
            const html = rd.html as string | undefined;
            if (nId) { lastHtmlNodeIdRef.current = nId; onActiveHtmlNode?.(nId, gId); }
            if (html) setTimeout(() => onPreview(html), 0);
          } else if (toolName === 'patch_node') {
            setCurrent(prev => {
              if (!prev) return prev;
              const tc = [...prev.toolCalls].reverse().find(t => t.tool === 'patch_node' && t.status === 'running');
              if (tc) {
                const inp = tc.input as Record<string, unknown>;
                if (inp.nodeId) { lastHtmlNodeIdRef.current = inp.nodeId as string; onActiveHtmlNode?.(inp.nodeId as string, (inp.graphId as string) || lastAgentGraphRef.current || null); }
                const flds = (inp.fields || {}) as Record<string, unknown>;
                const html = flds.info as string;
                if (html && html.includes('<html')) setTimeout(() => onPreview(html), 0);
              }
              return prev;
            });
          } else if (toolName === 'edit_html_node' || toolName === 'replace_html_section' ||
                     toolName === 'append_to_section' || toolName === 'insert_html_at' ||
                     toolName === 'insert_in_element' || toolName === 'move_html_element' ||
                     toolName === 'remove_html_element' || toolName === 'apply_layout' ||
                     toolName === 'apply_tabs' || toolName === 'add_tab' ||
                     toolName === 'translate_html_node' || toolName === 'insert_component' ||
                     toolName === 'fill_slot_with_component' || toolName === 'bind_node_text') {
            const resultData = ev.data as Record<string, unknown>;
            if (resultData.nodeId) { lastHtmlNodeIdRef.current = resultData.nodeId as string; onActiveHtmlNode?.(resultData.nodeId as string, (resultData.graphId as string) || lastAgentGraphRef.current || null); }
            const updatedHtml = resultData.updatedHtml as string;
            if (updatedHtml && updatedHtml.includes('<html')) {
              setTimeout(() => onPreview(updatedHtml), 0);
            } else {
              // updatedHtml not in the SSE payload — refetch the node so the preview always
              // reflects the edit (replace_html_section landed but may not carry updatedHtml).
              const gId = (resultData.graphId || graphId || lastAgentGraphRef.current) as string | undefined;
              const nId = (resultData.nodeId || lastHtmlNodeIdRef.current) as string | undefined;
              if (gId && nId) {
                fetch(`https://knowledge.vegvisr.org/getknowgraph?id=${encodeURIComponent(gId)}`, { headers: kgAuthHeaders() })
                  .then(r => r.json())
                  .then(graph => {
                    const node = (graph.nodes || []).find((n: Record<string, unknown>) => n.id === nId);
                    if (node?.info && typeof node.info === 'string' && (node.info as string).includes('<html')) {
                      setTimeout(() => onPreview(node.info as string), 0);
                    }
                  })
                  .catch(() => {});
              }
            }
          } else if (toolName === 'delegate_to_html_builder') {
            const resultData = ev.data as Record<string, unknown>;
            const subNodeId = resultData.nodeId as string;
            const subGraphId = resultData.graphId as string;
            if (subNodeId) { lastHtmlNodeIdRef.current = subNodeId; onActiveHtmlNode?.(subNodeId, subGraphId || null); }
            if (subGraphId) { lastAgentGraphRef.current = subGraphId; onGraphChange(subGraphId); }
            // Fetch the updated HTML from the node to show in preview
            if (subGraphId && subNodeId) {
              fetch(`https://knowledge.vegvisr.org/getknowgraph?id=${encodeURIComponent(subGraphId)}`, { headers: kgAuthHeaders() })
                .then(r => r.json())
                .then(graph => {
                  const node = (graph.nodes || []).find((n: Record<string, unknown>) => n.id === subNodeId);
                  if (node?.info && typeof node.info === 'string' && node.info.includes('<html')) {
                    setTimeout(() => onPreview(node.info as string), 0);
                  }
                })
                .catch(() => {});
            }
          } else if (toolName === 'read_node') {
            // Auto-open preview when the user reads an html-node ("les html-node og vis
            // den i preview"). read_node's SSE payload carries graphId but not the node's
            // html or type, so pull nodeId from the running tool call's input and fetch the
            // node — mirrors the delegate_to_html_builder branch. Only html-nodes preview;
            // reading any other node type is a no-op here.
            const readGraphId = (ev.data as Record<string, unknown>).graphId as string | undefined;
            setCurrent(prev => {
              if (!prev) return prev;
              const tc = [...prev.toolCalls].reverse().find(t => t.tool === 'read_node' && t.status === 'running');
              if (tc) {
                const inp = tc.input as Record<string, unknown>;
                const gId = (readGraphId || inp.graphId) as string;
                const nId = inp.nodeId as string;
                if (gId && nId) {
                  fetch(`https://knowledge.vegvisr.org/getknowgraph?id=${encodeURIComponent(gId)}`, { headers: kgAuthHeaders() })
                    .then(r => r.json())
                    .then(graph => {
                      const node = (graph.nodes || []).find((n: Record<string, unknown>) => n.id === nId);
                      if (node?.info && typeof node.info === 'string' && (node.type === 'html-node' || (node.info as string).includes('<html'))) {
                        lastAgentGraphRef.current = gId;
                        lastHtmlNodeIdRef.current = nId;
                        onActiveHtmlNode?.(nId, gId);
                        onGraphChange(gId); // set the graph context so the preview gets graphId → Versions/Edit buttons render
                        setTimeout(() => onPreview(node.info as string), 0);
                      }
                    })
                    .catch(() => {});
                }
              }
              return prev;
            });
          } else if (toolName === 'delegate_to_kg' || toolName === 'delegate_to_video') {
            // Track graphId from KG/video delegation results so the dropdown stays in sync
            const resultData = ev.data as Record<string, unknown>;
            const subGraphId = resultData.graphId as string;
            if (subGraphId) { lastAgentGraphRef.current = subGraphId; onGraphChange(subGraphId); }
          } else if (toolName === 'create_vemotion_project') {
            // Inject a preview card when a VEmotion project is created
            const resultData = ev.data as Record<string, unknown>;
            const projectId = (resultData.projectId || (resultData.project as Record<string, unknown>)?.projectId) as string | undefined;
            if (projectId) {
              setTimeout(() => {
                setMessages(prev => [...prev, {
                  role: 'assistant',
                  content: `🎬 **Preview your VEmotion project:**\n\n[Open in VEmotion](https://vemotion.vegvisr.org?projectId=${projectId})`,
                }]);
              }, 0);
            }
          }
        }

        // DEFENSE-IN-DEPTH (L36): always refresh the preview from the REAL node after any
        // html-builder/edit run, even when the tool reports failure. The builder can run
        // out of turns AFTER its edit already landed (success:false); without this the
        // preview stays stale and the user sees an old page while the node has changed —
        // which reads as the agent lying. The success:true path is handled above; this
        // covers the failure/partial path so the preview always shows the truth.
        if (ev.type === 'tool_result' && !ev.data.success && onPreview &&
            (ev.data.tool === 'delegate_to_html_builder' || ev.data.tool === 'replace_html_section' || ev.data.tool === 'edit_html_node' ||
             ev.data.tool === 'append_to_section' || ev.data.tool === 'insert_html_at' || ev.data.tool === 'insert_in_element' ||
             ev.data.tool === 'move_html_element' || ev.data.tool === 'remove_html_element' || ev.data.tool === 'apply_layout' ||
             ev.data.tool === 'apply_tabs' || ev.data.tool === 'add_tab' ||
             ev.data.tool === 'translate_html_node')) {
          const rd = ev.data as Record<string, unknown>;
          const gId = (rd.graphId || graphId || lastAgentGraphRef.current) as string | undefined;
          const nId = (rd.nodeId || lastHtmlNodeIdRef.current) as string | undefined;
          if (gId && nId) {
            fetch(`https://knowledge.vegvisr.org/getknowgraph?id=${encodeURIComponent(gId)}`, { headers: kgAuthHeaders() })
              .then(r => r.json())
              .then(graph => {
                const node = (graph.nodes || []).find((n: Record<string, unknown>) => n.id === nId);
                if (node?.info && typeof node.info === 'string' && (node.type === 'html-node' || (node.info as string).includes('<html'))) {
                  lastHtmlNodeIdRef.current = nId;
                  onActiveHtmlNode?.(nId, gId ?? null);
                  setTimeout(() => onPreview(node.info as string), 0);
                }
              })
              .catch(() => {});
          }
        }

        // Detect clientSideRequired from transcribe_audio tool result. Every such result in
        // the turn is queued; they are transcribed one after another below.
        if (ev.type === 'tool_result' && ev.data.tool === 'transcribe_audio' && ev.data.clientSideRequired) {
          const jobUrl = ev.data.audioUrl as string;
          if (jobUrl && !pendingClientTranscriptions.some(j => j.audioUrl === jobUrl)) {
            pendingClientTranscriptions.push({
              audioUrl: jobUrl,
              recordingId: (ev.data.recordingId as string) || null,
              displayName: (ev.data.displayName as string) || null,
              language: (ev.data.language as string) || null,
              saveToGraph: !!ev.data.saveToGraph,
              graphTitle: (ev.data.graphTitle as string) || null,
            });
          }
        }

        // Detect a meeting-graph directive: the subagent must READ the transcript to structure
        // it, so unlike a plain save this one posts the stored text to the worker.
        if (ev.type === 'tool_result' && ev.data.tool === 'delegate_to_meeting_graph' && ev.data.clientSideMeetingGraph) {
          pendingMeetingGraph = {
            transcriptId: (ev.data.transcriptId as string) || null,
            recordingName: (ev.data.recordingName as string) || null,
            playUrl: (ev.data.playUrl as string) || null,
            targetLanguage: (ev.data.targetLanguage as string) || null,
            metaArea: (ev.data.metaArea as string) || null,
          };
        }

        // Detect a save-transcript directive: the agent wants a transcript that already
        // exists on this device written into a node. The text never leaves the browser.
        if (ev.type === 'tool_result' && ev.data.tool === 'save_transcript_to_graph' && ev.data.clientSideSaveTranscript) {
          pendingTranscriptSave = {
            transcriptId: (ev.data.transcriptId as string) || null,
            graphId: (ev.data.graphId as string) || null,
            graphTitle: (ev.data.graphTitle as string) || null,
            nodeLabel: (ev.data.nodeLabel as string) || null,
          };
        }

        // Accumulate text OUTSIDE setCurrent so it's available immediately for finalization
        // (React 18 batches state updaters — they may not run before parseSSE returns)
        if (ev.type === 'text') {
          const content = ev.data.content;
          assistantText += typeof content === 'string' ? content : JSON.stringify(content);
        }

        setCurrent(prev => {
          if (!prev) return prev;
          const next = { ...prev, toolCalls: [...prev.toolCalls] };

          switch (ev.type) {
            case 'thinking':
              next.thinking = true;
              break;

            case 'model_choice':
              if (typeof ev.data.model === 'string') next.modelChoice = ev.data as unknown as ModelChoice;
              break;

            case 'tool_call':
              next.thinking = false;
              next.toolCalls.push({
                id: `tc_${Date.now()}_${next.toolCalls.length}`,
                callId: typeof ev.data.callId === 'string' ? ev.data.callId : undefined,
                tool: ev.data.tool as string,
                input: ev.data.input,
                status: 'running',
              });
              break;

            case 'tool_progress': {
              const progressTool = ev.data.tool as string;
              const progressMsg = ev.data.message as string;
              if (
                progressTool === 'delegate_to_html_builder' ||
                progressTool === 'delegate_to_kg' ||
                progressTool === 'delegate_to_youtube_graph'
              ) {
                setSubagentProgress(progressMsg);
              }
              const pi = findToolCallIndex(next.toolCalls, ev.data.callId, progressTool);
              if (pi !== -1) next.toolCalls[pi] = { ...next.toolCalls[pi], progress: progressMsg };
              break;
            }

            case 'tool_result': {
              const tool = ev.data.tool as string;
              const ri = findToolCallIndex(next.toolCalls, ev.data.callId, tool);
              if (ri !== -1) {
                next.toolCalls[ri] = {
                  ...next.toolCalls[ri],
                  status: ev.data.success ? 'success' : 'error',
                  summary: (ev.data.summary as string) || undefined,
                  result: ev.data,
                  progress: undefined,
                };
              }
              break;
            }

            case 'text':
              next.thinking = false;
              next.text = assistantText;
              break;

            case 'error':
              next.thinking = false;
              {
                const errVal = ev.data.error;
                next.error = typeof errVal === 'string' ? errVal
                  : (errVal && typeof errVal === 'object' && 'message' in errVal) ? String((errVal as { message: unknown }).message)
                  : JSON.stringify(errVal);
              }
              break;
          }

          // Keep a copy of tool calls for finalization
          finalToolCalls = next.toolCalls;
          finalModelChoice = next.modelChoice;
          return next;
        });

        // Handle agent_info event (avatar, etc.)
        if (ev.type === 'agent_info' && ev.data.avatarUrl) {
          setAgentAvatar(ev.data.avatarUrl as string);
        }

        // Handle suggestions event outside setCurrent (separate state)
        if (ev.type === 'suggestions' && Array.isArray(ev.data.suggestions)) {
          setSuggestions(ev.data.suggestions as string[]);
        }

        // Theme picker: list_theme_graphs (graph) tool_result carries themeOptions → render cards
        if (ev.type === 'tool_result' && ev.data.themeOptions) {
          const to = ev.data.themeOptions as {
            graphId: string | null;
            themes: { nodeId: string; name: string; palette: string[] }[];
          };
          if (Array.isArray(to.themes) && to.themes.length > 0) setThemeOptions(to);
        }
      });

      // Finalize: move current into messages — preserve tool calls AND text
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: assistantText,
        toolCalls: finalToolCalls.length > 0 ? finalToolCalls : undefined,
        modelChoice: finalModelChoice,
      }]);

      // Persist assistant message with tool metadata
      if (activeSession) {
        historyFetch('/messages', userId, {
          method: 'POST',
          body: JSON.stringify({
            sessionId: activeSession,
            role: 'assistant',
            content: assistantText,
            provider: 'agent',
            proffData: finalToolCalls.length > 0 ? { toolCalls: finalToolCalls } : null,
          }),
        }).catch(() => {});
      }

      // Handle client-side transcription. The agent emits one transcribe_audio per recording;
      // every one of them is queued above and they run SEQUENTIALLY here — that is the "one by
      // one" behaviour. When saveToGraph was requested they are collected into ONE new graph
      // with a fulltext node per recording, rather than a graph per recording.
      const txJobs = pendingClientTranscriptions as ClientTranscriptionJob[];
      if (txJobs.length > 0) {
        const wantsGraph = txJobs.some(j => j.saveToGraph);
        const graphNodes: { label: string; info: string }[] = [];
        const savedHandles: string[] = [];

        for (let jobIndex = 0; jobIndex < txJobs.length; jobIndex++) {
          const job = txJobs[jobIndex];
          const txAudioUrl = job.audioUrl;
          const txFileName = txAudioUrl.split('/').pop()?.split('?')[0] || 'audio.webm';
          const txTitle = job.displayName || txFileName.replace(/\.[^.]+$/, '');
          // Progress prefix so a multi-recording run shows which one is being worked on.
          const step = txJobs.length > 1 ? `[${jobIndex + 1}/${txJobs.length}] ${txTitle} — ` : '';

          setCurrent({ text: `${step}Downloading audio...`, toolCalls: [], thinking: false });

          try {
            const audioResponse = await fetch(txAudioUrl);
            if (!audioResponse.ok) throw new Error(`Could not download audio (${audioResponse.status})`);
            const audioArrayBuffer = await audioResponse.arrayBuffer();
            const txContentType = audioResponse.headers.get('content-type') || 'audio/webm';
            const audioFile = new File([audioArrayBuffer], txFileName, { type: txContentType });

            // Split into 120s WAV chunks using AudioContext
            setCurrent(prev => prev ? { ...prev, text: `${step}Splitting audio into 2-minute chunks...` } : prev);
            const chunks = await splitAudioIntoChunks(audioFile, CHUNK_DURATION_SECONDS, (progress) => {
              if (progress.phase === 'creating' && progress.current && progress.total) {
                setCurrent(prev => prev ? { ...prev, text: `${step}Preparing chunk ${progress.current}/${progress.total}...` } : prev);
              }
            });

            if (!chunks.length) throw new Error('Audio could not be chunked');

            // Transcribe each WAV chunk via openai.vegvisr.org/audio
            const segments: string[] = [];
            const baseName = txFileName.includes('.') ? txFileName.substring(0, txFileName.lastIndexOf('.')) : txFileName;

            for (let i = 0; i < chunks.length; i++) {
              setCurrent(prev => prev ? { ...prev, text: `${step}Transcribing chunk ${i + 1}/${chunks.length}...` } : prev);
              const chunkLabel = `[${formatChunkTimestamp(chunks[i].startTime)} - ${formatChunkTimestamp(chunks[i].endTime)}]`;
              try {
                const chunkResult = await callWhisperTranscription(
                  chunks[i].blob,
                  `${baseName}_chunk_${i + 1}.wav`,
                  job.language,
                );
                const chunkText = ((chunkResult.text as string) || '').trim();
                if (chunkText) segments.push(`${chunkLabel} ${chunkText}`);
              } catch (chunkErr) {
                segments.push(`${chunkLabel} [Error: ${chunkErr instanceof Error ? chunkErr.message : 'unknown'}]`);
              }
            }

            const txText = segments.join('\n\n');

            // Keep the transcript on this device under a short handle. The body is stripped
            // from the history sent to Claude, but the handle survives — so a later turn can
            // save it with save_transcript_to_graph without the user re-pasting anything.
            transcriptSeqRef.current += 1;
            const handle = `tx_${transcriptSeqRef.current}`;
            transcriptStoreRef.current.set(handle, {
              title: txTitle,
              text: txText,
              audioUrl: txAudioUrl,
              recordingId: job.recordingId,
            });
            savedHandles.push(handle);

            if (job.saveToGraph && txText) {
              graphNodes.push({ label: `# ${txTitle}`, info: txText });
            }

            const txContent = `**Audio Transcription** [transcript:${handle}] — ${txTitle} (${chunks.length} chunks, ${txText.length} chars, processed on your device)\n\n${txText || '(No speech detected)'}`;
            setMessages(prev => [...prev, { role: 'assistant', content: txContent }]);

            if (activeSession) {
              historyFetch('/messages', userId, {
                method: 'POST',
                body: JSON.stringify({ sessionId: activeSession, role: 'assistant', content: txContent, provider: 'agent' }),
              }).catch(() => {});
            }
          } catch (txErr) {
            // One bad recording must not abandon the rest of the queue.
            setMessages(prev => [...prev, {
              role: 'assistant',
              content: `Transcription failed for ${txTitle}: ${txErr instanceof Error ? txErr.message : String(txErr)}`,
            }]);
          }
        }

        // One graph for the whole batch, one fulltext node per recording.
        if (wantsGraph && graphNodes.length > 0) {
          setCurrent({ text: 'Saving transcriptions to graph...', toolCalls: [], thinking: false });
          const newGraphId = crypto.randomUUID();
          const withTitle = txJobs.find(j => j.graphTitle);
          const title = withTitle?.graphTitle
            || (graphNodes.length === 1 ? `Transcription - ${graphNodes[0].label.replace(/^#\s*/, '')}` : `Transcriptions (${graphNodes.length} recordings)`);
          try {
            const saveRes = await fetch(`${KG_API}/saveGraphWithHistory`, {
              method: 'POST',
              headers: kgJsonHeaders(),
              body: JSON.stringify({
                id: newGraphId,
                graphData: {
                  nodes: graphNodes.map((n, i) => ({
                    id: `node-transcription-${i + 1}`,
                    label: n.label,
                    type: 'fulltext',
                    info: n.info,
                    color: '#4A90D9',
                  })),
                  edges: [],
                  metadata: { title, description: `Audio transcription of ${graphNodes.length} recording(s)`, category: '#Transcription #Audio' },
                },
                override: true,
              }),
            });
            if (!saveRes.ok) throw new Error(`save failed (${saveRes.status})`);
            const graphMsg = `Saved ${graphNodes.length} transcription node(s).\n\n[View Graph: ${title}](https://www.vegvisr.org/gnew-viewer?graphId=${newGraphId})`;
            setMessages(prev => [...prev, { role: 'assistant', content: graphMsg }]);
            lastAgentGraphRef.current = newGraphId;
            onGraphChange(newGraphId);
            if (activeSession) {
              historyFetch('/messages', userId, {
                method: 'POST',
                body: JSON.stringify({ sessionId: activeSession, role: 'assistant', content: graphMsg, provider: 'agent' }),
              }).catch(() => {});
            }
          } catch (graphErr) {
            setMessages(prev => [...prev, {
              role: 'assistant',
              content: `Transcriptions are ready (${savedHandles.join(', ')}) but saving the graph failed: ${graphErr instanceof Error ? graphErr.message : String(graphErr)}`,
            }]);
          }
        }
      }

      // Handle a save-transcript directive: the agent asked for a transcript that already
      // lives on this device to be written into a node. The text goes straight from this
      // browser to the KG worker — it never passes through the model.
      const txSave = pendingTranscriptSave as { transcriptId: string | null; graphId: string | null; graphTitle: string | null; nodeLabel: string | null } | null;
      if (txSave) {
        const resolved = resolveStoredTranscript(txSave.transcriptId);
        const handle = resolved?.handle || null;
        const entry = resolved?.entry || null;

        if (!entry) {
          setMessages(prev => [...prev, {
            role: 'assistant',
            content: 'No transcription is held in this browser. Transcribe a recording first, then ask to save it.',
          }]);
        } else {
          setCurrent({ text: `Saving transcript ${handle} to a node...`, toolCalls: [], thinking: false });
          const targetGraphId = txSave.graphId || crypto.randomUUID();
          const isNewGraph = !txSave.graphId;
          const nodeLabel = txSave.nodeLabel || `# ${entry.title}`;
          try {
            let payload;
            if (isNewGraph) {
              payload = {
                id: targetGraphId,
                graphData: {
                  nodes: [{ id: `node-${handle}`, label: nodeLabel, type: 'fulltext', info: entry.text, color: '#4A90D9' }],
                  edges: [],
                  metadata: entry.kind === 'paste'
                    ? {
                        title: txSave.graphTitle || entry.title,
                        description: 'Text pasted into the chat',
                        category: '#Text',
                      }
                    : {
                        title: txSave.graphTitle || `Transcription - ${entry.title}`,
                        description: 'Audio transcription',
                        category: '#Transcription #Audio',
                      },
                },
                override: true,
              };
            } else {
              // Existing graph: read it, append the node, write it back whole.
              const existingRes = await fetch(`${KG_API}/getknowgraph?id=${encodeURIComponent(targetGraphId)}`, { headers: kgAuthHeaders() });
              if (!existingRes.ok) throw new Error(`could not read graph ${targetGraphId} (${existingRes.status})`);
              const existing = await existingRes.json();
              payload = {
                id: targetGraphId,
                graphData: {
                  nodes: [...(existing.nodes || []), { id: `node-${handle}-${Date.now()}`, label: nodeLabel, type: 'fulltext', info: entry.text, color: '#4A90D9' }],
                  edges: existing.edges || [],
                  metadata: existing.metadata || {},
                },
                override: true,
              };
            }
            const res = await fetch(`${KG_API}/saveGraphWithHistory`, {
              method: 'POST',
              headers: kgJsonHeaders(),
              body: JSON.stringify(payload),
            });
            if (!res.ok) throw new Error(`save failed (${res.status})`);
            const savedMsg = `Saved ${entry.kind === 'paste' ? 'pasted text' : 'transcript'} ${handle} (${entry.text.length} chars) as a fulltext node.\n\n[View Graph](https://www.vegvisr.org/gnew-viewer?graphId=${targetGraphId})`;
            setMessages(prev => [...prev, { role: 'assistant', content: savedMsg }]);
            lastAgentGraphRef.current = targetGraphId;
            onGraphChange(targetGraphId);
            if (activeSession) {
              historyFetch('/messages', userId, {
                method: 'POST',
                body: JSON.stringify({ sessionId: activeSession, role: 'assistant', content: savedMsg, provider: 'agent' }),
              }).catch(() => {});
            }
          } catch (saveErr) {
            setMessages(prev => [...prev, {
              role: 'assistant',
              content: `Could not save transcript ${handle}: ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`,
            }]);
          }
        }
      }

      // Handle a meeting-graph directive. This subagent must READ the transcript to extract
      // themes, decisions and quotes, so it cannot be satisfied by a browser-side write like
      // save_transcript_to_graph. The browser posts its stored copy to POST /meeting-graph,
      // which runs the subagent there — the transcript still never enters the agent's context.
      const meetingReq = pendingMeetingGraph as { transcriptId: string | null; recordingName: string | null; playUrl: string | null; targetLanguage: string | null; metaArea: string | null } | null;
      if (meetingReq) {
        const resolvedMeeting = resolveStoredTranscript(meetingReq.transcriptId);
        if (!resolvedMeeting) {
          setMessages(prev => [...prev, {
            role: 'assistant',
            content: 'No transcription is held in this browser. Transcribe the recording first, then ask for the structured meeting graph.',
          }]);
        } else {
          const { handle: mHandle, entry: mEntry } = resolvedMeeting;
          setCurrent({ text: `Structuring ${mEntry.title} into a meeting graph (this takes 30-60s)...`, toolCalls: [], thinking: false });
          try {
            const res = await fetch(`${AGENT_API}/meeting-graph`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                transcript: mEntry.text,
                recordingName: meetingReq.recordingName || mEntry.title,
                playUrl: meetingReq.playUrl || mEntry.audioUrl,
                targetLanguage: meetingReq.targetLanguage || undefined,
                metaArea: meetingReq.metaArea || undefined,
                userId,
                authToken: (() => {
                  try {
                    const user = JSON.parse(localStorage.getItem('user') || '{}');
                    return user.emailVerificationToken || '';
                  } catch {
                    return '';
                  }
                })(),
              }),
            });
            const data = await res.json();
            if (!res.ok || data.success === false) {
              throw new Error(data.error || `meeting graph failed (${res.status})`);
            }
            const viewUrl = data.viewUrl || (data.graphId ? `https://www.vegvisr.org/gnew-viewer?graphId=${data.graphId}` : '');
            const meetingMsg = `**Meeting graph built** from transcript ${mHandle} — ${data.summary || 'structured graph created'}`
              + (viewUrl ? `\n\n[View Graph](${viewUrl})` : '');
            setMessages(prev => [...prev, { role: 'assistant', content: meetingMsg }]);
            if (data.graphId) {
              lastAgentGraphRef.current = data.graphId;
              onGraphChange(data.graphId);
            }
            if (activeSession) {
              historyFetch('/messages', userId, {
                method: 'POST',
                body: JSON.stringify({ sessionId: activeSession, role: 'assistant', content: meetingMsg, provider: 'agent' }),
              }).catch(() => {});
            }
          } catch (meetingErr) {
            setMessages(prev => [...prev, {
              role: 'assistant',
              content: `Could not build the meeting graph from transcript ${mHandle}: ${meetingErr instanceof Error ? meetingErr.message : String(meetingErr)}`,
            }]);
          }
        }
      }
    } catch (err) {
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      setCurrent(prev => prev ? { ...prev, thinking: false, error: isAbort ? undefined : (err instanceof Error ? err.message : String(err)) } : prev);
      // Save what we have — show "Stopped by user" for aborts
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: current?.text || (isAbort ? '*(Stopped by user)*' : `Error: ${err instanceof Error ? err.message : String(err)}`),
        toolCalls: finalToolCalls.length > 0 ? finalToolCalls : undefined,
        modelChoice: finalModelChoice,
      }]);
    }

    abortRef.current = null;
    setCurrent(null);
    setStreaming(false);
    setSubagentProgress(null);
  }, [input, streaming, messages, userId, userEmail, graphId, onGraphChange, bots, parseSSE, current, splitAudioIntoChunks, callWhisperTranscription, formatChunkTimestamp, resolveStoredTranscript]);

  const stopStreaming = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const hasMessages = messages.length > 0 || current !== null;

  return (
    <div className="flex flex-1 min-h-0">
      <div className="flex flex-col flex-1 min-w-0 min-h-0">
      {/* Graph selector bar + Sessions + Copy Log */}
      <div className="flex items-center justify-between px-3 sm:px-4 py-2 border-b app-border app-panel flex-wrap gap-2">
        <div className="flex-1 flex items-center gap-2">
          {/* Session picker */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setSessionsOpen(p => !p)}
              className="px-3 py-1 rounded-md border app-border app-surface app-text-muted text-xs app-hover-surface-strong app-hover-text-strong transition-colors"
            >
              Sessions ({sessions.length})
            </button>
            <button
              type="button"
              onClick={() => setAnalysisOpen(p => !p)}
              className={`ml-2 px-3 py-1 rounded-md border text-xs transition-colors ${analysisOpen ? 'border-sky-400/50 bg-sky-500/15 text-sky-200' : 'app-border app-surface app-text-muted app-hover-surface-strong app-hover-text-strong'}`}
              title="Open the Session Analysis side panel"
            >
              Analyze
            </button>
            <button
              type="button"
              onClick={() => setRecordingsOpen(p => !p)}
              className={`ml-2 px-3 py-1 rounded-md border text-xs transition-colors ${recordingsOpen ? 'border-sky-400/50 bg-sky-500/15 text-sky-200' : 'app-border app-surface app-text-muted app-hover-surface-strong app-hover-text-strong'}`}
              title="Browse your audio recordings (direct lookup, no agent involved)"
            >
              Recordings
            </button>
            {sessionsOpen && (
              <div className="absolute top-full mt-1 left-0 w-[calc(100vw-2rem)] sm:w-72 max-h-64 overflow-y-auto app-panel border app-border rounded-lg z-50 shadow-xl">
                <button
                  type="button"
                  onClick={() => { setMessages([]); setSessionId(null); setSessionsOpen(false); }}
                  className="w-full px-3 py-2 text-left text-xs text-sky-400 app-hover-surface-strong border-b app-border"
                >
                  + New Session
                </button>
                {sessions.length === 0 && (
                  <div className="px-3 py-3 app-text-faint text-xs">No saved sessions</div>
                )}
                {sessions.map(s => (
                  <div
                    key={s.id}
                    className={`w-full px-3 py-2 text-left text-xs app-hover-surface-strong flex items-center gap-1 ${s.id === sessionId ? 'text-sky-400 bg-sky-400/[0.06]' : 'app-text-muted'}`}
                  >
                    {renamingSessionId === s.id ? (
                      <input
                        autoFocus
                        title="Rename session"
                        className="flex-1 min-w-0 app-surface-strong app-text text-xs px-1 py-0.5 rounded outline-none"
                        value={renameValue}
                        onChange={e => setRenameValue(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') renameSession(s.id); if (e.key === 'Escape') setRenamingSessionId(null); }}
                        onBlur={() => renameSession(s.id)}
                      />
                    ) : (
                      <button
                        type="button"
                        className="flex-1 min-w-0 text-left"
                        onClick={() => loadSession(s.id)}
                        onDoubleClick={(e) => { e.stopPropagation(); setRenamingSessionId(s.id); setRenameValue(s.title); }}
                      >
                        <div className="truncate">{s.title}</div>
                        {s.updatedAt && <div className="app-text-faint text-[10px]">{new Date(s.updatedAt).toLocaleDateString()}</div>}
                      </button>
                    )}
                    <span
                      onClick={(e) => { e.stopPropagation(); setRenamingSessionId(s.id); setRenameValue(s.title); }}
                      className="flex-shrink-0 app-text-faint hover:text-sky-400 text-[10px] px-0.5 cursor-pointer"
                      title="Rename session"
                    >
                      &#9998;
                    </span>
                    <span
                      onClick={(e) => deleteSession(s.id, e)}
                      className="flex-shrink-0 app-text-faint hover:text-rose-400 text-sm px-0.5 cursor-pointer"
                      title="Delete session"
                    >
                      &times;
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <select
          value={graphId}
          onChange={e => onGraphChange(e.target.value)}
          className="px-3 py-1.5 rounded-full border app-border app-surface app-text text-[13px] max-w-[300px]"
        >
          <option value="">No graph context</option>
          {graphs.map(g => (
            <option key={g.id} value={g.id} className="app-panel app-text">
              {(graphTitle(g) || g.id).slice(0, 50)}
            </option>
          ))}
        </select>
        <div className="flex-1 flex justify-end gap-2">
          {(graphId || lastAgentGraphRef.current) && onPreview && (
            <div className="relative">
              <button
                type="button"
                onClick={async () => {
                  if (htmlNodePicker) { setHtmlNodePicker(null); return; }
                  const targetGraph = graphId || lastAgentGraphRef.current;
                  if (!targetGraph) return;
                  try {
                    const res = await fetch(`https://knowledge.vegvisr.org/getknowgraph?id=${encodeURIComponent(targetGraph)}`, { headers: kgAuthHeaders() });
                    // A World graph (stored in the founder's own database) answers 403 to anyone not
                    // signed in as its founder — say so instead of doing nothing.
                    if (!res.ok) {
                      const err = await res.json().catch(() => ({} as { error?: string }));
                      alert(`Could not open the graph (${res.status}): ${err.error || res.statusText}`);
                      return;
                    }
                    const data = await res.json();
                    // html-node = a page; email-template = an email whose `info` is the body HTML.
                    // Both open in HtmlPreview (info → preview, pinned to the node for save).
                    const nodes = (data.nodes || []).filter((n: { type?: string }) => n.type === 'html-node' || n.type === 'email-template');
                    if (nodes.length === 0) { alert('No HTML app or email-template nodes found in this graph.'); return; }
                    // Real brand vars from the email-brand node (if any) — so an email preview renders
                    // the World's actual logo/name/colour, not the generic samples.
                    const brandNode = (data.nodes || []).find((n: { type?: string }) => n.type === 'email-brand');
                    const bm = (brandNode?.metadata || {}) as Record<string, string>;
                    lastBrandVarsRef.current = brandNode ? {
                      brandName: bm.name || '', brandLogo: bm.logo || '', brandAccent: bm.accent || '',
                      brandFromName: bm.fromName || '', brandFooter: bm.footer || '',
                    } : undefined;
                    if (nodes.length === 1) {
                      lastAgentGraphRef.current = targetGraph;
                      lastHtmlNodeIdRef.current = nodes[0].id;
                      onActiveHtmlNode?.(nodes[0].id, targetGraph);
                      onPreview(nodes[0].info, lastBrandVarsRef.current);
                    } else {
                      lastAgentGraphRef.current = targetGraph; // pin the picker's source graph so a pick saves to the right graph
                      setHtmlNodePicker(nodes.map((n: { id: string; label?: string; info: string }) => ({ id: n.id, label: n.label || n.id, info: n.info })));
                    }
                  } catch { /* ignore */ }
                }}
                className="px-3 py-1 rounded-md border border-sky-500/20 bg-sky-600/20 text-sky-300 text-xs hover:bg-sky-600/30 transition-colors"
                title="Load HTML app from selected graph into preview"
              >
                Develop
              </button>
              {htmlNodePicker && (
                <div className="absolute top-full mt-1 right-0 w-64 app-panel border app-border rounded-lg z-50 shadow-xl">
                  {htmlNodePicker.map(n => (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => { const g = lastAgentGraphRef.current || graphId; lastAgentGraphRef.current = g; lastHtmlNodeIdRef.current = n.id; onActiveHtmlNode?.(n.id, g); onPreview(n.info, lastBrandVarsRef.current); setHtmlNodePicker(null); }}
                      className="w-full px-3 py-2 text-left text-xs app-text-muted app-hover-surface-strong app-hover-text"
                    >
                      {n.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {hasMessages && (
            <>
              <button
                type="button"
                onClick={copyLog}
                className="px-3 py-1 rounded-md border app-border app-surface app-text-muted text-xs app-hover-surface-strong app-hover-text-strong transition-colors"
                title="Copy chat log to clipboard"
              >
                Copy Log
              </button>
              {onCreateAutomation && automatableCount > 0 && (
                <button
                  type="button"
                  onClick={() => setAutomationDialog(true)}
                  className="px-3 py-1 rounded-md border app-border app-surface app-text-muted text-xs app-hover-surface-strong app-hover-text-strong transition-colors"
                  title="Turn this session's successful tool calls into a draft automation"
                >
                  Make Automation
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowLog(p => !p)}
                className="px-3 py-1 rounded-md border app-border app-surface app-text-muted text-xs app-hover-surface-strong app-hover-text-strong transition-colors"
                title="Toggle raw log view"
              >
                {showLog ? 'Hide Log' : 'View Log'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Raw Log Panel */}
      {showLog && (
        <div className="max-h-[300px] overflow-y-auto border-b app-border app-surface px-4 py-3">
          <pre className="whitespace-pre-wrap break-all app-text-soft font-mono text-xs m-0">
            {buildLog()}
          </pre>
        </div>
      )}

      {/* Active graph context banner */}
      {graphId && (
        <div className="flex items-center gap-2 px-4 py-1.5 bg-purple-600/10 border-b border-purple-500/20 text-purple-300 text-xs flex-shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-purple-400 flex-shrink-0 animate-pulse" />
          <span className="font-medium text-purple-200">Active context:</span>
          <span className="truncate text-purple-300/90">
            {graphTitle(graphs.find(g => g.id === graphId)) || graphId}
          </span>
          <button
            type="button"
            onClick={() => onGraphChange('')}
            className="ml-auto text-purple-400/40 hover:text-purple-300 transition-colors flex-shrink-0 leading-none"
            title="Clear graph context"
          >
            ✕
          </button>
        </div>
      )}

      {capabilityWorkflow && (
        <div className="px-3 sm:px-4 py-3 border-b app-border app-panel flex-shrink-0">
          <CapabilityWorkflowCard workflow={capabilityWorkflow} />
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 min-w-0 overflow-y-auto px-3 sm:px-4 py-4 sm:py-5 flex flex-col gap-4">
        {!hasMessages && !(activeContext && activeContext.starterPrompts.length > 0) && (
          <div className="text-center py-10 sm:py-16 px-4 app-text-muted">
            <h2 className="app-text text-xl sm:text-2xl font-semibold mb-2 sm:mb-3">Agent Chat</h2>
            <p className="text-sm sm:text-base leading-relaxed max-w-[500px] mx-auto">
              I can help you create knowledge graphs, build HTML pages, modify content, and manage your apps. What would you like to do?
            </p>
          </div>
        )}

        {!hasMessages && activeContext && activeContext.starterPrompts.length > 0 && (
          <div className="py-8 sm:py-12 px-2 max-w-[560px] mx-auto w-full">
            <h2 className="app-text text-xl sm:text-2xl font-semibold mb-1.5">{activeContext.title}</h2>
            {activeContext.description && (
              <p className="app-text-muted text-sm leading-relaxed mb-5">{activeContext.description}</p>
            )}
            <p className="app-text-faint text-xs font-medium mb-2">Start here</p>
            <div className="flex flex-col gap-2">
              {activeContext.starterPrompts.map((p, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => sendMessage(p)}
                  className="text-left app-surface border app-border rounded-lg px-3.5 py-2.5 text-sm app-text app-hover-surface-strong transition-colors"
                >
                  {p}
                </button>
              ))}
            </div>

            {activeContext.capabilities && activeContext.capabilities.length > 0 && (
              <div className="mt-6">
                <p className="app-text-faint text-xs font-medium mb-2">What I can do here</p>
                <ul className="flex flex-col gap-1.5">
                  {activeContext.capabilities.map((c) => (
                    <li key={c.name} className="flex gap-2 text-[0.82rem] app-text-muted leading-relaxed">
                      <span className="app-text-faint mt-0.5">•</span>
                      <span>{c.summary}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <p className="app-text-faint text-xs mt-5 leading-relaxed">
              This is just a starting point — you can still ask for anything outside this focus. The full toolbox stays available.
            </p>
          </div>
        )}

        {messages.map((msg, i) => (
          <div
            key={i}
            className={`flex gap-2 sm:gap-2.5 max-w-[92%] sm:max-w-[80%] ${
              msg.role === 'user' ? 'self-end flex-row-reverse' : 'self-start'
            }`}
          >
            {/* Agent avatar for assistant messages */}
            {msg.role === 'assistant' && (
              <div className="flex-shrink-0 mt-1">
                {agentAvatar ? (
                  <img src={agentAvatar} alt="" className="w-7 h-7 rounded-full border app-border-strong object-cover" />
                ) : (
                  <div className="w-7 h-7 rounded-full bg-purple-600/30 border border-purple-500/30 flex items-center justify-center text-purple-300 text-[10px] font-bold">
                    A
                  </div>
                )}
              </div>
            )}
          <div
            className={`min-w-0 px-3 sm:px-4 py-2.5 sm:py-3 rounded-[14px] text-[0.9rem] sm:text-[0.95rem] leading-relaxed break-words overflow-x-auto ${
              msg.role === 'user'
                ? 'bg-sky-400/[0.16] border border-sky-400/30 app-text'
                : 'app-surface border app-border app-text'
            }`}
          >
            {msg.role === 'assistant' && msg.modelChoice && <ModelChoiceLine c={msg.modelChoice} />}
            {/* Show tool calls for completed assistant messages */}
            {msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0 && (
              <div className="mb-2">
                {msg.toolCalls.map(tc => (
                  <ToolCallCard key={tc.id} tc={tc} userId={userId} onPreview={onPreview} onActiveHtmlNode={onActiveHtmlNode} onSend={sendMessage} />
                ))}
              </div>
            )}
            {msg.role === 'assistant' ? (
              <div>
                <div className="prose prose-sm max-w-none app-prose [&_a]:text-[color:var(--app-link)] [&_code]:bg-[var(--app-code-bg)] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-[0.85em] sm:[&_code]:text-[0.9em] [&_pre]:bg-[var(--app-code-bg)] [&_pre]:p-2 sm:[&_pre]:p-3 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_blockquote]:border-l-[3px] [&_blockquote]:border-sky-400 [&_blockquote]:pl-3 [&_blockquote]:text-[color:var(--app-text-muted)]">
                  <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                    {preprocessGraphLinks(msg.content || '_(completed with tool calls only)_')}
                  </ReactMarkdown>
                </div>
                {typeof msg.content === 'string' && msg.content.startsWith('**Audio Transcription**') && !msg.content.includes('[View Graph:') && (() => {
                  const ctxGraphId = lastAgentGraphRef.current || graphId;
                  const saveToGraph = async (targetGraphId: string | null) => {
                    const txBody = msg.content.split('\n\n').slice(1).join('\n\n').trim();
                    if (!txBody || txBody.length < 50) return;
                    const nodeId = `node-tx-${Date.now()}`;
                    try {
                      if (targetGraphId) {
                        // Add node to existing graph
                        await fetch(`${KG_API}/addNode`, {
                          method: 'POST',
                          headers: kgJsonHeaders(),
                          body: JSON.stringify({
                            graphId: targetGraphId,
                            node: { id: nodeId, label: '# Audio Transcription', type: 'fulltext', info: txBody, color: '#4A90D9' },
                          }),
                        });
                        setMessages(prev => prev.map((m, mi) => mi === i
                          ? { ...m, content: m.content + `\n\n[Saved to Graph](https://www.vegvisr.org/gnew-viewer?graphId=${targetGraphId})` }
                          : m
                        ));
                      } else {
                        // Create new graph
                        const gId = crypto.randomUUID();
                        const title = `Transcription - ${new Date().toISOString().slice(0, 10)}`;
                        await fetch(`${KG_API}/saveGraphWithHistory`, {
                          method: 'POST',
                          headers: kgJsonHeaders(),
                          body: JSON.stringify({
                            id: gId,
                            graphData: {
                              nodes: [{ id: nodeId, label: '# Full Transcription', type: 'fulltext', info: txBody, color: '#4A90D9' }],
                              edges: [],
                              metadata: { title, description: 'Audio transcription', category: '#Transcription #Audio' },
                            },
                            override: true,
                          }),
                        });
                        onGraphChange(gId);
                        setMessages(prev => prev.map((m, mi) => mi === i
                          ? { ...m, content: m.content + `\n\n[View Graph: ${title}](https://www.vegvisr.org/gnew-viewer?graphId=${gId})` }
                          : m
                        ));
                      }
                    } catch (err) {
                      console.error('Failed to save transcription:', err);
                    }
                  };
                  return (
                    <div className="mt-2 flex gap-2 flex-wrap">
                      <button
                        type="button"
                        className="px-3 py-1.5 rounded-lg bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-medium hover:bg-emerald-600/50 transition-colors disabled:opacity-40"
                        disabled={streaming}
                        onClick={() => saveToGraph(null)}
                      >
                        📊 New Graph
                      </button>
                      {ctxGraphId && (
                        <button
                          type="button"
                          className="px-3 py-1.5 rounded-lg bg-sky-600/30 border border-sky-500/40 text-sky-300 text-xs font-medium hover:bg-sky-600/50 transition-colors disabled:opacity-40"
                          disabled={streaming}
                          onClick={() => saveToGraph(ctxGraphId)}
                        >
                          📎 Add to Current Graph
                        </button>
                      )}
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {msg.images && msg.images.length > 0 && (
                  <div className="flex gap-2 flex-wrap">
                    {msg.images.map((img, imgIdx) => (
                      <img
                        key={imgIdx}
                        src={img.url}
                        alt={img.label || 'attached'}
                        className="max-h-40 max-w-[200px] rounded-lg border app-border-strong object-cover"
                      />
                    ))}
                  </div>
                )}
                <div className="flex items-start gap-2">
                  <span className="flex-1">{msg.content}</span>
                  <button
                    type="button"
                    onClick={() => handleInput(msg.content)}
                    disabled={streaming}
                    className="flex-shrink-0 mt-0.5 app-text-faint hover:text-sky-400 transition-colors disabled:opacity-30"
                    title="Use this prompt again"
                  >
                  +
                  </button>
                </div>
              </div>
            )}
          </div>
          </div>
        ))}

        {/* Current streaming assistant response */}
        {current && (
          <div className="flex gap-2.5 self-start max-w-[80%]">
            {/* Agent avatar */}
            <div className="flex-shrink-0 mt-1">
              {agentAvatar ? (
                <img src={agentAvatar} alt="" className="w-7 h-7 rounded-full border app-border-strong object-cover" />
              ) : (
                <div className="w-7 h-7 rounded-full bg-purple-600/30 border border-purple-500/30 flex items-center justify-center text-purple-300 text-[10px] font-bold">
                  A
                </div>
              )}
            </div>
          <div className="min-w-0 overflow-x-auto px-4 py-3 rounded-[14px] app-surface border app-border app-text text-[0.95rem] leading-relaxed">
            {current.modelChoice && <ModelChoiceLine c={current.modelChoice} />}
            {current.thinking && <ThinkingIndicator />}
            {current.toolCalls.map(tc => (
              <ToolCallCard key={tc.id} tc={tc} userId={userId} onPreview={onPreview} onActiveHtmlNode={onActiveHtmlNode} onSend={sendMessage} />
            ))}
            {current.text && (
              <div className="prose prose-sm max-w-none app-prose [&_a]:text-[color:var(--app-link)] [&_code]:bg-[var(--app-code-bg)] [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-[0.85em] sm:[&_code]:text-[0.9em] [&_pre]:bg-[var(--app-code-bg)] [&_pre]:p-2 sm:[&_pre]:p-3 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_blockquote]:border-l-[3px] [&_blockquote]:border-sky-400 [&_blockquote]:pl-3 [&_blockquote]:text-[color:var(--app-text-muted)]">
                <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                  {preprocessGraphLinks(current.text)}
                </ReactMarkdown>
              </div>
            )}
            {current.error && (
              <p className="text-rose-400">Error: {current.error}</p>
            )}
          </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Audio file panel */}
      {selectedAudioFile && (
        <div className="px-4 py-3 border-t app-border app-panel">
          <div className="max-w-[900px] mx-auto rounded-xl border app-border app-surface p-4 text-xs app-text-muted">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-sm font-semibold app-text">{selectedAudioFile.name}</div>
                <div className="mt-1 app-text-muted">
                  {formatFileSize(selectedAudioFile.size)}
                  {selectedAudioFile.duration !== null && (
                    <> &bull; Duration: {formatDuration(selectedAudioFile.duration)}</>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={clearSelectedAudio}
                disabled={audioProcessing}
                className="rounded-full border app-border-strong px-3 py-1 text-xs app-text-muted app-hover-surface-strong disabled:opacity-60"
              >
                &times;
              </button>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-xs app-text-muted">
                <input
                  type="checkbox"
                  checked={audioAutoDetect}
                  onChange={e => setAudioAutoDetect(e.target.checked)}
                  disabled={audioProcessing}
                  aria-label="Auto-detect language"
                  className="h-4 w-4 rounded app-border-strong app-surface-strong"
                />
                Auto-detect language
              </label>
              <select
                value={audioLanguage}
                onChange={e => setAudioLanguage(e.target.value)}
                disabled={audioAutoDetect || audioProcessing}
                className="rounded-full border app-border-strong app-surface-strong px-3 py-1 text-xs app-text"
                aria-label="Audio language"
              >
                {audioLanguageOptions.map(lang => (
                  <option key={lang.code} value={lang.code} className="app-panel app-text">
                    {lang.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={startAudioTranscription}
                disabled={audioProcessing}
                className="rounded-full border app-border-strong app-surface-strong px-4 py-1 text-xs app-text-strong app-hover-surface-strong disabled:opacity-60"
              >
                {audioProcessing ? 'Transcribing...' : 'Transcribe'}
              </button>
            </div>
            {audioTranscriptionStatus && (
              <div className="mt-3 text-xs app-text-muted">
                {audioTranscriptionStatus}
                {audioChunkProgress.total > 0 && (
                  <span> &bull; Chunk {audioChunkProgress.current}/{audioChunkProgress.total}</span>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Theme picker cards — click a card to choose a visual theme */}
      {themeOptions && themeOptions.themes.length > 0 && !streaming && (
        <div className="px-4 py-3 border-t app-border app-panel flex-shrink-0">
          <div className="max-w-[900px] mx-auto">
            <p className="app-text-faint text-xs font-medium mb-2">Velg et tema</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-[280px] overflow-y-auto">
              {themeOptions.themes.map((t) => (
                <button
                  key={t.nodeId}
                  type="button"
                  onClick={() => sendMessage(`Bruk temaet "${t.name}"`)}
                  className="text-left app-surface border app-border rounded-lg p-2.5 app-hover-surface-strong transition-colors"
                  title={t.name}
                >
                  <div className="app-text text-sm font-medium mb-1.5 truncate">{t.name}</div>
                  <div className="flex gap-1 flex-wrap">
                    {t.palette.slice(0, 6).map((c, i) => (
                      <span
                        key={i}
                        className="w-4 h-4 rounded-sm border app-border"
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Suggestion chips */}
      {suggestions.length > 0 && !streaming && (
        <div className="px-4 py-2 border-t app-border app-panel flex-shrink-0">
          <div className="flex gap-2 max-w-[900px] mx-auto flex-wrap">
            {suggestions.map((s, i) => (
              <button
                key={i}
                type="button"
                onClick={() => sendMessage(s)}
                className="px-3 py-1.5 rounded-full border border-sky-400/30 bg-sky-400/[0.08] text-sky-300 text-sm hover:bg-sky-400/[0.16] hover:border-sky-400/50 transition-all cursor-pointer"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Upload error banner */}
      {uploadError && (
        <div className="px-4 py-2 border-t border-red-500/30 bg-red-500/10 flex-shrink-0">
          <div className="max-w-[900px] mx-auto flex items-center gap-2 text-[12px] text-red-300">
            <span>Image upload failed: {uploadError}</span>
            <button type="button" onClick={() => setUploadError(null)} className="text-red-400 hover:text-red-200 ml-auto">&times;</button>
          </div>
        </div>
      )}

      {/* Pending file attachments */}
      {pendingFiles.length > 0 && (
        <div className="px-4 py-2 border-t app-border app-panel flex-shrink-0">
          <div className="flex gap-2 max-w-[900px] mx-auto flex-wrap">
            {pendingFiles.map((file, i) => (
              <div key={i} className="relative group flex items-center gap-2 px-3 py-1.5 app-surface border app-border rounded-lg">
                <span className="text-lg">{file.mediaType === 'application/pdf' ? '\u{1F4D1}' : '\u{1F4C4}'}</span>
                <div className="text-xs app-text-muted">
                  <div className="font-medium truncate max-w-[150px]">{file.name}</div>
                  <div className="app-text-soft">{(file.size / 1024).toFixed(1)} KB</div>
                </div>
                <button
                  type="button"
                  onClick={() => removeFile(i)}
                  className="w-5 h-5 rounded-full bg-red-500 app-text text-xs flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity ml-1"
                >
                  &times;
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pending image thumbnails */}
      {pendingImages.length > 0 && (
        <div className="px-4 py-2 border-t app-border app-panel flex-shrink-0">
          <div className="flex gap-2 max-w-[900px] mx-auto flex-wrap">
            {pendingImages.map((img, i) => (
              <div key={i} className="relative group">
                <img
                  src={img.url}
                  alt={img.label || 'attached'}
                  className="h-16 w-16 object-cover rounded-lg border app-border-strong"
                />
                <button
                  type="button"
                  onClick={() => removeImage(i)}
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red-500 app-text text-xs flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                >
                  &times;
                </button>
                <div className="absolute bottom-0 left-0 right-0 bg-black/60 text-[9px] text-white/90 px-1 py-0.5 rounded-b-lg truncate">
                  {img.label}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Subagent progress badge */}
      {subagentProgress && (
        <div className="px-3 sm:px-4 flex justify-center">
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-indigo-500/10 border border-indigo-400/20 text-indigo-300 text-sm italic animate-pulse">
            <span className="opacity-70">&#x2728;</span>
            {subagentProgress}
          </div>
        </div>
      )}

      {/* Input area */}
      <div
        className={`px-3 sm:px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t app-panel flex-shrink-0 transition-colors ${imageDragActive ? 'border-sky-400 bg-sky-400/[0.06]' : 'app-border'}`}
        onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setImageDragActive(true); }}
        onDragLeave={() => setImageDragActive(false)}
        onDrop={handleImageDrop}
      >
        {imageDragActive && (
          <div className="text-center text-sky-300 text-sm py-1 mb-2">Drop images here</div>
        )}

        {/* Graph context badge */}
        {displayGraphContext && (
          <>
            <div className="mb-2 flex items-center gap-2 px-3 py-1.5 rounded-lg bg-purple-500/10 border border-purple-400/20 max-w-[900px] mx-auto">
              <span className="text-xs text-purple-300 font-medium">📊 Graph context:</span>
              <a
                href={`https://www.vegvisr.org/gnew-viewer?graphId=${displayGraphContext.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-purple-400 hover:text-purple-300 underline flex-1 truncate"
              >
                {displayGraphContext.title}
              </a>
              <button
                type="button"
                onClick={() => setPreviewingGraphContext(true)}
                className="px-2 py-0.5 text-xs rounded bg-purple-600/30 text-purple-300 hover:bg-purple-600/50 transition-colors whitespace-nowrap"
                title="Preview graph"
              >
                Preview
              </button>
              <button
                type="button"
                onClick={() => setDisplayGraphContext(null)}
                className="text-purple-300 hover:text-purple-200 transition-colors text-xs"
                title="Clear graph context"
              >
                ✕
              </button>
            </div>
            {previewingGraphContext && (
              <GraphPreviewLazy graphId={displayGraphContext.id} title={displayGraphContext.title} onClose={() => setPreviewingGraphContext(false)} />
            )}
          </>
        )}

        {/* Execution mode toggle — Plan (read-only) vs Auto (executes) */}
        <div className="flex items-center gap-2 max-w-[900px] mx-auto mb-2">
          <div className="inline-flex rounded-lg border app-border overflow-hidden text-xs font-medium">
            <button
              type="button"
              onClick={() => setAgentMode('plan')}
              title="Plan mode: the agent may read and investigate, but cannot create, change, delete, or generate anything. It proposes a plan and stops."
              className={`px-3 py-1.5 transition-colors ${agentMode === 'plan' ? 'bg-amber-400/20 text-amber-300' : 'app-surface app-text-muted app-hover-surface-strong'}`}
            >
              ◐ Plan
            </button>
            <button
              type="button"
              onClick={() => setAgentMode('auto')}
              title="Auto mode: the agent executes actions (create, edit, delete, generate) without asking first."
              className={`px-3 py-1.5 transition-colors ${agentMode === 'auto' ? 'bg-sky-400/20 text-sky-300' : 'app-surface app-text-muted app-hover-surface-strong'}`}
            >
              ▶ Auto
            </button>
          </div>
          <span className="text-xs app-text-soft">
            {agentMode === 'plan'
              ? 'Read-only — the agent proposes, never changes anything.'
              : 'The agent executes actions without asking.'}
          </span>
          {activeContext && (
            <div className="ml-auto flex items-center gap-2">
              <span className="text-xs app-text-faint hidden sm:inline">Context: <span className="app-text-muted">{activeContext.title}</span></span>
              <button
                type="button"
                onClick={() => sendMessage('What can I do here?')}
                disabled={streaming}
                title={`Ask the agent what you can do in the "${activeContext.title}" context`}
                className="text-xs px-2.5 py-1 rounded-lg border app-border app-surface app-text-muted app-hover-surface-strong app-hover-text-strong transition-colors disabled:opacity-40"
              >
                What can I do here?
              </button>
            </div>
          )}
        </div>

        <div className="flex gap-2 max-w-[900px] mx-auto items-end">
          <button
            type="button"
            onClick={() => audioInputRef.current?.click()}
            disabled={audioProcessing}
            className="px-3 py-2.5 rounded-xl border app-border app-surface app-text-muted app-hover-surface-strong app-hover-text-strong transition-colors disabled:opacity-40"
            title="Upload audio file for transcription"
          >
            &#x1F3A4;
          </button>
          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            className="px-3 py-2.5 rounded-xl border app-border app-surface app-text-muted app-hover-surface-strong app-hover-text-strong transition-colors"
            title="Attach image"
          >
            &#x1F5BC;
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-2.5 rounded-xl border app-border app-surface app-text-muted app-hover-surface-strong app-hover-text-strong transition-colors"
            title="Attach PDF, text file, or vCard"
          >
            &#x1F4CE;
          </button>
          <button
            type="button"
            onClick={() => vCardInputRef.current?.click()}
            className="px-3 py-2.5 rounded-xl border app-border app-surface app-text-muted app-hover-surface-strong app-hover-text-strong transition-colors"
            title="Importer vCard-kontakt"
            aria-label="Importer vCard-kontakt"
          >
            &#x1F4C7;
          </button>
          <div className="flex-1 min-w-0 relative">
            {/* Bot @mention dropdown */}
            {input.match(/^@\S*$/) && bots.length > 0 && (
              <div className="absolute bottom-full mb-1 left-0 w-full max-h-40 overflow-y-auto app-panel border app-border rounded-lg z-50 shadow-xl">
                {bots
                  .filter(b => !input.slice(1) || b.username.toLowerCase().startsWith(input.slice(1).toLowerCase()) || b.name.toLowerCase().startsWith(input.slice(1).toLowerCase()))
                  .map(b => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => { setInput(`@${b.username} `); textareaRef.current?.focus(); }}
                      className="w-full px-3 py-2 text-left text-xs app-hover-surface-strong app-text-muted flex items-center gap-2"
                    >
                      {b.avatar_url && <img src={b.avatar_url} className="w-5 h-5 rounded-full" alt="" />}
                      <span className="font-medium app-text-strong">@{b.username}</span>
                      <span className="app-text-soft">{b.name}</span>
                    </button>
                  ))}
              </div>
            )}
            <textarea
              ref={textareaRef}
              value={input}
              onChange={e => handleInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
              }}
              onPaste={handleImagePaste}
              placeholder={pendingFiles.length > 0 ? 'Ask about the file(s)...' : pendingImages.length > 0 ? 'Ask about the image(s)...' : bots.length > 0 ? 'Type your message or @bot...' : 'Type your message...'}
              rows={1}
              className="w-full px-3 sm:px-3.5 py-2.5 app-surface border app-border rounded-xl app-text text-[0.9rem] sm:text-[0.95rem] font-[inherit] resize-none leading-relaxed max-h-[200px] overflow-y-auto focus:outline-none focus:border-sky-400/50 focus:ring-[3px] focus:ring-sky-400/15"
            />
          </div>
          {streaming ? (
            <button
              type="button"
              onClick={stopStreaming}
              className="px-3 sm:px-5 py-2.5 rounded-xl border border-rose-400/40 bg-rose-400/[0.16] text-rose-300 text-[0.9rem] sm:text-[0.95rem] font-medium cursor-pointer whitespace-nowrap transition-all hover:bg-rose-400/[0.24]"
            >
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={() => sendMessage()}
              disabled={!input.trim() && pendingImages.length === 0 && pendingFiles.length === 0}
              className="px-3 sm:px-5 py-2.5 rounded-xl border border-sky-400/40 bg-sky-400/[0.16] app-text text-[0.9rem] sm:text-[0.95rem] font-medium cursor-pointer whitespace-nowrap transition-all hover:bg-sky-400/[0.24] disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Send
            </button>
          )}
        </div>
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handleImageFileSelect}
          className="hidden"
        />
        <input
          ref={audioInputRef}
          type="file"
          accept=".wav,.mp3,.m4a,.aac,.ogg,.opus,.mp4,.webm"
          disabled={audioProcessing}
          onChange={handleAudioFileSelect}
          className="hidden"
        />
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.txt,.md,.csv,.json,.xml,.html,.css,.js,.ts,.vcf,.vcard,text/vcard"
          multiple
          onChange={handleFileSelect}
          className="hidden"
        />
        <input
          ref={vCardInputRef}
          type="file"
          accept=".vcf,.vcard,text/vcard"
          onChange={handleVCardSelect}
          className="hidden"
        />
      </div>
      </div>
      {automationDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setAutomationDialog(false)}>
          <div className="w-[520px] max-h-[80vh] overflow-y-auto rounded-xl border app-border app-panel p-4" onClick={(e) => e.stopPropagation()}>
            <div className="text-sm font-semibold app-text mb-1">Make Automation</div>
            <div className="text-[11px] app-text-muted mb-4">
              This chat's successful tool calls become an editable flow. Nothing runs until you run it.
            </div>

            <div className="text-[10px] font-semibold app-text-muted tracking-wide mb-1.5">WHICH CALLS</div>
            <div className="space-y-1 mb-4">
              <DialogChoice
                checked={autoScope === 'last'}
                onSelect={() => setAutoScope('last')}
                title="This request only"
                detail={`${lastTurnCount} call${lastTurnCount === 1 ? '' : 's'} since your last message`}
              />
              <DialogChoice
                checked={autoScope === 'session'}
                onSelect={() => setAutoScope('session')}
                title="The whole session"
                detail={`${automatableCount} successful call${automatableCount === 1 ? '' : 's'}`}
              />
            </div>

            <div className="text-[10px] font-semibold app-text-muted tracking-wide mb-1.5">WHICH GRAPH, EACH RUN</div>
            <div className="space-y-1 mb-4">
              <DialogChoice
                checked={autoGraphTarget === 'ask'}
                onSelect={() => setAutoGraphTarget('ask')}
                title="Ask when it runs"
                detail="A run parameter, defaulting to this chat's graph"
              />
              <DialogChoice
                checked={autoGraphTarget === 'new'}
                onSelect={() => setAutoGraphTarget('new')}
                title="A new graph each run"
                detail="Adds a Create Graph step; every step writes into that run's graph"
              />
              <DialogChoice
                checked={autoGraphTarget === 'pin'}
                onSelect={() => setAutoGraphTarget('pin')}
                title="Always this same graph"
                detail="Every run rewrites the graph from this chat"
              />
            </div>

            {delegateCount > 0 && (
              <>
                <div className="text-[10px] font-semibold app-text-muted tracking-wide mb-1.5">
                  DELEGATED STEPS ({delegateCount})
                </div>
                <div className="space-y-1 mb-4">
                  <DialogChoice
                    checked={autoFlatten}
                    onSelect={() => setAutoFlatten(true)}
                    title="Expand into the real calls"
                    detail="Exactly what the subagent did, editable, and no AI cost per run"
                  />
                  <DialogChoice
                    checked={!autoFlatten}
                    onSelect={() => setAutoFlatten(false)}
                    title="Keep as one delegated step"
                    detail="Re-decides each run — adapts to new input, runs an AI subagent every time"
                  />
                </div>
              </>
            )}

            <div className="text-[10px] font-semibold app-text-muted tracking-wide mb-1.5">VALUES</div>
            <label className="flex items-start gap-2 mb-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoParameterize}
                onChange={(e) => setAutoParameterize(e.target.checked)}
                className="mt-0.5 w-3.5 h-3.5 accent-purple-500"
              />
              <span className="text-[11px] app-text-soft">
                Turn this chat's values into parameters
                <span className="block text-[10px] app-text-muted">
                  Names, URLs and anything you typed become editable per run. Defaults reproduce this chat.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 mb-4 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoKeepReads}
                onChange={(e) => setAutoKeepReads(e.target.checked)}
                className="mt-0.5 w-3.5 h-3.5 accent-purple-500"
              />
              <span className="text-[11px] app-text-soft">
                Keep the look-up steps
                <span className="block text-[10px] app-text-muted">
                  Off: reads whose results nothing used are dropped.
                </span>
              </span>
            </label>

            {automationPreview && (
              <div className="rounded-lg border app-border app-surface px-3 py-2 mb-3">
                <div className="text-[11px] app-text">
                  {automationPreview.steps.filter((s) => s.stepType === 'action').length} step
                  {automationPreview.steps.filter((s) => s.stepType === 'action').length === 1 ? '' : 's'}
                  {automationPreview.inputs.length > 0 && ` · asks for ${automationPreview.inputs.length} value${automationPreview.inputs.length === 1 ? '' : 's'}`}
                  {' · '}
                  <span className={automationPreview.modelSteps > 0 ? 'text-amber-500' : 'text-emerald-500'}>
                    {automationPreview.modelSteps > 0
                      ? `${automationPreview.modelSteps} AI call${automationPreview.modelSteps === 1 ? '' : 's'} per run`
                      : 'no AI cost per run'}
                  </span>
                </div>
                {automationPreview.notes.length > 0 && (
                  <div className="text-[10px] app-text-muted mt-1">{automationPreview.notes.join(' ')}</div>
                )}
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={makeAutomation}
                className="flex-1 rounded-md border border-purple-500 bg-purple-600 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-purple-500"
              >
                Build draft
              </button>
              <button
                type="button"
                onClick={() => setAutomationDialog(false)}
                className="rounded-md border app-border app-surface px-3 py-1.5 text-[12px] app-text-muted hover:app-surface-strong"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
      {analysisOpen && <SessionAnalysisPanel userId={userId} onClose={() => setAnalysisOpen(false)} />}
      {recordingsOpen && (
        <RecordingsPanel
          userId={userId}
          onClose={() => setRecordingsOpen(false)}
          onInsertText={(text) => {
            setInput(text);
            // Defer focus so React renders the textarea content first, then focus + cursor-to-end.
            window.setTimeout(() => {
              const el = textareaRef.current;
              if (!el) return;
              el.focus();
              el.selectionStart = el.selectionEnd = el.value.length;
              // Trigger the auto-resize logic by mimicking what setInput's handler does.
              el.style.height = 'auto';
              el.style.height = Math.min(el.scrollHeight, 200) + 'px';
            }, 0);
          }}
        />
      )}
    </div>
  );
}

/** One radio-style choice in the Make Automation dialog. */
function DialogChoice({ checked, onSelect, title, detail }: {
  checked: boolean; onSelect: () => void; title: string; detail: string;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full text-left rounded-lg border px-3 py-2 transition-colors ${
        checked
          ? 'border-purple-500/50 bg-purple-500/15'
          : 'app-border app-surface app-hover-surface-strong'
      }`}
    >
      <div className="flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${checked ? 'bg-purple-400' : 'bg-white/20'}`} />
        <span className="text-[12px] app-text">{title}</span>
      </div>
      <div className="text-[10px] app-text-muted pl-4">{detail}</div>
    </button>
  );
}
