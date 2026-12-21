// Server-side transcription of a recording that is too big for one Whisper call.
//
// Whisper takes at most 25 MB per request; Contact Hub recordings are 24–57 MB (WebM/Opus,
// 128 kbit/s, measured 2026-10-27). The chat transcribes in the browser (AudioContext → 2-minute
// WAV chunks), which the MCP server cannot do — it has no browser. This does the same on the
// server WITHOUT re-encoding: a MediaRecorder WebM is a short header (EBML, Info, Tracks)
// followed by Clusters of ~30 s each, so header + a run of whole Clusters is itself a valid WebM
// file. Verified on a 40-minute recording: 8 pieces, each decodes cleanly and Whisper returns
// Norwegian text.
//
// Memory: a Worker has 128 MB. The pieces are Blobs built from views into the one download, and
// only CONCURRENCY of them are in flight at once, so a 57 MB file stays well under the limit.

import { splitAudio, planMp4FromMoov, isMp4 } from './audio-split.js'

export const WHISPER_MAX_BYTES = 24 * 1024 * 1024
export const CHUNK_BYTES = 8 * 1024 * 1024
// gpt-4o-transcribe stays sharp and avoids repetition/skips on ~4–5 min pieces (~3 MB M4A).
export const AZURE_EU_CHUNK_BYTES = 3 * 1024 * 1024
// OpenAI gpt-transcribe rejects audio longer than 1400 s even when low-bitrate M4A fits under
// 24 MB. Capping MP4/M4A pieces at 15 min (8 min on Azure EU) avoids that ceiling and guarantees
// regular [mm:ss] timestamps.
export const MAX_PIECE_SECONDS = 900
export const AZURE_EU_MAX_PIECE_SECONDS = 480
const CONCURRENCY = 4

const ID_EBML = 0x1a45dfa3
const ID_SEGMENT = 0x18538067
const ID_INFO = 0x1549a966
const ID_TRACKS = 0x1654ae6b
const ID_CLUSTER = 0x1f43b675
const ID_TIMECODE = 0xe7

// EBML variable-length integer at p. keepMarker=true reads an element ID (marker bit kept).
function vint(buf, p, keepMarker) {
  const b = buf[p]
  if (b === undefined) throw new Error('truncated WebM')
  let len = 1
  let mask = 0x80
  while (len <= 8 && !(b & mask)) { mask >>= 1; len++ }
  if (len > 8) throw new Error('invalid EBML length')
  let value = keepMarker ? b : (b & (mask - 1))
  let allOnes = (b & (mask - 1)) === mask - 1
  for (let i = 1; i < len; i++) {
    value = value * 256 + buf[p + i]
    if (buf[p + i] !== 0xff) allOnes = false
  }
  return { value, len, unknown: !keepMarker && allOnes }
}

export function isWebm(buf) {
  return buf.length > 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3
}

/**
 * Split a WebM at Cluster boundaries.
 * Returns [{ parts: Uint8Array[], bytes, startMs }]: each piece is
 * EBML header + Segment (unknown size) + Info + Tracks + whole Clusters, at most maxBytes.
 */
export function splitWebm(buf, maxBytes = CHUNK_BYTES) {
  const ebml = vint(buf, 0, true)
  if (ebml.value !== ID_EBML) throw new Error('not a WebM file')
  const ebmlSize = vint(buf, ebml.len, false)
  const segAt = ebml.len + ebmlSize.len + ebmlSize.value
  const seg = vint(buf, segAt, true)
  if (seg.value !== ID_SEGMENT) throw new Error('WebM has no Segment')
  const segSize = vint(buf, segAt + seg.len, false)
  let p = segAt + seg.len + segSize.len

  const keep = []
  const clusters = []
  while (p < buf.length) {
    const id = vint(buf, p, true)
    const size = vint(buf, p + id.len, false)
    const dataAt = p + id.len + size.len
    if (id.value === ID_CLUSTER && size.unknown) {
      // A live-mode recording (no cluster sizes) would need a byte scan; none seen so far.
      throw new Error('WebM clusters have no size (live-mode file) — cannot split')
    }
    const end = Math.min(dataAt + size.value, buf.length)
    if (id.value === ID_INFO || id.value === ID_TRACKS) keep.push(buf.subarray(p, end))
    if (id.value === ID_CLUSTER) {
      let startMs = 0
      const tid = vint(buf, dataAt, true)
      if (tid.value === ID_TIMECODE) {
        const tsz = vint(buf, dataAt + tid.len, false)
        const at = dataAt + tid.len + tsz.len
        for (let i = 0; i < tsz.value; i++) startMs = startMs * 256 + buf[at + i]
      }
      clusters.push({ start: p, end, startMs })
    }
    if (size.unknown) break
    p = end
  }
  if (!clusters.length) throw new Error('WebM has no audio clusters')

  // Segment with "unknown size" (8-byte vint, all ones), so a piece never claims the whole file's length.
  const segHeader = new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
  const head = [buf.subarray(0, segAt), segHeader, ...keep]
  const headBytes = head.reduce((n, a) => n + a.length, 0)

  const pieces = []
  let cur = null
  for (const c of clusters) {
    const len = c.end - c.start
    if (cur && cur.bytes + len > maxBytes) { pieces.push(cur); cur = null }
    if (!cur) cur = { parts: [...head], bytes: headBytes, startMs: c.startMs }
    cur.parts.push(buf.subarray(c.start, c.end))
    cur.bytes += len
  }
  if (cur) pieces.push(cur)
  return pieces
}

export function formatClock(ms) {
  const s = Math.floor((ms || 0) / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(sec).padStart(2, '0')
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

// keyOpts (2026-12-02): { userId, requireUserKey }. userId lets openai-worker pay with that user's own
// OpenAI key (trusted over the binding). requireUserKey (vegr.ai) makes it refuse instead of falling
// back to the platform key; that refusal stops the whole transcription (code 'no_key').
async function whisper(env, blob, fileName, language, keyOpts = {}, model = 'whisper-1') {
  const fd = new FormData()
  fd.append('file', blob, fileName)
  fd.append('model', model)
  if (language) fd.append('language', language)
  if (keyOpts.userId) fd.append('userId', keyOpts.userId)
  const headers = keyOpts.requireUserKey ? { 'X-Require-User-Key': '1' } : undefined
  const target = env.OPENAI_WORKER?.fetch
    ? (req) => env.OPENAI_WORKER.fetch('https://openai-worker/audio', req)
    : (req) => fetch('https://openai.vegvisr.org/audio', req)
  let lastErr = null
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await target({ method: 'POST', body: fd, ...(headers ? { headers } : {}) })
      const data = await res.json().catch(() => ({}))
      if (res.status === 403 && data?.code === 'no_key') throw Object.assign(new Error(data.error), { code: 'no_key' })
      if (!res.ok) throw new Error(data?.error?.message || data?.error || `Whisper HTTP ${res.status}`)
      return String(data.text || data.transcription || '').trim()
    } catch (e) {
      lastErr = e
    }
  }
  throw lastErr
}

// ── Engines (2026-12-06) ──────────────────────────────────────────────────────────────────────
// whisper-1 shuts down 26 Feb 2027 and its successor at OpenAI (gpt-transcribe) returns no
// timestamps. 'cloudflare' is the second engine, so the two can be compared on real recordings
// before one is chosen: Whisper large-v3-turbo on Workers AI (env.AI), which returns segments
// with start times. It is paid by the platform, not with the caller's OpenAI key, and the audio
// goes to Cloudflare instead of OpenAI. 'openai' stays the default; nothing changes for a caller
// that names no engine.
// 'gpt-transcribe' (same day): OpenAI's successor to whisper-1, through the same openai-worker
// door and the same key rule. It returns no timestamps, so its text is stamped per part, like
// whisper-1's here. The person picks one of the three in the app (Transkripsjon); the pick is
// sent with the request and wins over whatever the assistant put in the tool call.
export const ENGINES = {
  openai: { model: 'whisper-1', label: 'OpenAI whisper-1' },
  'gpt-transcribe': { model: 'gpt-transcribe', label: 'OpenAI gpt-transcribe' },
  'azure-eu-transcribe': { model: 'azure-eu-transcribe', label: 'Azure EU gpt-4o-transcribe' },
  cloudflare: { model: '@cf/openai/whisper-large-v3-turbo', label: 'Cloudflare Whisper large-v3-turbo' },
}
export const isEngine = (name) => typeof name === 'string' && Object.prototype.hasOwnProperty.call(ENGINES, name)
export const engineOf = (name) => (isEngine(name) ? name : 'openai')
const CF_CONCURRENCY = 2

function toBase64(bytes) {
  let bin = ''
  const STEP = 0x8000
  for (let i = 0; i < bytes.length; i += STEP) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP))
  return btoa(bin)
}

// One piece through Workers AI. Returns { text, segments:[{ start (seconds into the piece), text }], seconds }.
async function cfWhisper(env, blob, language) {
  if (!env.AI?.run) throw new Error('Cloudflare Workers AI is not available here (no AI binding)')
  const audio = toBase64(new Uint8Array(await blob.arrayBuffer()))
  const out = await env.AI.run(ENGINES.cloudflare.model, { audio, task: 'transcribe', ...(language ? { language } : {}) })
  const segments = (Array.isArray(out?.segments) ? out.segments : [])
    .map((sg) => ({ start: Number(sg.start) || 0, text: String(sg.text || '').trim() }))
    .filter((sg) => sg.text)
  return { text: String(out?.text || '').trim(), segments, seconds: Number(out?.transcription_info?.duration) || 0 }
}

/**
 * One piece through the Cloudflare engine, for a browser that has already cut the recording up
 * (the apps' own audio-file transcription sends 2-minute WAV pieces). Returns
 * { text, segments, seconds, model, ms }. The OpenAI engines are not offered here: a browser
 * reaches them at openai-worker /audio, with the person's own key.
 */
export async function transcribePieceCloudflare(env, blob, language) {
  const started = Date.now()
  const r = await cfWhisper(env, blob, language)
  return { ...r, model: ENGINES.cloudflare.model, ms: Date.now() - started }
}

// Segments of one piece -> "[mm:ss] …" paragraphs, a new one about every minute, each stamped with
// where it starts in the WHOLE recording (the piece's own start + the segment's).
export function segmentParagraphs(segments, pieceStartMs, everyMs = 60_000) {
  const paras = []
  for (const sg of segments) {
    const at = (pieceStartMs || 0) + Math.round(sg.start * 1000)
    const last = paras[paras.length - 1]
    if (!last || at - last.at >= everyMs) paras.push({ at, text: sg.text })
    else last.text += ` ${sg.text}`
  }
  return paras.map((p) => `[${formatClock(p.at)}] ${p.text}`).join('\n\n')
}

/**
 * Transcribe audio bytes. A file over the Whisper limit is split without re-encoding: WebM at
 * Cluster boundaries, MP4/M4A, WAV and MP3 by audio-split.js; any other format must fit in one
 * call. Returns { text, chunks, failed, engine, model, ms, audioSeconds }.
 * text is "[mm:ss] …" paragraphs: one per piece with engine 'openai', like the chat's browser
 * transcription; about one a minute with engine 'cloudflare', which knows where each sentence starts.
 */
export async function transcribeAudioBytes(env, buf, { fileName = 'audio.webm', contentType = 'audio/webm', language = 'no', userId = null, requireUserKey = false, engine = 'openai' } = {}) {
  const chunkLimit = engine === 'azure-eu-transcribe' ? AZURE_EU_CHUNK_BYTES : CHUNK_BYTES
  const singleLimit = engine === 'azure-eu-transcribe' ? AZURE_EU_CHUNK_BYTES : WHISPER_MAX_BYTES
  const maxSeconds = engine === 'azure-eu-transcribe' ? AZURE_EU_MAX_PIECE_SECONDS : MAX_PIECE_SECONDS
  let pieces
  let pieceExt = null
  if (buf.length <= singleLimit) {
    // Low-bitrate M4A (e.g. 43 min at 48 kbps = 16 MB) or an MP4 video under singleLimit: split
    // when duration exceeds maxSeconds, or extract pure audio when video dominates the container.
    let splitSmall = null
    if (isMp4(buf)) {
      try {
        const s = splitAudio(buf, chunkLimit, maxSeconds)
        if (s && (s.pieces.length > 1 || (s.pieces[0].bytes < buf.length * 0.8))) splitSmall = s
      } catch { /* fall back to sending original bytes */ }
    }
    if (splitSmall) {
      pieces = splitSmall.pieces
      pieceExt = splitSmall.ext
      contentType = splitSmall.contentType
    } else {
      pieces = [{ parts: [buf], bytes: buf.length, startMs: 0 }]
    }
  } else if (isWebm(buf)) {
    pieces = splitWebm(buf, chunkLimit)
  } else {
    // MP4/M4A, WAV, MP3 (audio-split.js). The pieces are files of that kind, whatever the
    // recording was named, so the name and type sent to Whisper come from the splitter.
    const split = splitAudio(buf, chunkLimit, maxSeconds)
    if (!split) {
      if (buf.length <= WHISPER_MAX_BYTES) {
        pieces = [{ parts: [buf], bytes: buf.length, startMs: 0 }]
      } else {
        throw new Error(`The file is ${(buf.length / 1048576).toFixed(1)} MB and not WebM, MP4/M4A, WAV or MP3; only those can be split on the server (Whisper takes at most 24 MB).`)
      }
    } else {
      pieces = split.pieces
      pieceExt = split.ext
      contentType = split.contentType
      const tooBig = pieces.find(p => p.bytes > WHISPER_MAX_BYTES)
      if (tooBig) throw new Error(`A ${split.format} piece is ${(tooBig.bytes / 1048576).toFixed(1)} MB and cannot be made smaller; Whisper takes at most 24 MB.`)
    }
  }
  const ext = pieceExt || (fileName.split('.').pop() || 'webm').toLowerCase()
  return whisperPieces(env, pieces, { ext, contentType, language, concurrency: CONCURRENCY, partsOf: (p) => p.parts, keyOpts: { userId, requireUserKey }, engine })
}

// Send pieces to Whisper, `concurrency` at a time, and join the text. partsOf(piece) gives the
// piece's bytes (may be async: the range path fetches them only now, so they are freed as soon
// as that piece is sent).
async function whisperPieces(env, pieces, { ext, contentType, language, concurrency, partsOf, keyOpts = {}, engine = 'openai' }) {
  const eng = engineOf(engine)
  const started = Date.now()
  if (eng === 'cloudflare') concurrency = Math.min(concurrency, CF_CONCURRENCY)
  const results = new Array(pieces.length)
  let next = 0
  const worker = async () => {
    while (next < pieces.length) {
      const i = next++
      const piece = pieces[i]
      try {
        const blob = new Blob(await partsOf(piece), { type: contentType })
        if (eng === 'cloudflare') {
          const r = await cfWhisper(env, blob, language)
          results[i] = { ok: true, text: r.text, segments: r.segments, seconds: r.seconds }
        } else {
          results[i] = { ok: true, text: await whisper(env, blob, `part_${i + 1}.${ext}`, language, keyOpts, ENGINES[eng].model) }
        }
      } catch (e) {
        if (e.code === 'no_key') throw e
        results[i] = { ok: false, error: e.message, text: `[Feil i denne delen: ${e.message}]` }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, pieces.length) }, worker))
  // Every part failed: there is no transcript, only error lines. Until 2026-12-06 those lines were
  // returned as the text, so a recording whose key had expired was saved, summarised and tagged as
  // done from six copies of "Your API key has been invalidated".
  const failed = results.filter(r => !r.ok)
  if (failed.length === pieces.length) {
    throw new Error(`Transcription failed in ${pieces.length === 1 ? 'the only part' : `all ${pieces.length} parts`} (${ENGINES[eng].model}): ${String(failed[0].error || 'unknown error').replace(/[.\s]+$/, '')}. Nothing was saved.`)
  }
  const text = pieces
    .map((p, i) => {
      const r = results[i]
      if (r.ok && r.segments?.length) return segmentParagraphs(r.segments, p.startMs)
      return r.text ? `[${formatClock(p.startMs)}] ${r.text}` : ''
    })
    .filter(Boolean)
    .join('\n\n')
  return {
    text,
    chunks: pieces.length,
    failed: failed.length,
    engine: eng,
    model: ENGINES[eng].model,
    ms: Date.now() - started,
    // Only the Cloudflare engine says how long the audio it heard was.
    audioSeconds: Math.round(results.reduce((n, r) => n + (r.seconds || 0), 0)),
  }
}

// ── Large MP4/M4A by HTTP Range (2026-11-21) ──────────────────────────────────────────────────
// A Zoom recording of a 90-minute group conversation is 85–90 MB: more than transcribeAudioBytes
// can hold (the whole file + the pieces in flight, in a Worker's 128 MB). Here the file is never
// downloaded whole: the top-level box headers are read with small Range requests, then the moov
// index (about 1–3 MB), and each piece's sample bytes are fetched only when that piece goes to
// Whisper. In memory at once: the index plus RANGE_CONCURRENCY pieces of ≤ CHUNK_BYTES.
export const RANGE_CONCURRENCY = 2
const MAX_MOOV_BYTES = 32 * 1024 * 1024

async function fetchRange(fetchFn, url, start, end) { // [start, end)
  const res = await fetchFn(url, { headers: { Range: `bytes=${start}-${end - 1}` } })
  if (res.status !== 206) {
    try { await res.body?.cancel() } catch { /* nothing to release */ }
    throw new Error(`the server did not answer a Range request (HTTP ${res.status})`)
  }
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.length !== end - start) throw new Error(`Range ${start}-${end - 1} returned ${buf.length} bytes`)
  return buf
}

// Fetch one or many non-contiguous audio byte runs from an MP4.
// For audio-only M4A there is 1 contiguous run (one plain Range read). For an interleaved video
// MP4 (e.g. a 290 MB Realtime meeting), video frames sit between every audio chunk, producing
// hundreds of tiny runs per piece. Streaming ONE Range over [firstStart, lastEnd) and copying
// ONLY the audio slices as stream chunks arrive keeps subrequests at 1 per piece and memory at
// the audio piece size (~3–8 MB), discarding all video bytes on the fly.
async function fetchRangesStreamed(fetchFn, url, ranges) {
  if (!ranges.length) return new Uint8Array(0)
  if (ranges.length === 1) return fetchRange(fetchFn, url, ranges[0].start, ranges[0].end)

  let wantBytes = 0
  const items = ranges.map((r) => {
    const len = r.end - r.start
    const dst = wantBytes
    wantBytes += len
    return { start: r.start, end: r.end, dst }
  })
  const sorted = [...items].sort((a, b) => a.start - b.start)
  const spanStart = sorted[0].start
  let spanEnd = sorted[0].end
  for (const r of sorted) if (r.end > spanEnd) spanEnd = r.end

  const res = await fetchFn(url, { headers: { Range: `bytes=${spanStart}-${spanEnd - 1}` } })
  if (res.status !== 206) {
    try { await res.body?.cancel() } catch { /* nothing to release */ }
    throw new Error(`the server did not answer a Range request (HTTP ${res.status})`)
  }

  const out = new Uint8Array(wantBytes)
  let copied = 0
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    let pos = spanStart
    let idx = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || !value.length) continue
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
        const chunkEnd = pos + chunk.length
        while (idx < sorted.length && sorted[idx].end <= pos) idx++
        for (let j = idx; j < sorted.length && sorted[j].start < chunkEnd; j++) {
          const r = sorted[j]
          if (r.end <= pos) continue
          const ovStart = pos > r.start ? pos : r.start
          const ovEnd = chunkEnd < r.end ? chunkEnd : r.end
          out.set(chunk.subarray(ovStart - pos, ovEnd - pos), r.dst + (ovStart - r.start))
          copied += ovEnd - ovStart
        }
        pos = chunkEnd
        if (pos >= spanEnd) break
      }
    } finally {
      try { await reader.cancel() } catch { /* stream already closed */ }
    }
  } else {
    const buf = new Uint8Array(await res.arrayBuffer())
    const expectedSpan = spanEnd - spanStart
    if (buf.length < expectedSpan) throw new Error(`Range ${spanStart}-${spanEnd - 1} returned ${buf.length} bytes`)
    for (const r of sorted) {
      out.set(buf.subarray(r.start - spanStart, r.end - spanStart), r.dst)
      copied += r.end - r.start
    }
  }
  if (copied !== wantBytes) throw new Error(`Range ${spanStart}-${spanEnd - 1} copied ${copied} of ${wantBytes} audio bytes`)
  return out
}

/**
 * Transcribe a plain MP4/M4A at `url` of `totalBytes` bytes without holding it in memory.
 * The URL must answer Range requests with 206 (R2 does). Works on both audio-only M4A and
 * interleaved video+audio MP4 (e.g. Vegvisr Realtime recordings). Same result shape as transcribeAudioBytes.
 */
export async function transcribeMp4FromUrl(env, url, totalBytes, { language = 'no', fetchFn = fetch, userId = null, requireUserKey = false, engine = 'openai' } = {}) {
  const u32 = (b, p) => ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3]
  let moov = null
  let p = 0
  let boxes = 0
  while (p + 8 <= totalBytes) {
    if (++boxes > 64) throw new Error('MP4 has too many top-level boxes to read by range')
    const h = await fetchRange(fetchFn, url, p, Math.min(p + 16, totalBytes))
    let size = u32(h, 0)
    const type = String.fromCharCode(h[4], h[5], h[6], h[7])
    if (boxes === 1 && !['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip'].includes(type)) {
      throw new Error('the file is not MP4/M4A')
    }
    if (size === 1) size = u32(h, 8) * 4294967296 + u32(h, 12)
    else if (size === 0) size = totalBytes - p
    if (size < 8) throw new Error('MP4 box with an impossible size')
    if (type === 'moof') throw new Error('fragmented MP4 cannot be split by range')
    if (type === 'moov') moov = { start: p, end: Math.min(p + size, totalBytes) }
    p += size
  }
  if (!moov) throw new Error('MP4 has no moov box (the recording is incomplete) — cannot split')
  if (moov.end - moov.start > MAX_MOOV_BYTES) throw new Error('the MP4 index is too large')
  const moovBytes = await fetchRange(fetchFn, url, moov.start, moov.end)
  const chunkLimit = engine === 'azure-eu-transcribe' ? AZURE_EU_CHUNK_BYTES : CHUNK_BYTES
  const maxSeconds = engine === 'azure-eu-transcribe' ? AZURE_EU_MAX_PIECE_SECONDS : MAX_PIECE_SECONDS
  const pieces = planMp4FromMoov(moovBytes, totalBytes, chunkLimit, maxSeconds)
  const tooBig = pieces.find(pc => pc.bytes > WHISPER_MAX_BYTES)
  if (tooBig) throw new Error(`An MP4/M4A piece is ${(tooBig.bytes / 1048576).toFixed(1)} MB and cannot be made smaller; Whisper takes at most 24 MB.`)
  const partsOf = async (piece) => {
    const out = []
    const pendingRanges = []
    const flushRanges = async () => {
      if (!pendingRanges.length) return
      out.push(await fetchRangesStreamed(fetchFn, url, pendingRanges.splice(0)))
    }
    for (const part of piece.parts) {
      if (part instanceof Uint8Array) {
        await flushRanges()
        out.push(part)
      } else {
        pendingRanges.push(part)
      }
    }
    await flushRanges()
    return out
  }
  return whisperPieces(env, pieces, { ext: 'm4a', contentType: 'audio/mp4', language, concurrency: RANGE_CONCURRENCY, partsOf, keyOpts: { userId, requireUserKey }, engine })
}
