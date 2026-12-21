// Server-side transcription of a Vegvisr Realtime recording (2026-12-21).
//
// Realtime recordings are typically 100–500 MB 1080p H.264 + AAC .mp4 files in R2.
// Previously MCP could only read an already-saved sidecar transcript (realtime_get_transcript),
// forcing the user to download the video, run ffmpeg locally, and upload an .m4a to Dropbox.
//
// This runs directly on the server:
//   1. Verifies ownership via realtime-worker (GET /realtime/recordings as the caller).
//   2. Reuses an existing transcript sidecar if present (unless force=true).
//   3. Extracts ONLY the AAC audio track from the .mp4 via streaming HTTP Range requests
//      (transcribeMp4FromUrl), holding only ~3–8 MB of audio in memory per piece and discarding
//      video bytes on the fly — no ffmpeg, no 80 MB ceiling, works up to 1 GB.
//   4. Saves the transcript sidecar beside the recording in Realtime (POST /realtime/recordings/transcript),
//      so realtime_get_transcript and the Realtime app immediately see it.
//   5. Optionally writes a fulltext transcript node to an existing graphId or creates a new private
//      graph (when saveToGraph=true) with an embedded video node and transcript node.

import { transcribeMp4FromUrl, transcribeAudioBytes, isEngine } from './server-transcribe.js'

export const REALTIME_TRANSCRIBE_MAX_BYTES = 1024 * 1024 * 1024 // 1 GB for MP4 via streaming Range
export const REALTIME_DIRECT_MAX_BYTES = 80 * 1024 * 1024       // 80 MB for non-MP4 (e.g. WebM)
const TRANSCRIPT_SUFFIX = '.transcript.json'

function isMp4Like(name, contentType) {
  const ext = (/\.([a-z0-9]{2,5})$/i.exec(String(name || '')) || [])[1]?.toLowerCase()
  if (ext && ['m4a', 'mp4', 'm4v', 'mov', 'webm', 'wav', 'mp3', 'ogg', 'flac', 'opus'].includes(ext)) {
    return ['m4a', 'mp4', 'm4v', 'mov'].includes(ext)
  }
  return /audio\/(mp4|x-m4a|m4a)|video\/(mp4|quicktime)/i.test(String(contentType || ''))
}

async function callRealtime(env, token, path, init = {}) {
  if (!env.REALTIME_WORKER?.fetch) {
    throw Object.assign(new Error('The REALTIME_WORKER service binding is not configured on agent-worker.'), { status: 500 })
  }
  const res = await env.REALTIME_WORKER.fetch(`https://api.vegvisr.org${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', 'X-API-Token': token, ...(init.headers || {}) },
  })
  const data = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, data }
}

async function probeMedia(fetchFn, url, fallbackSize = 0) {
  let totalBytes = Number(fallbackSize) || 0
  let contentType = ''
  try {
    const head = await fetchFn(url, { method: 'HEAD' })
    if (head.ok) {
      const cl = Number(head.headers.get('content-length')) || 0
      if (cl > 0) totalBytes = cl
      contentType = head.headers.get('content-type') || ''
    }
  } catch { /* fall through to range probe */ }

  if (!totalBytes) {
    const probe = await fetchFn(url, { headers: { Range: 'bytes=0-0' } })
    try { await probe.body?.cancel() } catch { /* nothing to release */ }
    if (!probe.ok && probe.status !== 206) {
      throw Object.assign(new Error(`Could not access the recording file (HTTP ${probe.status}).`), { status: 502 })
    }
    const cr = probe.headers.get('content-range') || ''
    const m = /\/(\d+)$/.exec(cr)
    if (m) totalBytes = Number(m[1]) || 0
    else totalBytes = Number(probe.headers.get('content-length')) || 0
    if (!contentType) contentType = probe.headers.get('content-type') || ''
  }
  return { totalBytes, contentType }
}

async function saveTranscriptToGraph(env, { email, graphId, world, title, subject, dateLabel, timeLabel, took, chunks, playUrl, key, text }) {
  if (!env.KG_WORKER?.fetch) {
    throw Object.assign(new Error('Transcribed, but KG_WORKER binding is not configured.'), { status: 500 })
  }
  const kgHeaders = {
    'Content-Type': 'application/json',
    ...(email ? { 'x-acting-user-email': email } : {}),
  }
  const nodeId = crypto.randomUUID()
  const transcriptNode = {
    id: nodeId,
    label: `# ${title}`,
    type: 'fulltext',
    info: `**${subject}** · ${dateLabel} kl. ${timeLabel}${chunks ? ` · ${chunks} del${chunks === 1 ? '' : 'er'}` : ''}${took ? ` · ${took}` : ''}\n\n${text}`,
    color: '#4A90D9',
    bibl: playUrl ? [playUrl] : [],
    visible: true,
  }

  let storedWorld = typeof world === 'string' && world.trim() ? world.trim().toLowerCase() : null
  let targetGraphId = typeof graphId === 'string' && graphId.trim() ? graphId.trim() : null

  if (targetGraphId) {
    const res = await env.KG_WORKER.fetch('https://knowledge-graph-worker/addNode', {
      method: 'POST',
      headers: kgHeaders,
      body: JSON.stringify({ graphId: targetGraphId, node: transcriptNode }),
    })
    if (!res.ok) {
      const t = await res.text().catch(() => '')
      throw Object.assign(new Error(`Transcribed, but adding the node to graph ${targetGraphId} failed (${res.status}): ${t.slice(0, 200)}`), { status: 502 })
    }
    const addData = await res.json().catch(() => ({}))
    const hdrWorld = res.headers.get('X-Graph-World')
    if (addData?.world) storedWorld = addData.world
    else if (hdrWorld) storedWorld = hdrWorld
  } else {
    targetGraphId = crypto.randomUUID()
    const nodes = []
    const edges = []
    if (playUrl) {
      const videoNodeId = crypto.randomUUID()
      nodes.push({
        id: videoNodeId,
        label: subject,
        type: 'video',
        info: `Vegvisr Realtime recording (\`${key}\`) · ${dateLabel} kl. ${timeLabel}`,
        color: '#1e3a5f',
        path: playUrl,
        imageWidth: '100%',
        imageHeight: '100%',
        metadata: { recordingKey: key },
        visible: true,
      })
      edges.push({ id: `${nodeId}_${videoNodeId}`, source: nodeId, target: videoNodeId, label: 'recording' })
    }
    nodes.push(transcriptNode)

    const res = await env.KG_WORKER.fetch('https://knowledge-graph-worker/saveGraphWithHistory', {
      method: 'POST',
      headers: kgHeaders,
      body: JSON.stringify({
        id: targetGraphId,
        override: false,
        ...(storedWorld ? { world: storedWorld } : {}),
        graphData: {
          metadata: {
            title,
            description: `Transkripsjon av Realtime-opptaket «${subject}», ${dateLabel} kl. ${timeLabel}.`,
            metaArea: '#TRANSKRIPSJON #REALTIME',
            category: '#Transcription #Video',
            createdBy: email || '',
            version: 0,
          },
          nodes,
          edges,
        },
      }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw Object.assign(new Error(`Transcribed, but saving the graph failed (${res.status}): ${data.error || ''}`), { status: 502 })
    }
    targetGraphId = data.id || targetGraphId
    if (data.world) storedWorld = data.world
  }

  const viewerUrl = storedWorld
    ? `https://editor.${storedWorld}/view?graphId=${targetGraphId}`
    : `https://editor.vegvisr.org/view?graphId=${targetGraphId}`
  return { graphId: targetGraphId, nodeId, world: storedWorld, viewerUrl }
}

/**
 * Transcribe one of the caller's own Vegvisr Realtime recordings on the server.
 * Ownership is verified through realtime-worker using caller.token.
 */
export async function transcribeRealtimeRecording(env, caller, input, deps = {}) {
  const fetchFn = deps.fetch || fetch
  const token = String(caller?.token || '').trim()
  const userId = caller?.userId || null
  const email = caller?.email || null
  if (!token) throw Object.assign(new Error('Unauthorized — caller token is required.'), { status: 401 })

  const key = String(input?.key || '').trim()
  if (!key) throw Object.assign(new Error('key is required — call realtime_list_recordings to get it.'), { status: 400 })
  if (key.endsWith(TRANSCRIPT_SUFFIX)) {
    throw Object.assign(new Error('key must be the recording itself, not its transcript sidecar.'), { status: 400 })
  }

  // 1. Verify the recording belongs to this caller via realtime-worker.
  const listRes = await callRealtime(env, token, '/realtime/recordings')
  if (!listRes.ok) {
    throw Object.assign(new Error(listRes.data?.error || `Could not list Realtime recordings (HTTP ${listRes.status}).`), { status: listRes.status })
  }
  const rawList = Array.isArray(listRes.data?.recordings) ? listRes.data.recordings : []
  const rec = rawList.find((x) => String(x?.key || '') === key)
  if (!rec) {
    throw Object.assign(new Error(`No recording with key ${key} among your Realtime recordings. Call realtime_list_recordings.`), { status: 404 })
  }
  const stored = rec.source !== 'realtimekit'
  if (!stored) {
    throw Object.assign(
      new Error('This recording is still in RealtimeKit cloud and has not been synced to storage yet. Sync it in the Realtime app (Recordings → Sync) first.'),
      { status: 400 },
    )
  }

  const name = String(rec.name || key.split('/').pop() || 'recording.mp4')
  const titleText = rec.title ? String(rec.title).trim() : null
  const subject = titleText || (rec.meetingTitle ? String(rec.meetingTitle).trim() : null) || name.replace(/\.[a-z0-9]{2,5}$/i, '') || 'Realtime recording'
  const stamp = rec.uploaded || rec.recordedAt || rec.createdAt || null
  const when = stamp ? new Date(stamp) : new Date()
  const dateLabel = when.toLocaleDateString('nb-NO', { timeZone: 'Europe/Oslo', day: 'numeric', month: 'long', year: 'numeric' })
  const timeLabel = when.toLocaleTimeString('nb-NO', { timeZone: 'Europe/Oslo', hour: '2-digit', minute: '2-digit' })
  const graphTitle = `Transkripsjon – ${subject} – ${dateLabel}`

  // Resolve a playback / download URL (permanent when available, otherwise presigned for 60 min).
  let downloadUrl = rec.playUrlPermanent && rec.playUrl ? String(rec.playUrl) : null
  const permanentPlayUrl = downloadUrl
  if (!downloadUrl) {
    if (key.startsWith('recordings/')) {
      const linkRes = await callRealtime(env, token, `/realtime/recordings/play-url?key=${encodeURIComponent(key)}&expires=3600`)
      if (!linkRes.ok || !linkRes.data?.url) {
        throw Object.assign(new Error(linkRes.data?.error || 'Could not obtain a download URL for this recording.'), { status: linkRes.status || 502 })
      }
      downloadUrl = String(linkRes.data.url)
    } else if (rec.playUrl) {
      downloadUrl = String(rec.playUrl)
    } else {
      throw Object.assign(new Error('This recording has no playback URL.'), { status: 502 })
    }
  }

  const force = input?.force === true
  const rawEngine = input?.engine === 'azure-realtime' ? 'azure-eu-transcribe' : input?.engine
  const engine = isEngine(rawEngine) ? rawEngine : 'gpt-transcribe'
  const language = typeof input?.language === 'string' && input.language.trim() ? input.language.trim() : 'no'
  const wantGraph = Boolean((typeof input?.graphId === 'string' && input.graphId.trim()) || input?.saveToGraph === true)

  // 2. Check for an already-saved sidecar transcript unless force=true.
  let tx = null
  let reused = false
  let sidecarSaved = false
  if (!force) {
    const existing = await callRealtime(env, token, `/realtime/recordings/transcript?key=${encodeURIComponent(key)}`)
    if (existing.ok && existing.data?.found === true && typeof existing.data.text === 'string' && existing.data.text.trim()) {
      reused = true
      sidecarSaved = true
      tx = {
        text: existing.data.text,
        chunks: 0,
        failed: 0,
        engine,
        model: String(existing.data.model || 'saved'),
        ms: 0,
        audioSeconds: 0,
      }
    }
  }

  // 3. Transcribe directly on the server when not reused.
  if (!tx) {
    const { totalBytes, contentType } = await probeMedia(fetchFn, downloadUrl, rec.size)
    if (!totalBytes) {
      throw Object.assign(new Error('Could not determine the recording size.'), { status: 502 })
    }
    const mb = (totalBytes / 1048576).toFixed(1)
    if (isMp4Like(name, contentType)) {
      if (totalBytes > REALTIME_TRANSCRIBE_MAX_BYTES) {
        throw Object.assign(
          new Error(`The recording is ${mb} MB; server transcription of Realtime MP4 recordings takes at most ${REALTIME_TRANSCRIBE_MAX_BYTES / 1048576} MB.`),
          { status: 400 },
        )
      }
      try {
        tx = await transcribeMp4FromUrl(env, downloadUrl, totalBytes, {
          language,
          fetchFn,
          userId,
          requireUserKey: input?.requireUserKey === true,
          engine,
        })
      } catch (e) {
        // Fragmented MP4 or non-Range server under 80 MB: fall back to buffered split/transcribe.
        const fallbackable = /fragmented MP4|did not answer a Range request/i.test(String(e?.message || ''))
        if (fallbackable && totalBytes <= REALTIME_DIRECT_MAX_BYTES) {
          const res = await fetchFn(downloadUrl)
          if (!res.ok) throw Object.assign(new Error(`Could not download the recording (${res.status})`), { status: 502 })
          const buf = new Uint8Array(await res.arrayBuffer())
          tx = await transcribeAudioBytes(env, buf, {
            fileName: name,
            contentType: contentType || 'video/mp4',
            language,
            userId,
            requireUserKey: input?.requireUserKey === true,
            engine,
          })
        } else {
          throw e
        }
      }
    } else {
      if (totalBytes > REALTIME_DIRECT_MAX_BYTES) {
        throw Object.assign(
          new Error(`The recording is ${mb} MB and not MP4/M4A; server transcription of non-MP4 recordings takes at most ${REALTIME_DIRECT_MAX_BYTES / 1048576} MB.`),
          { status: 400 },
        )
      }
      const res = await fetchFn(downloadUrl)
      if (!res.ok) throw Object.assign(new Error(`Could not download the recording (${res.status})`), { status: 502 })
      const buf = new Uint8Array(await res.arrayBuffer())
      tx = await transcribeAudioBytes(env, buf, {
        fileName: name,
        contentType: contentType || 'audio/webm',
        language,
        userId,
        requireUserKey: input?.requireUserKey === true,
        engine,
      })
    }

    if (!tx.text) throw Object.assign(new Error('Transcription returned no text for this recording.'), { status: 502 })

    // 4. Save sidecar transcript beside the recording in Realtime so future reads are instant.
    const saveSidecar = await callRealtime(env, token, '/realtime/recordings/transcript', {
      method: 'POST',
      body: JSON.stringify({ key, text: tx.text, model: tx.model, source: 'mcp-server' }),
    })
    sidecarSaved = saveSidecar.ok && saveSidecar.data?.success !== false
  }

  // 5. Optionally save into a graph (existing graphId or new private graph when saveToGraph=true).
  let graphResult = null
  if (wantGraph) {
    const took = reused ? `saved (${tx.model})` : `${tx.model} · ${Math.round((tx.ms || 0) / 1000)} s`
    graphResult = await saveTranscriptToGraph(env, {
      email,
      graphId: input?.graphId,
      world: input?.world,
      title: graphTitle,
      subject,
      dateLabel,
      timeLabel,
      took,
      chunks: tx.chunks,
      playUrl: permanentPlayUrl || downloadUrl,
      key,
      text: tx.text,
    })
  }

  const seconds = Math.round((tx.ms || 0) / 1000)
  const partsNote = reused
    ? `Loaded the existing saved transcript for "${subject}" (${tx.text.length} characters, model ${tx.model}; pass force=true to re-transcribe).`
    : `Transcribed Realtime recording "${subject}" (${key}): ${tx.chunks} part(s), ${tx.text.length} characters${tx.failed ? `, ${tx.failed} part(s) FAILED` : ''}, with ${tx.model} in ${seconds} s${tx.audioSeconds ? ` (${Math.round(tx.audioSeconds / 60)} min of audio)` : ''}. ` +
      (sidecarSaved ? 'Saved beside the recording in Realtime.' : 'Transcript ready (sidecar save requires Admin/Superadmin role in Realtime).')
  const graphNote = graphResult ? ` Saved as node ${graphResult.nodeId} in graph ${graphResult.graphId} (${graphResult.viewerUrl}).` : ''

  return {
    success: true,
    key,
    name,
    title: titleText,
    playUrl: permanentPlayUrl || null,
    reused,
    sidecarSaved,
    engine: tx.engine,
    model: tx.model,
    seconds,
    audioSeconds: tx.audioSeconds || 0,
    chunks: tx.chunks || 0,
    failedChunks: tx.failed || 0,
    chars: tx.text.length,
    graphId: graphResult?.graphId || null,
    nodeId: graphResult?.nodeId || null,
    world: graphResult?.world || null,
    viewerUrl: graphResult?.viewerUrl || null,
    transcript: tx.text,
    message: `${partsNote}${graphNote}`,
  }
}
