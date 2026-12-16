// /converse cost control (2026-12-05): 'auto' is Haiku, Haiku is priced with its two tiers per
// request, and a compaction (a request of its own, in usage.iterations) is counted.
import assert from 'node:assert/strict'
import { CONVERSE_AUTO_MODEL, COMPACT_TRIGGER_TOKENS, DAILY_LIMIT_USD, addResponseUsage, estimateCostUsd, newUsage, pickConverseModel, requestsOf } from './converse-cost.js'

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`)
const KNOWN = new Set(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'])

// The model: nothing, 'auto' or an unknown name is Haiku; a pick of ours is kept.
assert.equal(CONVERSE_AUTO_MODEL, 'claude-haiku-5-5')
assert.equal(pickConverseModel(undefined, KNOWN), 'claude-haiku-5-5')
assert.equal(pickConverseModel('auto', KNOWN), 'claude-haiku-5-5')
assert.equal(pickConverseModel('claude-opus-4-1', KNOWN), 'claude-haiku-5-5')
assert.equal(pickConverseModel('claude-opus-5-5', KNOWN), 'claude-opus-5-5')
assert.equal(pickConverseModel('claude-sonnet-5-5', KNOWN), 'claude-sonnet-5-5')

// Haiku, a prompt of 60 000 tokens (low tier): read $0.01, write $0.125, input $0.10, output $0.50 per million.
near(estimateCostUsd('claude-haiku-5-5', { input: 1000, output: 2000, cacheRead: 50_000, cacheWrite: 9000 }),
  (1000 * 0.1 + 2000 * 0.5 + 50_000 * 0.01 + 9000 * 0.125) / 1e6)
// Exactly 100 000 is still the low tier; one token more pays the high card for the whole request.
near(estimateCostUsd('claude-haiku-5-5', { input: 0, output: 0, cacheRead: 100_000, cacheWrite: 0 }), 100_000 * 0.01 / 1e6)
near(estimateCostUsd('claude-haiku-5-5', { input: 1, output: 1000, cacheRead: 100_000, cacheWrite: 0 }),
  (1 * 0.5 + 1000 * 2.5 + 100_000 * 0.05) / 1e6)
// Opus and Sonnet have one card.
near(estimateCostUsd('claude-opus-5-5', { input: 10, output: 1000, cacheRead: 400_000, cacheWrite: 400_000 }),
  (10 * 4 + 1000 * 20 + 400_000 * 0.2 + 400_000 * 5) / 1e6)
assert.ok(estimateCostUsd('openai/gpt-5.6-sol', { input: 1_000_000, output: 0 }) > 0, 'OpenAI GPT-5.6 Sol is priced')
assert.ok(estimateCostUsd('grok/grok-4.5', { input: 1_000_000, output: 0 }) > 0, 'Grok 4.5 is priced')
assert.ok(estimateCostUsd('gemini/gemini-2.5-pro', { input: 1_000_000, output: 0 }) > 0, 'Gemini 2.5 Pro is priced')
assert.ok(estimateCostUsd('azure/claude-opus-5-5-fast', { input: 1_000_000, output: 0 }) > 0, 'Azure Opus is priced')
assert.equal(estimateCostUsd('unknown-provider/model', { input: 10, output: 10 }), null)

// One API response without compaction is one request.
const plain = { input_tokens: 4, output_tokens: 300, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 2000 }
assert.deepEqual(requestsOf(plain), [{ input: 4, output: 300, cacheRead: 40_000, cacheWrite: 2000 }])
// With a compaction: the top-level numbers leave it out, so it is added from usage.iterations.
const compacted = { ...plain, iterations: [{ type: 'compaction', input_tokens: 52_000, output_tokens: 1500 }, { type: 'message', input_tokens: 4, output_tokens: 300 }] }
assert.deepEqual(requestsOf(compacted), [
  { input: 4, output: 300, cacheRead: 40_000, cacheWrite: 2000 },
  { input: 52_000, output: 1500, cacheRead: 0, cacheWrite: 0 },
])

// A turn's total: tokens summed, each request priced on its own tier.
const u = newUsage()
addResponseUsage(u, 'claude-haiku-5-5', plain)
addResponseUsage(u, 'claude-haiku-5-5', { input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 150_000, cache_creation_input_tokens: 0 })
assert.equal(u.cacheRead, 190_000)
near(u.costUsd, (4 * 0.1 + 300 * 0.5 + 40_000 * 0.01 + 2000 * 0.125) / 1e6 + (2 * 0.5 + 100 * 2.5 + 150_000 * 0.05) / 1e6)
assert.equal(u.unpriced, false)
const g = addResponseUsage(newUsage(), 'grok/grok-4.5', plain)
assert.equal(g.unpriced, false)
assert.ok(g.costUsd > 0)
const unk = addResponseUsage(newUsage(), 'unknown/model', plain)
assert.equal(unk.unpriced, true)

// The day the limit is for (2026-12-05: 45 messages, about four tool rounds each), on these settings:
// each round reads the conversation up to the compaction trigger and writes a little new; five pauses
// rewrite the whole of it. It has to stay well under the daily limit.
let day = 0
for (let m = 0; m < 45; m++) for (let r = 0; r < 4; r++)
  day += estimateCostUsd('claude-haiku-5-5', { input: 10, output: 450, cacheRead: COMPACT_TRIGGER_TOKENS, cacheWrite: 3000 })
for (let p = 0; p < 5; p++) day += estimateCostUsd('claude-haiku-5-5', { input: 10, output: 0, cacheRead: 0, cacheWrite: COMPACT_TRIGGER_TOKENS })
for (let c = 0; c < 15; c++) day += estimateCostUsd('claude-haiku-5-5', { input: COMPACT_TRIGGER_TOKENS, output: 2000, cacheRead: 0, cacheWrite: 0 })
assert.ok(day < DAILY_LIMIT_USD / 2, `a day like 2026-12-05 would cost $${day.toFixed(2)}`)

console.log(`test-converse-cost: ok (a day like 2026-12-05 ≈ $${day.toFixed(2)} on Haiku)`)
