/**
 * Image-generation models — the one place that says what each model actually takes.
 *
 * The three models do NOT share a parameter set, and the differences are not cosmetic.
 * Transcribed from the Cloudflare model pages and then CHECKED against the live API on
 * 2026-09-30 (one real generation per model):
 *
 *   @cf/bytedance/stable-diffusion-xl-lightning
 *       negative_prompt yes · guidance default 7.5, no documented range · num_steps 1-20
 *       · width/height 256-2048 · returns a ReadableStream of raw JPEG bytes
 *   @cf/leonardo/lucid-origin
 *       negative_prompt NO · guidance 0-10 (default 4.5) · num_steps 1-40
 *       · width/height up to 2500 (default 1120) · returns { image: '<base64 JPEG>' }
 *   @cf/leonardo/phoenix-1.0
 *       negative_prompt yes · guidance 2-10 (default 2) · num_steps 1-50 (default 25)
 *       · width/height up to 2048 (default 1024) · returns raw JPEG bytes, like SDXL
 *
 * Why the gate matters, measured rather than assumed: Lucid Origin does not REJECT a
 * negative_prompt it has no field for — it answers 200 and silently ignores it. A control that
 * looks like it works and does nothing is the exact failure this file exists to prevent, the
 * same class as the width/height that were advertised in a tool schema and then dropped by the
 * executor (see the comment on executeGenerateImage in tool-executors.js).
 *
 * This module is pure so a test can assert the gating without a Workers runtime. The chat UI
 * (src/components/VegvisrAgentChat.tsx) mirrors this table to decide which controls to show;
 * THIS file is the authority, so a stale frontend cannot smuggle an unsupported field through.
 *
 * guidance: null means the model documents a default but no range, so a value is passed through
 * untouched rather than clamped against a range invented here.
 * minSide is 256 for all three: the Leonardo pages state 0 as the schema minimum, but a
 * zero-pixel side is not a real request, so SDXL's documented floor is applied across the board.
 */

export const IMAGE_MODEL_LIMITS = {
  '@cf/bytedance/stable-diffusion-xl-lightning': {
    label: 'SDXL Lightning',
    negativePrompt: true,
    baseSize: 1024,
    minSide: 256,
    maxSide: 2048,
    guidance: null,
    steps: { min: 1, max: 20 },
    qualitySteps: { draft: 4, high: 12, max: 20 },
  },
  '@cf/leonardo/lucid-origin': {
    label: 'Lucid Origin',
    negativePrompt: false,
    baseSize: 1120,
    minSide: 256,
    // The schema says 2500. Ours is 2496 — the largest multiple of 8 below it — because every
    // side sent to a model must be divisible by 8, and a bound that is not one would reintroduce
    // an invalid number at exactly the moment a value gets clamped to it. Both bounds being
    // multiples of 8 is what makes "round to 8, then clamp" safe in either order.
    maxSide: 2496,
    guidance: { min: 0, max: 10 },
    steps: { min: 1, max: 40 },
    qualitySteps: { draft: 10, high: 30, max: 40 },
  },
  '@cf/leonardo/phoenix-1.0': {
    label: 'Phoenix 1.0',
    negativePrompt: true,
    baseSize: 1024,
    minSide: 256,
    maxSide: 2048,
    guidance: { min: 2, max: 10 },
    steps: { min: 1, max: 50 },
    qualitySteps: { draft: 10, high: 35, max: 50 },
  },
}

// Lucid Origin since 2026-12-05. SDXL Lightning was the default until Cloudflare deprecated it on
// 2026-11-20 (error 5028), which broke every generate_image call that named no model. The MCP
// server's generate_node_image (dev-worker/images-service.js) already defaulted to Lucid Origin,
// so both surfaces now make the same picture from the same prompt.
export const DEFAULT_IMAGE_MODEL = '@cf/leonardo/lucid-origin'

/**
 * Quality as a NAMED level, because the step ceiling is different for every model — 20 for SDXL
 * Lightning, 40 for Lucid Origin, 50 for Phoenix — so a single number cannot mean the same thing
 * across them. `standard` deliberately sends no step count at all, leaving Cloudflare's own
 * default in place: "standard" has to mean exactly what a caller got before this existed.
 *
 * The qualitySteps figures above are chosen points inside each model's documented range, not a
 * formula over it, so they can be read and argued with. They are the same numbers the MCP server
 * uses (dev-worker/images-service.js) — a user asking for "high quality" through either surface
 * should get the same request.
 */
export const IMAGE_QUALITY_LEVELS = ['draft', 'standard', 'high', 'max']

/**
 * Pull `--ar W:H` out of the prompt and turn it into dimensions at the same pixel area as the
 * model's own default square, rounded to a multiple of 8 (diffusion latents are 1/8 scale).
 * baseSize is per-model — it used to be a shared 1120, which is Lucid Origin's default and
 * nobody else's.
 */
export function parseAspectRatio(rawPrompt, baseSize) {
  const match = String(rawPrompt).match(/--ar\s+(\d+)\s*:\s*(\d+)/i)
  if (!match) return { cleanPrompt: rawPrompt, width: baseSize, height: baseSize }
  const ratioW = parseInt(match[1], 10)
  const ratioH = parseInt(match[2], 10)
  if (!ratioW || !ratioH) return { cleanPrompt: rawPrompt, width: baseSize, height: baseSize }
  const baseArea = baseSize * baseSize
  const w = Math.round(Math.sqrt(baseArea * ratioW / ratioH) / 8) * 8
  const h = Math.round(Math.sqrt(baseArea * ratioH / ratioW) / 8) * 8
  const cleanPrompt = rawPrompt.replace(/--ar\s+\d+\s*:\s*\d+/i, '').trim()
  return { cleanPrompt, width: w, height: h }
}

/**
 * Build the exact object handed to env.AI.run for `model`, from an untrusted request body.
 *
 * Returns { error, supported } for an unknown model, otherwise
 * { model, limits, prompt, input, negativePromptIgnored }. `input` contains ONLY fields the
 * model documents, every numeric one clamped to its range — so what the caller is told was sent
 * is what was sent.
 */
export function buildImageInput(model, body = {}) {
  const resolved = model || DEFAULT_IMAGE_MODEL
  const limits = IMAGE_MODEL_LIMITS[resolved]
  if (!limits) {
    return { error: `Unsupported image model "${resolved}"`, supported: Object.keys(IMAGE_MODEL_LIMITS) }
  }

  const { cleanPrompt, width: arWidth, height: arHeight } = parseAspectRatio(body.prompt, limits.baseSize)
  // Rounded to a multiple of 8, not merely clamped. Diffusion latents are 1/8 scale and SDXL
  // enforces it rather than rounding for you — `height` and `width` have to be divisible by 8 —
  // so a width that only survived the min/max check could still fail at the model. parseAspectRatio
  // already rounds what it derives; this covers an explicit width from the caller and any preset
  // the frontend sends.
  const clampSide = (v) =>
    Math.min(limits.maxSide, Math.max(limits.minSide, Math.round(Math.round(v) / 8) * 8))

  // `Number(body.width) || arWidth` looks equivalent and is not: a width of 0 is falsy, so it
  // fell through to the --ar default instead of being clamped, while a width of 1 was clamped to
  // 256. Same falsy-zero trap as the guidance read below, caught by test-image-models.mjs.
  const pickSide = (raw, fallback) => {
    if (raw === undefined || raw === null || raw === '') return fallback
    const n = Number(raw)
    return Number.isFinite(n) ? n : fallback
  }

  const input = { prompt: cleanPrompt }
  input.width = clampSide(pickSide(body.width, arWidth))
  input.height = clampSide(pickSide(body.height, arHeight))

  const negativePrompt = typeof body.negative_prompt === 'string' ? body.negative_prompt.trim() : ''
  const negativePromptIgnored = Boolean(negativePrompt) && !limits.negativePrompt
  if (negativePrompt && limits.negativePrompt) input.negative_prompt = negativePrompt

  // Read with Number.isFinite, not truthiness: guidance 0 is a legal value for Lucid Origin and
  // `if (body.guidance)` discarded it as if it had never been sent.
  const guidance = Number(body.guidance)
  if (body.guidance !== undefined && body.guidance !== null && body.guidance !== '' && Number.isFinite(guidance)) {
    input.guidance = limits.guidance
      ? Math.min(limits.guidance.max, Math.max(limits.guidance.min, guidance))
      : guidance
  }

  // An explicit step count beats a named level: whoever types a number knows what it is. A
  // `quality` this model has no entry for, or the level `standard`, resolves to nothing — which
  // is how "leave the model's own default alone" is expressed.
  const rawSteps = body.num_steps ?? body.steps
  const numSteps = Number(rawSteps)
  const hasExplicitSteps = rawSteps !== undefined && rawSteps !== null && rawSteps !== '' && Number.isFinite(numSteps)
  const fromQuality =
    !hasExplicitSteps && body.quality && body.quality !== 'standard'
      ? (limits.qualitySteps?.[body.quality] ?? null)
      : null
  const wantSteps = hasExplicitSteps ? Math.round(numSteps) : fromQuality
  if (wantSteps !== null) {
    input.num_steps = Math.min(limits.steps.max, Math.max(limits.steps.min, wantSteps))
  }

  const seed = Number(body.seed)
  if (body.seed !== undefined && body.seed !== null && body.seed !== '' && Number.isFinite(seed)) {
    input.seed = Math.max(0, Math.round(seed))
  }

  return { model: resolved, limits, prompt: cleanPrompt, input, negativePromptIgnored }
}
