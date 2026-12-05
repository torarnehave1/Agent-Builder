// What a /converse request costs, and the settings that keep a day's chat under the daily limit
// (architect 2026-12-05: a customer cannot pay $20 a day for routine work — the target is under $1).
// Kept apart from converse.js so it can be tested in Node (converse.js imports cloudflare: modules).
//
// What 2026-12-05 showed (one user, 45 messages, $20.12): every message ran on Opus because the
// picker held it, the conversations had grown to 300–400 000 tokens because nothing was ever
// summarised, and each tool round read all of it again. Three settings answer that:
//   model     'auto' is Haiku 5.5, always. Sonnet and Opus run only when the person picks them.
//   history   the API summarises the conversation when it passes COMPACT_TRIGGER_TOKENS, so a
//             round stays in Haiku's low price tier (prompts up to 100 000 tokens).
//   price     counted per request, with Haiku's two price tiers, compaction included.

export const CONVERSE_AUTO_MODEL = 'claude-haiku-5-5'

// Daily spend limits in USD, per user, summed over the UTC day. A grant's own limit (Access panel)
// takes precedence over these.
export const DAILY_LIMIT_USD = 1
export const DAILY_LIMIT_SUPERADMIN_USD = 20

// Server-side compaction (beta compact-2026-01-12): 50 000 input tokens is the lowest trigger the
// API accepts. The summary replaces everything before it; the stored turns are not changed.
export const COMPACT_BETA = 'compact-2026-01-12'
export const COMPACT_TRIGGER_TOKENS = 50_000

// USD per million tokens: input, output, cache read, 5-minute cache write. Source: Anthropic's
// pricing page, read 2026-12-05. Haiku 5.5 has two price cards, chosen per request by prompt
// length ("all of its input tokens, including cache reads and cache writes").
const HAIKU_TIER_TOKENS = 100_000
export const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
}
const HAIKU_LONG = { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }

const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0)

/** The price card one request pays: Haiku's higher card when its prompt is over 100 000 tokens. */
export function priceFor(model, u) {
  const p = PRICES[model]
  if (!p) return null
  if (model === 'claude-haiku-5-5' && n(u.input) + n(u.cacheRead) + n(u.cacheWrite) > HAIKU_TIER_TOKENS) return HAIKU_LONG
  return p
}

/** Cost of ONE request ({ input, output, cacheRead, cacheWrite } in tokens); null when the model has no price here. */
export function estimateCostUsd(model, u) {
  const p = priceFor(model, u)
  if (!p) return null
  return (n(u.input) * p.input + n(u.output) * p.output + n(u.cacheRead) * p.cacheRead + n(u.cacheWrite) * p.cacheWrite) / 1e6
}

const part = (x) => ({
  input: n(x?.input_tokens), output: n(x?.output_tokens),
  cacheRead: n(x?.cache_read_input_tokens), cacheWrite: n(x?.cache_creation_input_tokens),
})

/**
 * The requests one API response was billed for, from its `usage`. A compaction is a request of its
 * own: the top-level numbers leave it out and it is listed in usage.iterations (type "compaction").
 */
export function requestsOf(apiUsage) {
  const out = [part(apiUsage)]
  for (const it of Array.isArray(apiUsage?.iterations) ? apiUsage.iterations : []) if (it?.type === 'compaction') out.push(part(it))
  return out
}

/** Add one API response to a running total: tokens summed, cost priced request by request. */
export function addResponseUsage(total, model, apiUsage) {
  for (const r of requestsOf(apiUsage)) {
    total.input += r.input
    total.output += r.output
    total.cacheRead += r.cacheRead
    total.cacheWrite += r.cacheWrite
    const c = estimateCostUsd(model, r)
    if (c == null) total.unpriced = true
    else total.costUsd += c
  }
  return total
}
export const newUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, unpriced: false })

/** The model a /converse request runs on: the person's pick when it is one of ours, else Haiku. */
export function pickConverseModel(asked, known) {
  return asked && asked !== 'auto' && known.has(asked) ? asked : CONVERSE_AUTO_MODEL
}
