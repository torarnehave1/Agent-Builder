import { useEffect, useState } from 'react';
import { TRANSCRIBE_ENGINES, fetchRemoteTranscribeEngine, getStoredTranscribeEngine, storeTranscribeEngine, type TranscribeEngine } from '../lib/transcribeEngine';
/* eslint-disable react-refresh/only-export-components */
const MODELS = [
  {
    id: '@cf/meta/llama-4-scout-17b-16e-instruct',
    name: 'Llama 4 Scout 17B',
    description: 'Cloudflare Workers AI. Free tier included, then billed per neuron.',
    inputCost: 0,
    outputCost: 0,
    badge: 'Workers AI',
    badgeColor: 'bg-orange-500/20 text-orange-300',
  },
  {
    id: '@cf/google/gemma-4-26b-a4b-it',
    name: 'Gemma 4 26B',
    description: 'Cloudflare Workers AI. Free tier included, then billed per neuron.',
    inputCost: 0,
    outputCost: 0,
    badge: 'Workers AI',
    badgeColor: 'bg-orange-500/20 text-orange-300',
  },
  {
    id: '@cf/nvidia/nemotron-3-120b-a12b',
    name: 'Nemotron-3 120B',
    description: 'NVIDIA hybrid MoE. Reasoning + function calling. Built for multi-agent apps.',
    inputCost: 0.50,
    outputCost: 1.50,
    badge: 'Reasoning',
    badgeColor: 'bg-green-600/20 text-green-300',
  },
  {
    id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    name: 'Llama 3.3 70B',
    description: 'Cloudflare Workers AI. Larger Llama with strong reasoning + function calling. Free tier included, then billed per neuron.',
    inputCost: 0,
    outputCost: 0,
    badge: 'Workers AI',
    badgeColor: 'bg-orange-500/20 text-orange-300',
  },
  {
    id: 'ollama/gemma4:e2b',
    name: 'Gemma 4 2B (Edge)',
    description: 'Free, lightweight. Optimized for laptops. Lower resource usage.',
    inputCost: 0,
    outputCost: 0,
    badge: 'Local',
    badgeColor: 'bg-orange-500/20 text-orange-300',
  },
  {
    id: 'auto',
    name: 'Auto',
    description: 'The worker picks per message: Haiku 5.5 for simple requests (publish, read, look up, run one tool), Sonnet 5.5 for code changes, debugging and multi-step work. The chosen model is shown above each answer.',
    inputCost: 0.10,
    outputCost: 10.00,
    badge: 'Default',
    badgeColor: 'bg-emerald-500/20 text-emerald-300',
  },
  {
    id: 'claude-haiku-5-5',
    name: 'Haiku 5.5',
    description: 'Fastest and cheapest current model. Every message uses it, also code changes.',
    inputCost: 0.10,
    outputCost: 0.50,
    badge: 'Fast',
    badgeColor: 'bg-emerald-500/20 text-emerald-300',
  },
  {
    id: 'claude-sonnet-5-5',
    name: 'Sonnet 5.5',
    description: 'Strong at code and multi-step work. As a manual choice it is the ceiling: simple messages still go to Haiku 5.5.',
    inputCost: 2.00,
    outputCost: 10.00,
    badge: 'Balanced',
    badgeColor: 'bg-sky-500/20 text-sky-300',
  },
  {
    id: 'claude-opus-5-5',
    name: 'Opus 5.5',
    description: 'Strongest current Opus. As a manual choice it is the ceiling: complex messages use Opus 5.5, simple ones Haiku 5.5.',
    inputCost: 4.00,
    outputCost: 20.00,
    badge: 'Premium',
    badgeColor: 'bg-amber-500/20 text-amber-300',
  },
  {
    id: 'claude-haiku-4-5-20251001',
    name: 'Haiku 4.5',
    description: 'Previous generation. Chosen manually it is used for every message, without automatic choice.',
    inputCost: 1.00,
    outputCost: 5.00,
    badge: 'Previous',
    badgeColor: 'bg-slate-500/20 text-slate-300',
  },
  {
    id: 'claude-sonnet-4-6',
    name: 'Sonnet 4.6',
    description: 'Previous generation Sonnet.',
    inputCost: 3.00,
    outputCost: 15.00,
    badge: 'Balanced',
    badgeColor: 'bg-sky-500/20 text-sky-300',
  },
  {
    id: 'claude-opus-4-6',
    name: 'Opus 4.6',
    description: 'Previous generation Opus. Opus 5.5 is stronger and cheaper.',
    inputCost: 5.00,
    outputCost: 25.00,
    badge: 'Premium',
    badgeColor: 'bg-amber-500/20 text-amber-300',
  },
  {
    id: 'openai/gpt-5.6-sol',
    name: 'GPT-5.6 Sol',
    description: 'OpenAI flagship tier. AgentChat supports an expanded curated toolbox for graphs, HTML, media, data, calendar, email, subagents, and capability workers.',
    inputCost: 0,
    outputCost: 0,
    badge: 'OpenAI',
    badgeColor: 'bg-teal-500/20 text-teal-300',
  },
  {
    id: 'openai/gpt-5.6-terra',
    name: 'GPT-5.6 Terra',
    description: 'OpenAI balanced tier. AgentChat supports an expanded curated toolbox for graphs, HTML, media, data, calendar, email, subagents, and capability workers.',
    inputCost: 0,
    outputCost: 0,
    badge: 'OpenAI',
    badgeColor: 'bg-teal-500/20 text-teal-300',
  },
  {
    id: 'openai/gpt-5.6-luna',
    name: 'GPT-5.6 Luna',
    description: 'OpenAI fast/lower-cost tier. AgentChat supports an expanded curated toolbox for graphs, HTML, media, data, calendar, email, subagents, and capability workers.',
    inputCost: 0,
    outputCost: 0,
    badge: 'OpenAI',
    badgeColor: 'bg-teal-500/20 text-teal-300',
  },
  {
    id: 'grok/grok-4.5',
    name: 'Grok 4.5',
    description: 'xAI flagship for code, HTML, JavaScript, agentic tool calling, and general reasoning.',
    inputCost: 2.00,
    outputCost: 6.00,
    badge: 'xAI',
    badgeColor: 'bg-zinc-500/20 text-zinc-200',
  },
  {
    id: 'grok/grok-4.3',
    name: 'Grok 4.3',
    description: 'Lower-cost xAI test option with long context. Useful for comparing code and HTML tasks before using Grok 4.5.',
    inputCost: 1.25,
    outputCost: 2.50,
    badge: 'xAI',
    badgeColor: 'bg-zinc-500/20 text-zinc-200',
  },
  {
    id: 'gemini/gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    description: 'Google, fast and low-cost. Uses your own Gemini API key (User Dashboard → API Keys). Same curated AgentChat toolbox as the OpenAI and xAI models.',
    inputCost: 0.30,
    outputCost: 2.50,
    badge: 'Google',
    badgeColor: 'bg-blue-500/20 text-blue-300',
  },
  {
    id: 'gemini/gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    description: 'Google, stronger reasoning. Uses your own Gemini API key (User Dashboard → API Keys). Same curated AgentChat toolbox as the OpenAI and xAI models.',
    inputCost: 1.25,
    outputCost: 10.00,
    badge: 'Google',
    badgeColor: 'bg-blue-500/20 text-blue-300',
  },
  {
    id: 'kimi/kimi-k3.1-pro',
    name: 'Kimi K3.1 Pro',
    description: 'Moonshot AI flagship, 1M context, always reasons. Runs through Cloudflare\'s model catalog and is paid from the account\'s prepaid AI Gateway credits. Same curated AgentChat toolbox as the OpenAI and xAI models.',
    inputCost: 2.00,
    outputCost: 10.00,
    badge: 'Moonshot',
    badgeColor: 'bg-violet-500/20 text-violet-300',
  },
  {
    id: '@cf/leonardo/lucid-origin',
    name: 'Lucid Origin',
    description: 'Leonardo.AI. Prompt-responsive, renders text, wide style range. No negative prompt. $0.007/tile.',
    inputCost: 0,
    outputCost: 0,
    badge: 'Image Gen',
    badgeColor: 'bg-pink-500/20 text-pink-300',
  },
  {
    id: '@cf/leonardo/phoenix-1.0',
    name: 'Phoenix 1.0',
    description: 'Leonardo.AI. Same image chat as Lucid Origin, plus negative prompt and up to 50 steps. $0.0058/tile.',
    inputCost: 0,
    outputCost: 0,
    badge: 'Image Gen',
    badgeColor: 'bg-pink-500/20 text-pink-300',
  },
  {
    id: '@cf/black-forest-labs/flux-2-klein-4b',
    name: 'FLUX.2 klein 4B',
    description: 'Black Forest Labs. Cheapest and fastest image model: fixed 4 steps, about $0.001 per 1024x1024 image. No negative prompt.',
    inputCost: 0,
    outputCost: 0,
    badge: 'Image Gen',
    badgeColor: 'bg-pink-500/20 text-pink-300',
  },
  {
    id: '@cf/black-forest-labs/flux-2-klein-9b',
    name: 'FLUX.2 klein 9B',
    description: 'Black Forest Labs. Fixed 4 steps like klein 4B, better quality. $0.015 per 1024x1024 image. No negative prompt.',
    inputCost: 0,
    outputCost: 0,
    badge: 'Image Gen',
    badgeColor: 'bg-pink-500/20 text-pink-300',
  },
  {
    id: '@cf/black-forest-labs/flux-2-dev',
    name: 'FLUX.2 dev',
    description: 'Black Forest Labs. Most detailed and slowest; priced per step (about $0.04 per 1024x1024 image at 25 steps). No negative prompt.',
    inputCost: 0,
    outputCost: 0,
    badge: 'Image Gen',
    badgeColor: 'bg-pink-500/20 text-pink-300',
  },
];

const STORAGE_KEY = 'agent_builder_model';
const DEFAULT_MODEL = 'auto';

export function isLocalDev(): boolean {
  try {
    return window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function isWorkersAIModel(model: string): boolean {
  return model.startsWith('@cf/');
}

export function getStoredModel(): string {
  try {
    const stored = localStorage.getItem(STORAGE_KEY) || DEFAULT_MODEL;
    // Ollama models only available on localhost — fall back to default on prod
    if (stored.startsWith('ollama/') && !isLocalDev()) {
      return DEFAULT_MODEL;
    }
    return stored;
  } catch {
    return DEFAULT_MODEL;
  }
}

interface Props {
  model: string;
  onChange: (model: string) => void;
  resolvedTheme?: 'light' | 'dark';
}

export default function ModelSettings({ model, onChange, resolvedTheme = 'dark' }: Props) {
  const isLight = resolvedTheme === 'light';
  const [engine, setEngine] = useState<TranscribeEngine>(getStoredTranscribeEngine);
  useEffect(() => {
    let alive = true;
    void fetchRemoteTranscribeEngine().then((remote) => {
      if (alive && remote) setEngine(remote);
    });
    return () => { alive = false; };
  }, []);
  const pickEngine = (id: TranscribeEngine) => { storeTranscribeEngine(id); setEngine(id); };
  const handleChange = (id: string) => {
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch { /* ignore */ }
    onChange(id);
  };

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-xl mx-auto">
        <h2 className={`text-base font-semibold mb-1 ${isLight ? 'text-slate-900' : 'text-white'}`}>Model</h2>
        <p className={`text-xs mb-5 ${isLight ? 'text-slate-500' : 'text-white/50'}`}>
          Select a model. Workers AI models use a persistent WebSocket agent hosted on Cloudflare. Claude, OpenAI, xAI, Gemini and Kimi models use the SSE chat path.
        </p>

        <div className="flex flex-col gap-3">
          {MODELS.filter((m) => !m.id.startsWith('ollama/') || isLocalDev()).map((m) => {
            const selected = model === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => handleChange(m.id)}
                className={`w-full text-left rounded-xl border px-4 py-4 transition-colors ${
                  selected
                    ? isLight ? 'border-sky-500/60 bg-sky-50' : 'border-sky-500/60 bg-sky-500/10'
                    : isLight ? 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50' : 'border-white/10 bg-white/[0.03] hover:border-white/20 hover:bg-white/[0.06]'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center gap-2">
                    <span className={`h-3 w-3 rounded-full border-2 flex-shrink-0 ${
                      selected ? 'border-sky-400 bg-sky-400' : isLight ? 'border-slate-300' : 'border-white/30'
                    }`} />
                    <span className={`text-sm font-semibold ${isLight ? 'text-slate-900' : 'text-white'}`}>{m.name}</span>
                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${m.badgeColor}`}>
                      {m.badge}
                    </span>
                  </div>
                  <span className={`text-[11px] font-mono ${isLight ? 'text-slate-500' : 'text-white/40'}`}>
                    {m.badge === 'Workers AI' || m.badge === 'Image Gen' ? 'Free tier / per neuron' : m.badge === 'OpenAI' ? 'OpenAI billing' : m.inputCost === 0 && m.outputCost === 0 ? 'Free (local)' : `$${m.inputCost.toFixed(2)} / $${m.outputCost.toFixed(2)} per MTok`}
                  </span>
                </div>
                <p className={`text-xs ml-5 ${isLight ? 'text-slate-500' : 'text-white/50'}`}>{m.description}</p>
              </button>
            );
          })}
        </div>

        <p className={`mt-6 text-[11px] ${isLight ? 'text-slate-400' : 'text-white/30'}`}>
          Pricing shown as input / output per million tokens.
          Auto shows the range: Haiku 5.5 input up to Sonnet 5.5 output.
        </p>

        <h2 className={`text-base font-semibold mt-8 mb-1 ${isLight ? 'text-slate-900' : 'text-white'}`}>Transcription</h2>
        <p className={`text-xs mb-5 ${isLight ? 'text-slate-500' : 'text-white/50'}`}>
          The model that turns audio into text: an audio file transcribed here, and a recording the agent transcribes. The pick is sent with each message and replaces whatever model the agent names itself.
        </p>
        <div className="flex flex-col gap-3">
          {TRANSCRIBE_ENGINES.map((e) => {
            const selected = engine === e.id;
            return (
              <button
                key={e.id}
                type="button"
                onClick={() => pickEngine(e.id)}
                className={`w-full text-left rounded-xl border px-4 py-4 transition-colors ${
                  selected
                    ? isLight ? 'border-sky-500/60 bg-sky-50' : 'border-sky-500/60 bg-sky-500/10'
                    : isLight ? 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50' : 'border-white/10 bg-white/[0.03] hover:border-white/20 hover:bg-white/[0.06]'
                }`}
              >
                <div className="flex items-center gap-2 mb-1">
                  <span className={`h-3 w-3 rounded-full border-2 flex-shrink-0 ${
                    selected ? 'border-sky-400 bg-sky-400' : isLight ? 'border-slate-300' : 'border-white/30'
                  }`} />
                  <span className={`text-sm font-semibold ${isLight ? 'text-slate-900' : 'text-white'}`}>{e.name}</span>
                  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${isLight ? 'bg-slate-100 text-slate-600' : 'bg-white/10 text-white/70'}`}>{e.badge}</span>
                </div>
                <p className={`text-xs ml-5 ${isLight ? 'text-slate-500' : 'text-white/50'}`}>{e.description}</p>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
