// World purchase list (kjøperliste, 2026-12-14, decided by Tor Arne Håve — fremdrift nettbutikk
// d95d2b56): who bought which product number, kept in the World's OWN customer database (D1
// world-commerce-<stem>, the founder's Cloudflare account) next to products, payments and grants.
// The platform keeps no customer data.
//
//   purchases  one row per (source, reference, SKU, e-mail):
//              id, sku, email, source, ref, purchased_at, amount_minor, currency, status, imported_at
//
// A purchase is HISTORY, not access: importing a row opens nothing on Min side. Access is a grant
// (grant_world_access); turning old purchases into grants is a separate decision (plan graph
// c2510b61, decision 6).
//
// Sources, as the old platforms recorded them:
//   kajabi_stripe    a card payment through Kajabi's Stripe (ref = Stripe charge id)
//   edpay            a payment through Edpay, Vipps or card (ref = Edpay charge id)
//   kajabi_payment   a payment read in Kajabi admin, Sales → Payments (ref = Kajabi payment id)
//   kajabi_tag       a Kajabi contact tag that marks buyers of an item (ref = the tag)
//   kajabi_product   access to a Kajabi product (course) in the contact export (ref = product name)
//   kajabi_sequence  a subscriber of the item's after-purchase e-mail sequence (ref = sequence id)
//
// The same person can appear from several sources for the same SKU; that is kept, so it can be
// seen which source knows about whom. The summary counts distinct e-mails per SKU.
//
//   POST /world-products/purchases/import {world, purchases:[...]}   ≤ 1000 rows per call
//   GET  /world-products/purchases/summary ?world=                     counts only, no e-mails
//
// Who may: the World's founder, its account holder or the system owner (mayHoldContacts).

import { commerceQuery } from './world-customer.js'
import { parseSku } from './world-products.js'

export const PURCHASE_SOURCES = ['kajabi_stripe', 'edpay', 'kajabi_payment', 'kajabi_tag', 'kajabi_product', 'kajabi_sequence']
export const PURCHASE_STATUSES = ['paid', 'refunded', 'free', 'granted']
export const MAX_PURCHASE_IMPORT = 1000
const DATE_RE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAX_SQL = 90_000

export const PURCHASE_TABLE_SQL = [
  `CREATE TABLE IF NOT EXISTS purchases (
     id TEXT PRIMARY KEY, sku TEXT NOT NULL, email TEXT NOT NULL, source TEXT NOT NULL, ref TEXT NOT NULL,
     purchased_at TEXT, amount_minor INTEGER, currency TEXT NOT NULL DEFAULT 'nok',
     status TEXT NOT NULL DEFAULT 'paid', imported_at TEXT NOT NULL)`,
  'CREATE INDEX IF NOT EXISTS ix_purchases_sku ON purchases (sku)',
  'CREATE INDEX IF NOT EXISTS ix_purchases_email ON purchases (email)',
]

function lit(v) {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL'
  return `'${String(v).replace(/\u0000/g, '').replace(/'/g, "''")}'`
}

async function hasTable(ctx, name) {
  const t = await commerceQuery(ctx, "SELECT name FROM sqlite_master WHERE type='table' AND name=?", [name])
  return t.length > 0
}

// One incoming purchase → a row, or an error naming what is wrong.
export function purchaseRow(p) {
  const s = parseSku(String(p.sku || '').toUpperCase())
  if (!s) return { error: `sku is not a product number: ${JSON.stringify(String(p.sku || '')).slice(0, 30)}` }
  const email = String(p.email || '').trim().toLowerCase()
  if (!EMAIL_RE.test(email) || email.length > 200) return { error: `${s.sku}: email is missing or not an e-mail address` }
  const source = String(p.source || '').toLowerCase()
  if (!PURCHASE_SOURCES.includes(source)) return { error: `${s.sku}: source must be ${PURCHASE_SOURCES.join(', ')}` }
  const ref = String(p.ref || '').trim()
  if (!ref || ref.length > 120) return { error: `${s.sku}: ref is required (the payment id, tag or sequence id)` }
  const purchased_at = p.purchased_at ? String(p.purchased_at).trim().replace('T', ' ').slice(0, 19) : null
  if (purchased_at && !DATE_RE.test(purchased_at)) return { error: `${s.sku}: purchased_at must look like 2026-10-31 or 2026-10-31 12:00:00` }
  let amount_minor = null
  if (p.amount_minor !== undefined && p.amount_minor !== null && p.amount_minor !== '') {
    amount_minor = Number(p.amount_minor)
    if (!Number.isInteger(amount_minor) || amount_minor < 0) return { error: `${s.sku}: amount_minor must be a whole number of øre ≥ 0` }
  }
  const status = String(p.status || 'paid').toLowerCase()
  if (!PURCHASE_STATUSES.includes(status)) return { error: `${s.sku}: status must be ${PURCHASE_STATUSES.join(', ')}` }
  const currency = String(p.currency || 'nok').toLowerCase().slice(0, 3)
  return { id: `${source}:${ref}:${s.sku}:${email}`, sku: s.sku, email, source, ref, purchased_at, amount_minor, currency, status }
}

// Validate everything first; refuse SKUs the register does not have; then write in batches.
// Re-importing the same row changes only its date, amount and status.
export async function importPurchases(ctx, list) {
  const rows = [], seen = new Set()
  for (const [i, p] of list.entries()) {
    const r = purchaseRow(p || {})
    if (r.error) return { error: `row ${i + 1}: ${r.error}` }
    if (seen.has(r.id)) continue
    seen.add(r.id); rows.push(r)
  }
  if (!(await hasTable(ctx, 'products'))) return { error: 'the World has no product register yet — add the products first (world_products)' }
  const skus = [...new Set(rows.map((r) => r.sku))]
  const known = new Set((await commerceQuery(ctx, `SELECT sku FROM products WHERE sku IN (${skus.map(lit).join(', ')})`)).map((r) => r.sku))
  const unknown = skus.filter((s) => !known.has(s))
  if (unknown.length) return { error: `not in the product register: ${unknown.slice(0, 10).join(', ')}${unknown.length > 10 ? ` (+${unknown.length - 10})` : ''}` }
  for (const sql of PURCHASE_TABLE_SQL) await commerceQuery(ctx, sql)
  const now = new Date().toISOString()
  const cols = ['id', 'sku', 'email', 'source', 'ref', 'purchased_at', 'amount_minor', 'currency', 'status', 'imported_at']
  const head = `INSERT INTO purchases (${cols.join(', ')}) VALUES `
  const tail = ' ON CONFLICT(id) DO UPDATE SET purchased_at = excluded.purchased_at, amount_minor = excluded.amount_minor, status = excluded.status'
  let batch = [], size = head.length + tail.length
  const flush = async () => { if (batch.length) { await commerceQuery(ctx, head + batch.join(', ') + tail); batch = []; size = head.length + tail.length } }
  for (const r of rows) {
    const v = `(${cols.map((c) => lit(c === 'imported_at' ? now : r[c])).join(', ')})`
    if (size + v.length + 2 > MAX_SQL) await flush()
    batch.push(v); size += v.length + 2
  }
  await flush()
  const [n] = await commerceQuery(ctx, 'SELECT COUNT(*) AS rows, COUNT(DISTINCT email) AS buyers FROM purchases')
  return { written: rows.length, skipped_duplicates: list.length - rows.length, total_rows: Number(n.rows), total_buyers: Number(n.buyers) }
}

// Counts only — never the e-mails.
export async function purchaseSummary(ctx) {
  if (!(await hasTable(ctx, 'purchases'))) return { total_rows: 0, total_buyers: 0, by_sku: [], by_source: [] }
  const [n] = await commerceQuery(ctx, 'SELECT COUNT(*) AS rows, COUNT(DISTINCT email) AS buyers FROM purchases')
  const by_source = await commerceQuery(ctx, 'SELECT source, COUNT(*) AS rows, COUNT(DISTINCT email) AS buyers, MIN(purchased_at) AS first, MAX(purchased_at) AS last FROM purchases GROUP BY source ORDER BY source')
  const by_sku = await commerceQuery(ctx, `SELECT p.sku, pr.name, COUNT(DISTINCT p.email) AS buyers, COUNT(*) AS rows,
      SUM(CASE WHEN p.status = 'refunded' THEN 1 ELSE 0 END) AS refunded, GROUP_CONCAT(DISTINCT p.source) AS sources
    FROM purchases p LEFT JOIN products pr ON pr.sku = p.sku GROUP BY p.sku ORDER BY p.sku`)
  return { total_rows: Number(n.rows), total_buyers: Number(n.buyers), by_source, by_sku }
}
