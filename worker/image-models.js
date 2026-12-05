/**
 * Image-generation models — the one place that says what each model actually takes.
 *
 * The models do NOT share a parameter set, and the differences are not cosmetic.
 * Transcribed from the Cloudflare model pages and then CHECKED against the live API on
 * 2026-09-30 (one real generation per model). SDXL Lightning was a third model here until
 * Cloudflare retired it (2026-11-20) — see RETIRED_IMAGE_MODELS.
 *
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
  // FLUX.2 (added 2026-12-05), from Cloudflare's launch posts — the model pages' schema says
  // only `multipart`:
  //   developers.cloudflare.com/changelog/post/2026-01-15-flux-2-klein-4b-workers-ai/
  //   developers.cloudflare.com/changelog/post/2026-01-28-flux-2-klein-9b-workers-ai/
  //   developers.cloudflare.com/changelog/post/2025-11-25-flux-2-dev-workers-ai/
  // All three: MULTIPART form data even for a bare prompt (see imageModelInput); width/height
  // 256-1920 (default 1024x768); guidance with no documented range; seed; no negative prompt;
  // the answer is { image: '<base64>' }. The klein models are distilled: steps is fixed at 4
  // and cannot be sent (`steps: null`). flux-2-dev takes `steps`, not `num_steps`, and documents
  // no range — 1-50 is OUR guard. Same rows as the MCP server (dev-worker/images-service.js).
  // Price per 1024x1024 image that day: klein-4b about $0.001, klein-9b $0.015, dev $0.0016 per
  // step; Lucid Origin about $0.03.
  '@cf/black-forest-labs/flux-2-klein-4b': {
    label: 'FLUX.2 klein 4B',
    multipart: true,
    negativePrompt: false,
    baseSize: 1024,
    minSide: 256,
    maxSide: 1920,
    guidance: null,
    steps: null,
    fixedSteps: 4,
    qualitySteps: {},
  },
  '@cf/black-forest-labs/flux-2-klein-9b': {
    label: 'FLUX.2 klein 9B',
    multipart: true,
    negativePrompt: false,
    baseSize: 1024,
    minSide: 256,
    maxSide: 1920,
    guidance: null,
    steps: null,
    fixedSteps: 4,
    qualitySteps: {},
  },
  '@cf/black-forest-labs/flux-2-dev': {
    label: 'FLUX.2 dev',
    multipart: true,
    negativePrompt: false,
    baseSize: 1024,
    minSide: 256,
    maxSide: 1920,
    guidance: null,
    stepsParam: 'steps',
    steps: { min: 1, max: 50 },
    qualitySteps: { draft: 12, high: 35, max: 50 },
  },
}

export const DEFAULT_IMAGE_MODEL = '@cf/leonardo/lucid-origin'

/**
 * Models this worker used to run and Cloudflare has since removed, with when. A request that
 * still names one (a stored setting, an old browser tab) is run on the default and TOLD so —
 * not refused, and not sent to a model that answers "5028: … was deprecated".
 *
 * SDXL Lightning was the default and was hardcoded in the generate_image tool until 2026-12-05:
 * Cloudflare retired it on 2026-11-20 and every generate_image call failed from then on, found
 * only when the architect tested the tool. `wrangler ai models` no longer lists it.
 */
export const RETIRED_IMAGE_MODELS = {
  '@cf/bytedance/stable-diffusion-xl-lightning': 'Cloudflare retired it on 2026-11-20',
}

/** The model to run for what was asked, and a sentence when that is not what was asked. */
export function resolveImageModel(asked) {
  if (asked && RETIRED_IMAGE_MODELS[asked]) {
    const label = IMAGE_MODEL_LIMITS[DEFAULT_IMAGE_MODEL].label
    return { model: DEFAULT_IMAGE_MODEL, note: `${asked.split('/').pop()} is no longer available (${RETIRED_IMAGE_MODELS[asked]}). Used ${label} instead.` }
  }
  return { model: asked || DEFAULT_IMAGE_MODEL, note: null }
}

/**
 * The object env.AI.run takes for `model`, from the plain fields buildImageInput made.
 *
 * Most models take the fields as they are. The FLUX.2 models take them as multipart form data,
 * "even if you just have a prompt" (Cloudflare's launch post): each field a form value, the form
 * serialised through a Response so the boundary lands in the content type, and that stream
 * handed over as { multipart: { body, contentType } }.
 */
export function imageModelInput(model, fields) {
  if (!IMAGE_MODEL_LIMITS[model]?.multipart) return fields
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) {
    if (value !== null && value !== undefined) form.append(key, String(value))
  }
  const carrier = new Response(form)
  return { multipart: { body: carrier.body, contentType: carrier.headers.get('content-type') } }
}

/**
 * What kind of picture the bytes are, or null when they are not a picture. Asked of the bytes
 * because nothing documents which model emits PNG rather than JPEG; null is how an error text
 * returned in place of an image is caught before it is stored under an image URL.
 */
export function sniffImageType(bytes) {
  if (!bytes || bytes.length < 12) return null
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' }
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return { ext: 'png', mime: 'image/png' }
  const tag = String.fromCharCode(...bytes.slice(0, 4)) + String.fromCharCode(...bytes.slice(8, 12))
  if (tag === 'RIFFWEBP') return { ext: 'webp', mime: 'image/webp' }
  return null
}

/**
 * The image bytes out of what env.AI.run returned. The models answer in two shapes (checked
 * against the live API 2026-09-30): Lucid Origin gives { image: '<base64 JPEG>' }, Phoenix 1.0
 * gives raw JPEG bytes as a stream.
 */
export async function imageBytesFrom(response) {
  if (response && typeof response === 'object' && typeof response.image === 'string') {
    const bin = atob(response.image)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  return new Uint8Array(await new Response(response).arrayBuffer())
}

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
  const { model: resolved, note: modelNote } = resolveImageModel(model)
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
  // A distilled model (limits.steps null) runs a fixed count: nothing is sent, and a caller who
  // asked for a count or a quality level is told it did nothing.
  const stepsIgnored = !limits.steps && (hasExplicitSteps || Boolean(body.quality && body.quality !== 'standard'))
  if (wantSteps !== null && limits.steps) {
    input[limits.stepsParam || 'num_steps'] = Math.min(limits.steps.max, Math.max(limits.steps.min, wantSteps))
  }

  const seed = Number(body.seed)
  if (body.seed !== undefined && body.seed !== null && body.seed !== '' && Number.isFinite(seed)) {
    input.seed = Math.max(0, Math.round(seed))
  }

  return { model: resolved, modelNote, limits, prompt: cleanPrompt, input, negativePromptIgnored, stepsIgnored }
}
