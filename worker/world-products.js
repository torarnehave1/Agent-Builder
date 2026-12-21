// World product register (2026-12-14, decided by Tor Arne Håve, plan graph c2510b61):
// every item a World sells has ONE fixed product number (SKU), kept in the World's OWN customer
// database (D1 world-commerce-<stem>, the founder's Cloudflare account) next to orders, grants and
// payments. Nothing moves from Kajabi without a number. A purchase, a grant and a sales figure all
// point at the SKU.
//
//   products        one row per item:   sku, type, name, family, graph_id, status, isbn,
//                                       stripe_product_id, legacy_ids (JSON), created_at, updated_at
//   product_prices  one row per price:  sku + label (key), amount_minor (øre), currency, billing,
//                                       stripe_price_id, legacy_kajabi_offer, active
//
// SKU format (decision 1): <WORLD CODE>-<TYPE>-<NNNN>, e.g. SOD-OPP-0001. The World code is 2–6
// capital letters, unique across VEGR.AI, held in the PLATFORM table world_sku_prefixes (code →
// domain; it is routing metadata, not customer data). A SKU is never deleted and never given to
// another item: an item that is no longer sold gets status 'ended'. The type is read from the SKU
// itself, never sent separately, so the two cannot disagree.
//
//   GET  /world-products/list ?world=&type=&status=     the register with prices
//   POST /world-products/upsert {world, products:[...]}  create or change items (≤ 200 per call)
//   POST /world-products/purchases/import, GET /world-products/purchases/summary — the purchase
//        list (kjøperliste), see world-purchases.js
//
// Who may: the World's founder, its account holder or the system owner (mayHoldContacts) — the same
// rule as its contacts, payments and reports. The Agent-Builder tool `world_products` is Superadmin.

import { commerceQuery } from './world-customer.js'
import { importPurchases, purchaseSummary, MAX_PURCHASE_IMPORT } from './world-purchases.js'

export const SKU_TYPES = ['MED', 'KUR', 'PRO', 'OPP', 'HEF', 'SAM', 'GRA']
export const STATUSES = ['draft', 'active', 'buyers_only', 'ended']
export const BILLINGS = ['once', 'monthly', 'halfyear', 'yearly']
export const MAX_UPSERT = 200
const SKU_RE = /^([A-Z]{2,6})-([A-Z]{2,5})-(\d{4})$/
const PREFIX_RE = /^[A-Z]{2,6}$/
const MAX_SQL = 90_000

const json = (body, status, cors) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

function lit(v) {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL'
  return `'${String(v).replace(/\u0000/g, '').replace(/'/g, "''")}'`
}

export function parseSku(sku) {
  const m = SKU_RE.exec(String(sku || '').trim().toUpperCase())
  if (!m) return null
  return { sku: m[0], prefix: m[1], type: m[2], number: m[3] }
}

export const isSku = (ref) => parseSku(ref) !== null

// ---- the World code (platform table) ------------------------------------------------------------

async function ensurePrefixTable(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS world_sku_prefixes (
    prefix TEXT PRIMARY KEY, domain TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, created_by TEXT)`).run()
}

export async function worldSkuPrefix(env, domain) {
  await ensurePrefixTable(env)
  const row = await env.DB.prepare('SELECT prefix FROM world_sku_prefixes WHERE domain = ?').bind(String(domain).toLowerCase()).first()
  return row ? row.prefix : null
}

// A World's code is set once. Setting the same code again is harmless; a different code for the
// same World, or a code another World holds, is refused — SKUs already issued would lose their owner.
export async function setWorldSkuPrefix(env, domain, prefix, by) {
  const d = String(domain || '').trim().toLowerCase()
  const p = String(prefix || '').trim().toUpperCase()
  if (!d) return { error: 'domain is required' }
  if (!PREFIX_RE.test(p)) return { error: 'the World code must be 2–6 capital letters A–Z, e.g. SOD' }
  await ensurePrefixTable(env)
  const mine = await env.DB.prepare('SELECT prefix FROM world_sku_prefixes WHERE domain = ?').bind(d).first()
  if (mine && mine.prefix === p) return { prefix: p, domain: d, already: true }
  if (mine) return { error: `${d} already has the World code ${mine.prefix}; a World code is never changed` }
  const taken = await env.DB.prepare('SELECT domain FROM world_sku_prefixes WHERE prefix = ?').bind(p).first()
  if (taken) return { error: `the World code ${p} belongs to ${taken.domain}` }
  await env.DB.prepare('INSERT INTO world_sku_prefixes (prefix, domain, created_at, created_by) VALUES (?, ?, ?, ?)')
    .bind(p, d, new Date().toISOString(), by || null).run()
  return { prefix: p, domain: d, already: false }
}

// ---- the World's own tables ---------------------------------------------------------------------

export const PRODUCT_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS products (
     sku TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, family TEXT, graph_id TEXT,
     status TEXT NOT NULL DEFAULT 'draft', isbn TEXT, stripe_product_id TEXT, legacy_ids TEXT,
     created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS product_prices (
     sku TEXT NOT NULL, label TEXT NOT NULL, amount_minor INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'nok',
     billing TEXT NOT NULL DEFAULT 'once', stripe_price_id TEXT, legacy_kajabi_offer TEXT,
     active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
     PRIMARY KEY (sku, label))`,
  `CREATE INDEX IF NOT EXISTS ix_products_family ON products (family)`,
  `CREATE INDEX IF NOT EXISTS ix_products_graph ON products (graph_id)`,
]

export async function ensureProductTables(ctx) {
  for (const sql of PRODUCT_TABLES_SQL) await commerceQuery(ctx, sql)
}

async function hasProducts(ctx) {
  const t = await commerceQuery(ctx, "SELECT name FROM sqlite_master WHERE type='table' AND name='products'")
  return t.length > 0
}

// One incoming price → a row, or an error.
export function priceRow(p, sku) {
  const label = String(p.label || '').trim().slice(0, 80)
  if (!label) return { error: 'price label is required, e.g. "Engangskjøp" or "Månedlig"' }
  const amount = Number(p.amount_minor)
  if (!Number.isInteger(amount) || amount < 0) return { error: `price "${label}": amount_minor must be a whole number of øre ≥ 0 (75 kr = 7500)` }
  const billing = String(p.billing || 'once').toLowerCase()
  if (!BILLINGS.includes(billing)) return { error: `price "${label}": billing must be ${BILLINGS.join(', ')}` }
  return { row: {
    sku, label, amount_minor: amount, currency: String(p.currency || 'nok').toLowerCase().slice(0, 8), billing,
    stripe_price_id: p.stripe_price_id ? String(p.stripe_price_id).slice(0, 120) : null,
    legacy_kajabi_offer: p.legacy_kajabi_offer ? String(p.legacy_kajabi_offer).slice(0, 40) : null,
    active: p.active === false ? 0 : 1,
  } }
}

// One incoming item → {row, prices}, or an error naming what is wrong. `prefix` is the World's code.
export function productRow(p, prefix) {
  const parsed = parseSku(p.sku)
  if (!parsed) return { error: `sku must look like ${prefix || 'SOD'}-OPP-0001 (type one of ${SKU_TYPES.join(', ')}), got ${JSON.stringify(String(p.sku || '')).slice(0, 40)}` }
  if (parsed.prefix !== prefix) return { error: `${parsed.sku}: this World's code is ${prefix}, not ${parsed.prefix}` }
  if (p.type && String(p.type).toUpperCase() !== parsed.type) return { error: `${parsed.sku}: type is read from the number (${parsed.type}), not ${p.type}` }
  const row = { sku: parsed.sku, type: parsed.type }
  const has = (k) => Object.prototype.hasOwnProperty.call(p, k)
  if (has('name')) { row.name = String(p.name || '').trim().slice(0, 200); if (!row.name) return { error: `${parsed.sku}: name cannot be empty` } }
  if (has('family')) row.family = p.family ? String(p.family).trim().slice(0, 120) : null
  if (has('graph_id')) row.graph_id = p.graph_id ? String(p.graph_id).trim().slice(0, 80) : null
  if (has('status')) { row.status = String(p.status || '').toLowerCase(); if (!STATUSES.includes(row.status)) return { error: `${parsed.sku}: status must be ${STATUSES.join(', ')}` } }
  if (has('isbn')) row.isbn = p.isbn ? String(p.isbn).trim().slice(0, 20) : null
  if (has('stripe_product_id')) row.stripe_product_id = p.stripe_product_id ? String(p.stripe_product_id).slice(0, 120) : null
  if (has('legacy_ids')) {
    if (p.legacy_ids !== null && (typeof p.legacy_ids !== 'object' || Array.isArray(p.legacy_ids))) return { error: `${parsed.sku}: legacy_ids must be an object, e.g. {"kajabi":["363558"],"edpay":["1085"]}` }
    row.legacy_ids = p.legacy_ids ? JSON.stringify(p.legacy_ids).slice(0, 2000) : null
  }
  let prices = null
  if (has('prices')) {
    if (!Array.isArray(p.prices)) return { error: `${parsed.sku}: prices must be a list` }
    prices = []
    const seen = new Set()
    for (const x of p.prices) {
      const r = priceRow(x || {}, parsed.sku)
      if (r.error) return { error: `${parsed.sku}: ${r.error}` }
      if (seen.has(r.row.label)) return { error: `${parsed.sku}: two prices are called "${r.row.label}"` }
      seen.add(r.row.label); prices.push(r.row)
    }
  }
  return { row, prices }
}

const PRODUCT_FIELDS = ['name', 'family', 'graph_id', 'status', 'isbn', 'stripe_product_id', 'legacy_ids']

// Create or change items. A new SKU needs a name. Only the fields sent are changed; a SKU is never
// deleted. Prices sent for an item are upserted by label; prices not sent are left alone (set
// active:false to stop one). Every item is checked before anything is written.
export async function upsertProducts(ctx, prefix, list) {
  if (!prefix) return { error: `${ctx.domain} has no World code yet — set it first (world_products action set_prefix)` }
  const items = []
  const seen = new Set()
  for (let i = 0; i < list.length; i++) {
    const r = productRow(list[i] || {}, prefix)
    if (r.error) return { error: `item ${i + 1}: ${r.error}` }
    if (seen.has(r.row.sku)) return { error: `item ${i + 1}: ${r.row.sku} appears twice` }
    seen.add(r.row.sku); items.push(r)
  }
  await ensureProductTables(ctx)
  const existing = new Set()
  for (let i = 0; i < items.length; i += 80) {
    const skus = items.slice(i, i + 80).map((x) => x.row.sku)
    const rows = await commerceQuery(ctx, `SELECT sku FROM products WHERE sku IN (${skus.map(lit).join(', ')})`)
    rows.forEach((r) => existing.add(r.sku))
  }
  for (const it of items) if (!existing.has(it.row.sku) && !it.row.name) return { error: `${it.row.sku} is new and needs a name` }

  const now = new Date().toISOString()
  // New items: one INSERT per batch. Changed items: one UPDATE each, only the fields sent.
  const fresh = items.filter((x) => !existing.has(x.row.sku))
  const cols = ['sku', 'type', ...PRODUCT_FIELDS, 'created_at', 'updated_at']
  await batchInsert(ctx, 'products', cols, fresh.map((x) => ({ status: 'draft', ...x.row, created_at: now, updated_at: now })), '')
  for (const it of items.filter((x) => existing.has(x.row.sku))) {
    const set = PRODUCT_FIELDS.filter((k) => k in it.row)
    if (!set.length) continue
    await commerceQuery(ctx, `UPDATE products SET ${set.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE sku = ?`, [...set.map((k) => it.row[k]), now, it.row.sku])
  }
  const prices = items.flatMap((x) => x.prices || [])
  const pcols = ['sku', 'label', 'amount_minor', 'currency', 'billing', 'stripe_price_id', 'legacy_kajabi_offer', 'active', 'created_at', 'updated_at']
  const ptail = ' ON CONFLICT(sku, label) DO UPDATE SET ' + pcols.filter((c) => !['sku', 'label', 'created_at'].includes(c)).map((c) => `${c} = excluded.${c}`).join(', ')
  await batchInsert(ctx, 'product_prices', pcols, prices.map((p) => ({ ...p, created_at: now, updated_at: now })), ptail)
  const [{ n }] = await commerceQuery(ctx, 'SELECT COUNT(*) AS n FROM products')
  return { created: fresh.length, changed: items.length - fresh.length, prices: prices.length, total: Number(n) }
}

async function batchInsert(ctx, table, cols, rows, tail) {
  const head = `INSERT INTO ${table} (${cols.join(', ')}) VALUES `
  let batch = [], size = head.length + tail.length
  const flush = async () => { if (batch.length) { await commerceQuery(ctx, head + batch.join(', ') + tail); batch = []; size = head.length + tail.length } }
  for (const r of rows) {
    const v = `(${cols.map((c) => lit(r[c] === undefined ? null : r[c])).join(', ')})`
    if (size + v.length + 2 > MAX_SQL) await flush()
    batch.push(v); size += v.length + 2
  }
  await flush()
}

export async function listProducts(ctx, { type, status, sku } = {}) {
  if (!(await hasProducts(ctx))) return { products: [], total: 0 }
  const where = [], p = []
  if (type) { if (!SKU_TYPES.includes(String(type).toUpperCase())) return { error: `type must be ${SKU_TYPES.join(', ')}` }; where.push('type = ?'); p.push(String(type).toUpperCase()) }
  if (status) { if (!STATUSES.includes(status)) return { error: `status must be ${STATUSES.join(', ')}` }; where.push('status = ?'); p.push(status) }
  if (sku) { where.push('sku = ?'); p.push(String(sku).toUpperCase()) }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const rows = await commerceQuery(ctx, `SELECT * FROM products ${w} ORDER BY sku`, p)
  const prices = rows.length ? await commerceQuery(ctx, `SELECT * FROM product_prices ${sku ? 'WHERE sku = ?' : ''} ORDER BY sku, amount_minor`, sku ? [String(sku).toUpperCase()] : []) : []
  const bySku = {}
  for (const pr of prices) (bySku[pr.sku] = bySku[pr.sku] || []).push({ ...pr, active: Boolean(pr.active) })
  const products = rows.map((r) => ({ ...r, legacy_ids: r.legacy_ids ? JSON.parse(r.legacy_ids) : null, prices: bySku[r.sku] || [] }))
  const counts = await commerceQuery(ctx, 'SELECT type, status, COUNT(*) AS n FROM products GROUP BY type, status ORDER BY type, status')
  return { products, total: products.length, counts }
}

// Expand Program SKUs (e.g. VEG-PRO-0001) via program_courses into their ordered child course SKUs.
// Safe on older World databases that do not have the program_courses table yet.
export async function expandProgramGrants(ctx, refs) {
  const skus = [...new Set((refs || []).map((r) => String(r || '').trim().toUpperCase()).filter(isSku))]
  const programCourses = new Map()
  const expandedSkus = new Set(skus)
  if (!skus.length) return { expandedSkus, programCourses }
  try {
    const t = await commerceQuery(ctx, "SELECT name FROM sqlite_master WHERE type='table' AND name='program_courses'")
    if (!t.length) return { expandedSkus, programCourses }
    const rows = await commerceQuery(
      ctx,
      `SELECT program_sku, course_sku, sort_order, section
       FROM program_courses
       WHERE program_sku IN (${skus.map(lit).join(', ')})
       ORDER BY program_sku ASC, sort_order ASC, course_sku ASC`
    )
    for (const r of rows) {
      const pSku = String(r.program_sku || '').trim().toUpperCase()
      const cSku = String(r.course_sku || '').trim().toUpperCase()
      if (!pSku || !cSku) continue
      expandedSkus.add(cSku)
      if (!programCourses.has(pSku)) programCourses.set(pSku, [])
      programCourses.get(pSku).push({
        sku: cSku,
        sort_order: Number(r.sort_order) || 0,
        section: r.section || null,
      })
    }
  } catch {
    // program_courses table optional on legacy stores
  }
  return { expandedSkus, programCourses }
}

// Grants that point at a SKU → the item's graph (decision 9), including live Program → Course expansion.
// Refs that are not SKUs are returned as they are, so grants made before the register keep working.
export async function resolveGrantRefs(ctx, refs) {
  const rawRefs = refs || []
  const directNonSku = rawRefs.filter((r) => !isSku(r))
  const out = new Set(directNonSku)
  const { expandedSkus } = await expandProgramGrants(ctx, rawRefs)
  const skus = [...expandedSkus]
  if (!skus.length) return out
  if (!(await hasProducts(ctx))) return out
  const rows = await commerceQuery(ctx, `SELECT sku, graph_id FROM products WHERE sku IN (${skus.map(lit).join(', ')})`)
  for (const r of rows) if (r.graph_id) out.add(r.graph_id)
  return out
}

export async function handleWorldProducts(request, env, url, cors, resolveCaller, { mayHold, contextFor }) {
  let req = request
  const xTok = request.headers.get('X-API-Token')
  if (xTok && !request.headers.get('Authorization')) {
    const h = new Headers(request.headers); h.set('Authorization', `Bearer ${xTok}`)
    req = new Request(request.url, { method: 'GET', headers: h })
  }
  const caller = await resolveCaller(req, env).catch(() => null)
  if (!caller || !caller.authenticated || !caller.email) return json({ success: false, error: 'not signed in' }, 401, cors)
  const who = { email: String(caller.email).toLowerCase(), role: caller.role || '' }
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {}
  const gate = await mayHold(env, who, url.searchParams.get('world') || body.world)
  if (!gate.ok) return json({ success: false, error: gate.error }, gate.status, cors)
  const ctx = await contextFor(env, gate.domain)
  if (ctx.error) return json({ success: false, error: ctx.error }, ctx.status, cors)
  try {
    if (url.pathname === '/world-products/upsert' && request.method === 'POST') {
      const list = Array.isArray(body.products) ? body.products : null
      if (!list || !list.length) return json({ success: false, error: 'products must be a non-empty list' }, 400, cors)
      if (list.length > MAX_UPSERT) return json({ success: false, error: `at most ${MAX_UPSERT} items per call` }, 400, cors)
      const r = await upsertProducts(ctx, await worldSkuPrefix(env, gate.domain), list)
      if (r.error) return json({ success: false, error: r.error }, 400, cors)
      return json({ success: true, world: gate.domain, ...r }, 200, cors)
    }
    if (url.pathname === '/world-products/purchases/import' && request.method === 'POST') {
      const list = Array.isArray(body.purchases) ? body.purchases : null
      if (!list || !list.length) return json({ success: false, error: 'purchases must be a non-empty list' }, 400, cors)
      if (list.length > MAX_PURCHASE_IMPORT) return json({ success: false, error: `at most ${MAX_PURCHASE_IMPORT} purchases per call` }, 400, cors)
      const r = await importPurchases(ctx, list)
      if (r.error) return json({ success: false, error: r.error }, 400, cors)
      return json({ success: true, world: gate.domain, ...r }, 200, cors)
    }
    if (url.pathname === '/world-products/purchases/summary' && request.method === 'GET') {
      return json({ success: true, world: gate.domain, ...(await purchaseSummary(ctx)) }, 200, cors)
    }
    if (url.pathname === '/world-products/list' && request.method === 'GET') {
      const r = await listProducts(ctx, { type: url.searchParams.get('type'), status: url.searchParams.get('status'), sku: url.searchParams.get('sku') })
      if (r.error) return json({ success: false, error: r.error }, 400, cors)
      return json({ success: true, world: gate.domain, prefix: await worldSkuPrefix(env, gate.domain), ...r }, 200, cors)
    }
    return json({ success: false, error: 'not found' }, 404, cors)
  } catch (e) {
    return json({ success: false, error: e.message }, 502, cors)
  }
}
