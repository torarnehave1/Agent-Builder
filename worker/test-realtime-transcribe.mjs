// Server-side transcription of Vegvisr Realtime recordings (realtime-transcribe.js).
// Run: node test-realtime-transcribe.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { transcribeRealtimeRecording } from './realtime-transcribe.js'

const CALLER = { token: 'tok-tor', userId: 'u-tor', email: 'tor@example.com' }

function makeRealtimeEnv({ recordings, existingTranscript = { found: false }, saveStatus = 200, whisperText = 'Hello from Realtime' } = {}) {
  const rtCalls = []
  const kgCalls = []
  const whisperCalls = []
  const env = {
    REALTIME_WORKER: {
      async fetch(url, init = {}) {
        const u = new URL(url)
        const method = (init.method || 'GET').toUpperCase()
        const body = init.body ? JSON.parse(init.body) : null
        rtCalls.push({ method, path: u.pathname, query: Object.fromEntries(u.searchParams), token: init.headers?.['X-API-Token'], body })
        if (u.pathname === '/realtime/recordings') {
          return new Response(JSON.stringify({ success: true, recordings }), { status: 200 })
        }
        if (u.pathname === '/realtime/recordings/transcript' && method === 'GET') {
          return new Response(JSON.stringify({ success: true, ...existingTranscript }), { status: 200 })
        }
        if (u.pathname === '/realtime/recordings/transcript' && method === 'POST') {
          if (saveStatus !== 200) return new Response(JSON.stringify({ error: 'Admin or Superadmin access required' }), { status: saveStatus })
          return new Response(JSON.stringify({ success: true, key: body.key, chars: body.text.length }), { status: 200 })
        }
        if (u.pathname === '/realtime/recordings/play-url') {
          return new Response(JSON.stringify({ success: true, url: 'https://presigned.example/rec.mp4' }), { status: 200 })
        }
        return new Response(JSON.stringify({ error: 'unexpected path' }), { status: 404 })
      },
    },
    OPENAI_WORKER: {
      async fetch(_url, init) {
        const file = init.body.get('file')
        whisperCalls.push({ name: file.name, type: file.type, size: file.size, model: init.body.get('model'), language: init.body.get('language'), userId: init.body.get('userId'), requireUserKey: init.headers?.['X-Require-User-Key'] })
        return new Response(JSON.stringify({ text: whisperText }), { status: 200 })
      },
    },
    KG_WORKER: {
      async fetch(url, init = {}) {
        const u = new URL(url)
        const body = init.body ? JSON.parse(init.body) : null
        kgCalls.push({ path: u.pathname, acting: init.headers?.['x-acting-user-email'], body })
        if (u.pathname === '/addNode') return new Response(JSON.stringify({ success: true }), { status: 200 })
        if (u.pathname === '/saveGraphWithHistory') return new Response(JSON.stringify({ success: true, id: body.id, world: body.world || null }), { status: 200 })
        return new Response('not found', { status: 404 })
      },
    },
  }
  return { env, rtCalls, kgCalls, whisperCalls }
}

const REC_STORED = {
  key: 'recordings/video1270455075.mp4',
  name: 'video1270455075.mp4',
  title: 'IIBA Meeting',
  size: 290_000_000,
  uploaded: '2026-12-21T19:42:31.805Z',
  source: 'r2',
  playUrl: 'https://realtimevideos.vegvisr.org/recordings/video1270455075.mp4',
  playUrlPermanent: true,
}

const REC_CLOUD = {
  key: 'rtk-123',
  name: 'cloud.mp4',
  size: 1000,
  uploaded: '2026-12-21T19:00:00.000Z',
  source: 'realtimekit',
}

// 1. Ownership & validation checks
{
  const { env } = makeRealtimeEnv({ recordings: [REC_STORED, REC_CLOUD] })
  await assert.rejects(() => transcribeRealtimeRecording(env, CALLER, { key: '' }), /key is required/)
  await assert.rejects(() => transcribeRealtimeRecording(env, CALLER, { key: 'recordings/a.mp4.transcript.json' }), /not its transcript sidecar/)
  await assert.rejects(() => transcribeRealtimeRecording(env, CALLER, { key: 'recordings/someone-else.mp4' }), /No recording with key/)
  await assert.rejects(() => transcribeRealtimeRecording(env, CALLER, { key: 'rtk-123' }), /not been synced to storage/)
}

// 2. Reuses existing sidecar transcript without re-transcribing, and can still append to a graph
{
  const { env, rtCalls, kgCalls, whisperCalls } = makeRealtimeEnv({
    recordings: [REC_STORED],
    existingTranscript: { found: true, text: '[00:00] Existing saved transcript', model: 'azure-eu-transcribe' },
  })
  const r = await transcribeRealtimeRecording(env, CALLER, { key: REC_STORED.key, graphId: 'g-123' })
  assert.equal(r.reused, true)
  assert.equal(r.sidecarSaved, true)
  assert.equal(r.transcript, '[00:00] Existing saved transcript')
  assert.equal(whisperCalls.length, 0, 'Whisper is not called when reusing saved transcript')
  assert.equal(kgCalls.length, 1)
  assert.equal(kgCalls[0].path, '/addNode')
  assert.equal(kgCalls[0].acting, 'tor@example.com')
  assert.equal(r.graphId, 'g-123')
  assert.equal(rtCalls.some((c) => c.method === 'POST' && c.path === '/realtime/recordings/transcript'), false)
}

// 3. Full server transcription of a real interleaved video+audio MP4 via streaming HTTP Range
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0
if (hasFfmpeg) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-transcribe-'))
  const mp4Path = path.join(tmp, 'meeting.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=20',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=20:sample_rate=44100',
    '-c:v', 'mpeg4', '-b:v', '300k',
    '-c:a', 'aac', '-b:a', '64k',
    '-movflags', '+faststart',
    '-shortest',
    mp4Path,
  ])
  const bytes = new Uint8Array(fs.readFileSync(mp4Path))
  const makeRangeFetch = () => {
    let rangeReqs = 0
    const fetchFn = async (_url, init = {}) => {
      if (init.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'Content-Length': String(bytes.length), 'Content-Type': 'video/mp4' } })
      }
      const m = /^bytes=(\d+)-(\d+)$/.exec(init?.headers?.Range || '')
      assert.ok(m, 'must use Range requests for MP4')
      rangeReqs++
      const a = Number(m[1]); const b = Math.min(Number(m[2]), bytes.length - 1)
      const slice = bytes.slice(a, b + 1)
      const body = new ReadableStream({
        start(c) {
          for (let i = 0; i < slice.length; i += 8192) c.enqueue(slice.subarray(i, Math.min(i + 8192, slice.length)))
          c.close()
        },
      })
      return new Response(body, { status: 206, headers: { 'Content-Range': `bytes ${a}-${b}/${bytes.length}` } })
    }
    return { fetchFn, count: () => rangeReqs }
  }

  // 3a. Transcribe, save sidecar, create a new graph with video + transcript nodes
  {
    const { env, rtCalls, kgCalls, whisperCalls } = makeRealtimeEnv({ recordings: [{ ...REC_STORED, size: bytes.length }] })
    const rf = makeRangeFetch()
    const r = await transcribeRealtimeRecording(
      env, CALLER,
      { key: REC_STORED.key, language: 'en', engine: 'azure-realtime', requireUserKey: true, saveToGraph: true },
      { fetch: rf.fetchFn },
    )
    assert.equal(r.success, true)
    assert.equal(r.reused, false)
    assert.equal(r.sidecarSaved, true)
    assert.equal(r.engine, 'azure-eu-transcribe', 'azure-realtime maps to azure-eu-transcribe')
    assert.equal(r.model, 'azure-eu-transcribe')
    assert.equal(r.transcript, '[00:00] Hello from Realtime')
    assert.equal(whisperCalls.length, 1)
    assert.equal(whisperCalls[0].language, 'en')
    assert.equal(whisperCalls[0].model, 'azure-eu-transcribe')
    assert.equal(whisperCalls[0].requireUserKey, '1')
    assert.ok(whisperCalls[0].size < bytes.length * 0.5, 'only audio track was sent, not video')
    assert.ok(rf.count() <= 8, `expected <= 8 range requests, got ${rf.count()}`)

    const saveCall = rtCalls.find((c) => c.method === 'POST' && c.path === '/realtime/recordings/transcript')
    assert.ok(saveCall, 'sidecar saved to realtime-worker')
    assert.equal(saveCall.body.key, REC_STORED.key)
    assert.equal(saveCall.body.text, '[00:00] Hello from Realtime')

    assert.equal(kgCalls.length, 1)
    assert.equal(kgCalls[0].path, '/saveGraphWithHistory')
    assert.equal(kgCalls[0].body.graphData.nodes.length, 2, 'video node + transcript node')
    assert.equal(kgCalls[0].body.graphData.nodes[0].type, 'video')
    assert.equal(kgCalls[0].body.graphData.nodes[0].path, REC_STORED.playUrl)
    assert.ok(r.graphId && r.nodeId && r.viewerUrl)
  }

  // 3b. Non-admin 403 on sidecar save does NOT discard the transcript; force=true bypasses cache
  {
    const { env, whisperCalls } = makeRealtimeEnv({
      recordings: [{ ...REC_STORED, size: bytes.length }],
      existingTranscript: { found: true, text: 'old text', model: 'whisper' },
      saveStatus: 403,
    })
    const rf = makeRangeFetch()
    const r = await transcribeRealtimeRecording(env, CALLER, { key: REC_STORED.key, force: true, language: 'en' }, { fetch: rf.fetchFn })
    assert.equal(r.reused, false)
    assert.equal(r.sidecarSaved, false)
    assert.equal(r.graphId, null)
    assert.equal(r.transcript, '[00:00] Hello from Realtime')
    assert.equal(whisperCalls.length, 1)
  }

  fs.rmSync(tmp, { recursive: true, force: true })
} else {
  console.log('SKIP ffmpeg not found — skipped real MP4 range transcription test')
}

console.log('test-realtime-transcribe: all assertions passed')
