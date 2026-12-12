// The transcription model picked in Model settings (2026-12-06, architect: the model is picked in
// the list, not by phrasing it in a message). It applies to an audio file transcribed in the
// browser here and to transcribe_contact_recording when the agent calls it: the pick is sent with
// the chat request and agent-worker puts it in the tool call itself.
// Three real models; whisper-1 is picked until the person picks another (architect 2026-12-06, option B).
export type TranscribeEngine = 'openai' | 'gpt-transcribe' | 'azure-eu-transcribe' | 'cloudflare';

export const TRANSCRIBE_ENGINES: { id: TranscribeEngine; name: string; badge: string; description: string }[] = [
  { id: 'openai', name: 'OpenAI whisper-1', badge: 'OpenAI', description: 'Your own OpenAI key. One timestamp per part. OpenAI shuts this model down 26 Feb 2027.' },
  { id: 'gpt-transcribe', name: 'OpenAI gpt-transcribe', badge: 'OpenAI', description: 'The successor to whisper-1. Your own OpenAI key. One timestamp per part.' },
  { id: 'azure-eu-transcribe', name: 'Azure EU gpt-4o-transcribe', badge: 'Azure EU', description: 'Sweden Central (EUR Data Zone). Keeps audio and transcription strictly inside EU/EEA.' },
  { id: 'cloudflare', name: 'Cloudflare Whisper large-v3-turbo', badge: 'Workers AI', description: 'Runs on Cloudflare, paid by the platform; no OpenAI key. A recording gets a timestamp about every minute.' },
];

// gpt-transcribe until the person picks another (architect 2026-12-06).
const DEFAULT_ENGINE: TranscribeEngine = 'gpt-transcribe';
const KEY = 'agent_builder_transcribe_engine';
const AGENT_API = 'https://agent.vegvisr.org';
const TRANSCRIBE_PREF_ENDPOINT = 'https://openai.vegvisr.org/preferences/transcribe-engine';

function readStoredToken(): string | null {
  try {
    const raw = localStorage.getItem('user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const t = parsed?.emailVerificationToken;
    return typeof t === 'string' && t.trim() ? t.trim() : null;
  } catch {
    return null;
  }
}

export function getStoredTranscribeEngine(): TranscribeEngine {
  try {
    const s = localStorage.getItem(KEY) || '';
    return TRANSCRIBE_ENGINES.some((e) => e.id === s) ? (s as TranscribeEngine) : DEFAULT_ENGINE;
  } catch {
    return DEFAULT_ENGINE;
  }
}

export function storeTranscribeEngine(id: TranscribeEngine) {
  try {
    localStorage.setItem(KEY, id);
  } catch { /* ignore */ }
  const token = readStoredToken();
  if (!token) return;
  void fetch(TRANSCRIBE_PREF_ENDPOINT, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-API-Token': token },
    body: JSON.stringify({ engine: id }),
  }).catch(() => { /* best-effort remote sync */ });
}

export async function fetchRemoteTranscribeEngine(): Promise<TranscribeEngine | null> {
  const token = readStoredToken();
  if (!token) return null;
  try {
    const res = await fetch(TRANSCRIBE_PREF_ENDPOINT, {
      headers: { 'X-API-Token': token },
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as { engine?: string; isDefault?: boolean } | null;
    if (!data?.engine || data.isDefault) return null;
    if (!TRANSCRIBE_ENGINES.some((e) => e.id === data.engine)) return null;
    const engine = data.engine as TranscribeEngine;
    try { localStorage.setItem(KEY, engine); } catch { /* ignore */ }
    return engine;
  } catch {
    return null;
  }
}

/** The model name openai-worker /audio is given for the OpenAI / Azure EU picks. */
export const openAiModelFor = (e: TranscribeEngine) =>
  e === 'azure-eu-transcribe' ? 'azure-eu-transcribe' : e === 'gpt-transcribe' ? 'gpt-transcribe' : 'whisper-1';

// Cloudflare Whisper takes the audio inside the request as text, so a piece is made small first:
// mono, 16 kHz (what the model hears anyway). Two minutes is about 4 MB.
async function toMono16kWav(blob: Blob): Promise<Blob> {
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const Off = window.OfflineAudioContext || (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!Ctx || !Off) return blob;
  const ctx = new Ctx();
  let buf: AudioBuffer;
  try {
    buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch {
    return blob; // a format the browser cannot decode: sent as it is
  } finally {
    await ctx.close().catch(() => {});
  }
  const off = new Off(1, Math.max(1, Math.ceil(buf.duration * 16000)), 16000);
  const src = off.createBufferSource();
  src.buffer = buf;
  src.connect(off.destination);
  src.start();
  const mono = (await off.startRendering()).getChannelData(0);
  const view = new DataView(new ArrayBuffer(44 + mono.length * 2));
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); view.setUint32(4, 36 + mono.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, mono.length * 2, true);
  for (let i = 0; i < mono.length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, mono[i])) * 0x7fff, true);
  return new Blob([view.buffer], { type: 'audio/wav' });
}

/** One piece through Cloudflare Whisper (agent-worker /transcribe/piece). Returns { text }. */
export async function transcribePieceCloudflare(blob: Blob, fileName: string, language: string, token: string): Promise<{ text: string }> {
  const small = await toMono16kWav(blob);
  if (small.size > 12 * 1024 * 1024) throw new Error(`This audio is ${(small.size / 1048576).toFixed(1)} MB in one piece; Cloudflare Whisper takes at most 12 MB here. Pick another transcription model.`);
  const form = new FormData();
  form.append('file', small, small === blob ? fileName : fileName.replace(/\.[^.]+$/, '') + '.wav');
  if (language) form.append('language', language);
  const res = await fetch(`${AGENT_API}/transcribe/piece`, { method: 'POST', headers: token ? { 'X-API-Token': token } : undefined, body: form });
  const j = (await res.json().catch(() => null)) as { text?: string; error?: string } | null;
  if (!res.ok) throw new Error(j?.error || `Transcription failed (HTTP ${res.status})`);
  return { text: (j?.text || '').trim() };
}
