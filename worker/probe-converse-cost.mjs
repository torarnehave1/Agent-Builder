// Live probe of /converse cost control (2026-12-05). Not part of `npm test`: it calls the deployed
// agent-worker and the real model, and costs about a cent.
//
//   VEGR_TOKEN=<emailVerificationToken> node probe-converse-cost.mjs
//
// One conversation on 'auto': a first message long enough to pass the compaction trigger (it holds a
// code word), then two short ones, the second with a tool call. It checks that 'auto' ran on Haiku,
// that the API summarised the conversation ('compacted'), that the code word survived the summary,
// that later rounds read a small prompt, and it prints what each message cost.
const URL = process.env.CONVERSE_URL || 'https://agent.vegvisr.org/converse'
const token = process.env.VEGR_TOKEN
if (!token) { console.error('Set VEGR_TOKEN to your emailVerificationToken.'); process.exit(2) }
const sessionId = `probe-cost-${Date.now()}`
const WORD = `BLAAHVAL-${Math.floor(1000 + Math.random() * 9000)}`

async function say(message, model) {
  const r = await fetch(URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, authToken: token, message, seeded: false, ...(model ? { model } : {}) }) })
  if (!r.ok || !r.body) return { error: `HTTP ${r.status}: ${(await r.text()).slice(0, 300)}` }
  const out = { answer: '', tools: [], compacted: false, usage: null, model: null, error: '' }
  for (const block of (await r.text()).split('\n\n')) {
    let name = 'message', data = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) name = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    let d = {}
    try { d = data ? JSON.parse(data) : {} } catch { continue }
    if (name === 'delta') out.answer += d.text || ''
    else if (name === 'tool_call') out.tools.push(d.tool)
    else if (name === 'compacted') out.compacted = true
    else if (name === 'usage') out.usage = d
    else if (name === 'model_choice') out.model = d.model
    else if (name === 'error') out.error = d.error
  }
  return out
}

const filler = Array.from({ length: 5200 }, (_, i) => `Linje ${i + 1}: møtenotat uten betydning, deltaker ${(i * 7) % 13} sa noe om sak ${(i * 31) % 97}.`).join('\n')
const steps = [
  ['long', `Dette er et langt notat. Kodeordet er ${WORD}. Husk det. Svar bare «mottatt».\n\n${filler}`],
  ['recall', 'Hva var kodeordet? Svar med bare kodeordet.'],
  ['tool', 'Bruk graph_index med limit 1 og si tittelen på grafen. Si også kodeordet en gang til.'],
]
let failed = 0
let total = 0
const seen = []
for (const [name, message] of steps) {
  const r = await say(message)
  seen.push(r)
  const u = r.usage || {}
  total += u.costUsd || 0
  console.log(`${name.padEnd(7)} model=${r.model} compacted=${r.compacted} tools=[${r.tools.join(', ')}] in=${u.input} out=${u.output} cacheRead=${u.cacheRead} cacheWrite=${u.cacheWrite} cost=$${u.costUsd == null ? '?' : u.costUsd.toFixed(4)}${r.error ? `\n        error: ${r.error}` : ''}\n        answer: ${(r.answer || '-').slice(0, 140).replace(/\s+/g, ' ')}`)
}
const check = (ok, what) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`) }
check(seen.every((r) => /haiku-5-5/.test(r.model || '')), "'auto' ran on Haiku 5.5")
check(seen.some((r) => r.compacted), 'the long conversation was summarised (compacted)')
check(seen[1].answer.includes(WORD) && seen[2].answer.includes(WORD), 'the code word survived the summary')
check(seen[2].tools.some((t) => /graph_index/.test(t)), 'a tool call still works after the summary')
const last = seen[2].usage || {}
check((last.cacheRead || 0) + (last.cacheWrite || 0) + (last.input || 0) < 150_000, 'the last message read a small prompt (under 150 000 tokens over all its rounds)')
check(seen.every((r) => r.usage && typeof r.usage.costUsd === 'number'), 'every message has a cost')
console.log(`\ntotal for the three messages: $${total.toFixed(4)} · session ${sessionId}`)
process.exit(failed ? 1 : 0)
