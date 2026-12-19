// World contacts (2026-10-26): a World's contact list — the people the founder knows (Kajabi contacts
// with their tags, Google contacts), kept in the World's OWN customer database (table `contacts`,
// schema 2 of provision_world_commerce) in the founder's Cloudflare account. The platform stores no
// contact: every call reads or writes the founder's database through the D1 API (world-customer.js).
//
// The Contacts app (contacts.vegvisr.org) uses this when a World is chosen instead of «Mine».
// Columns match the app's own contacts table, so the app sends the same records either way.
//
//   GET  /world-contacts/worlds                         the Worlds this caller may work in, each with
//                                                       relation (founder|holder|operator) and features
//   GET  /world-contacts/list?world=&offset=&limit=     a page of contacts (limit ≤ 2000)
//   POST /world-contacts/import {world, contacts, source}   ≤ 250 per call; merged on e-mail
//   POST /world-contacts/update {world, id, record}
//   POST /world-contacts/delete {world, id}
//   POST /world-contacts/labels {world, action: add|remove|set|rename|delete, ...}
//
// Who may: the World's founder or account holder, or a system owner (mayHoldContacts). NOT a
// Superadmin as such (decided 2026-11-05, «A»): the contact list is the founder's customer data, and
// the Superadmin role is held by several accounts across the platform — one of them, a founder of
// another World, could read all of sodesign.no's contacts. Courses and the brand keep mayBuildIn.
// Auth: Authorization: Bearer <emailVerificationToken> or X-API-Token.

import { commerceContext, commerceQuery } from './world-customer.js'
import { isDelegatedWorldAdmin } from './world-admins.js'

export const CONTACT_COLUMNS = ['full_name', 'first_name', 'middle_name', 'last_name', 'nickname', 'birthday',
  'notes', 'photo', 'labels', 'emails', 'phones', 'addresses', 'websites', 'organization']
const JSON_ARRAYS = ['labels', 'emails', 'phones', 'addresses', 'websites']
const MAX_IMPORT = 250
const MAX_PAGE = 2000
const MAX_SQL = 90_000 // D1 refuses a statement over 100 KB

// ---- what the Contacts app may do in a World (decided 2026-10-26) ----------------------------------
// A per-World profile, stored as data (table world_app_features, one row per World and app) and
// changed with the tool set_world_app_features. Without a row, the default below applies.
// Core contact work (view, search, labels, edit, add, delete one, import) is always on and not listed.
export const CONTACTS_FEATURES = ['email', 'rooms', 'sms', 'reports', 'register_user', 'logs', 'calendar', 'analytics', 'photo', 'clear_all']
export const DEFAULT_WORLD_CONTACTS_FEATURES = {
  email: true, rooms: true,
  sms: false, reports: false, register_user: false, logs: false, calendar: false, analytics: false, photo: false, clear_all: false,
}
// E-mail and rooms act as the SIGNED-IN person (their sender, their RealTime rooms). So they are on
// only when that person is the World's founder or account holder; someone working on the World's
// behalf would otherwise send from their own sender and add people to their own rooms.
const ACTS_AS_CALLER = ['email', 'rooms', 'photo'] // photo: the upload lands in the signed-in person's photo storage
// These write to the signed-in user's own platform tables (contact log, calendar sync, wipe); a World
// has no place for them yet, so they cannot be switched on for a World.
export const NOT_IN_A_WORLD_YET = ['logs', 'calendar', 'analytics', 'clear_all']

export async function ensureWorldAppFeatures(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS world_app_features (
    domain TEXT NOT NULL, app TEXT NOT NULL, features TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT,
    PRIMARY KEY (domain, app))`).run()
}

export async function worldContactsProfile(env, domain) {
  await ensureWorldAppFeatures(env)
  const row = await env.DB.prepare('SELECT features FROM world_app_features WHERE domain = ? AND app = ?').bind(domain, 'contacts').first().catch(() => null)
  let stored = {}
  try { stored = row ? JSON.parse(row.features) : {} } catch { stored = {} }
  const profile = { ...DEFAULT_WORLD_CONTACTS_FEATURES }
  for (const k of CONTACTS_FEATURES) if (typeof stored[k] === 'boolean') profile[k] = stored[k]
  return { profile, stored: Boolean(row) }
}

// Founder, account holder, system owner, OR active delegated admin in the founder's own D1
// (`world_admins` in world-commerce-<stem>) — the only callers who may see or change its
// contacts, products, payments and reports.
export async function mayHoldContacts(env, who, domain, deps = {}) {
  const d = String(domain || '').trim().toLowerCase()
  if (!d) return { ok: false, status: 400, error: 'world is required, e.g. sodesign.no' }
  const wf = await env.DB.prepare('SELECT founder_email, account_holder_email FROM world_founders WHERE LOWER(domain) = ? ORDER BY created_at LIMIT 1').bind(d).first().catch(() => null)
  if (!wf) return { ok: false, status: 404, error: `no World ${d}` }
  const me = String(who.email || '').toLowerCase()
  if (!me) return { ok: false, status: 401, error: 'not signed in' }
  const isMember = [wf.founder_email, wf.account_holder_email].some((e) => e && String(e).toLowerCase() === me)
  const isOwner = isMember || Boolean(await env.DB.prepare('SELECT 1 AS ok FROM system_owners WHERE LOWER(email) = ? LIMIT 1').bind(me).first().catch(() => null))
  if (isOwner) return { ok: true, domain: d, founderEmail: String(wf.founder_email || '').toLowerCase() }
  const delegated = await isDelegatedWorldAdmin(env, d, me, deps)
  if (delegated.isAdmin) {
    return { ok: true, domain: d, founderEmail: String(wf.founder_email || '').toLowerCase(), delegatedRole: delegated.role }
  }
  return { ok: false, status: 403, error: `only ${d}'s founder, its account holder, a delegated World admin or the system owner may access ${d}` }
}

// founder | holder | operator | admin (delegated in founder's own D1)
async function relationTo(env, who, domain) {
  const wf = await env.DB.prepare('SELECT founder_email, account_holder_email FROM world_founders WHERE LOWER(domain) = ? ORDER BY created_at LIMIT 1').bind(domain).first().catch(() => null)
  const me = String(who.email || '').toLowerCase()
  if (wf && String(wf.founder_email || '').toLowerCase() === me) return 'founder'
  if (wf && String(wf.account_holder_email || '').toLowerCase() === me) return 'holder'
  const isSys = Boolean(await env.DB.prepare('SELECT 1 AS ok FROM system_owners WHERE LOWER(email) = ? LIMIT 1').bind(me).first().catch(() => null))
  return isSys ? 'operator' : 'admin'
}

export function effectiveFeatures(profile, relation) {
  const out = { ...profile }
  if (relation === 'operator') for (const k of ACTS_AS_CALLER) out[k] = false
  return out
}

// CORS for a World's own host (e.g. https://contacts.sodesign.no). The platform's own *.vegvisr.org
// origins are already in `cors`; this adds an origin whose host is a registered World domain or a
// subdomain of one. Credentials are not needed: the app sends X-API-Token.
export async function worldOriginCors(request, env, cors) {
  const origin = request.headers.get('Origin') || ''
  if (!origin || cors['Access-Control-Allow-Origin'] === origin) return cors
  let host
  try { const u = new URL(origin); if (u.protocol !== 'https:') return cors; host = u.hostname.toLowerCase() } catch { return cors }
  const parts = host.split('.')
  const candidates = parts.slice(0, -1).map((_, i) => parts.slice(i).join('.')).filter((d) => d.includes('.'))
  if (!candidates.length) return cors
  const row = await env.DB.prepare(`SELECT 1 AS ok FROM world_founders WHERE LOWER(domain) IN (${candidates.map(() => '?').join(', ')}) LIMIT 1`)
    .bind(...candidates).first().catch(() => null)
  if (!row) return cors
  return { ...cors, 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Token', Vary: 'Origin' }
}

const json = (body, status, cors) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const nowIso = () => new Date().toISOString()
const uuid = () => crypto.randomUUID()

// A value as a SQLite literal. Only strings, finite numbers and null reach here.
function lit(v) {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL'
  return `'${String(v).replace(/\u0000/g, '').replace(/'/g, "''")}'`
}

const parseArr = (v) => {
  if (Array.isArray(v)) return v
  try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : [] } catch { return [] }
}
const parseObj = (v) => {
  if (v && typeof v === 'object') return v
  try { const o = JSON.parse(v || '{}'); return o && typeof o === 'object' ? o : {} } catch { return {} }
}
const str = (v) => (v === null || v === undefined ? '' : String(v)).trim()
export const cleanLabel = (v) => str(v).replace(/^#+/, '').trim()
const LABEL_ACTIONS = new Set(['add', 'remove', 'set', 'rename', 'delete'])

export function normalizeLabelList(label, labels) {
  const raw = []
  if (Array.isArray(labels)) raw.push(...labels)
  else if (typeof labels === 'string' && labels.trim()) raw.push(...labels.split(','))
  if (typeof label === 'string' && label.trim()) raw.push(label)
  const seen = new Set()
  const out = []
  for (const item of raw) {
    const cleaned = cleanLabel(item)
    if (!cleaned) continue
    const low = cleaned.toLowerCase()
    if (seen.has(low)) continue
    seen.add(low)
    out.push(cleaned)
  }
  return out
}

export function computeNextLabels(currentLabels, spec) {
  const current = parseArr(currentLabels).map(str).filter(Boolean)
  const { action } = spec
  let next = current
  if (action === 'add') {
    const seen = new Set(current.map((l) => l.toLowerCase()))
    next = [...current]
    for (const l of spec.labels) {
      const low = l.toLowerCase()
      if (seen.has(low)) continue
      seen.add(low)
      next.push(l)
    }
  } else if (action === 'remove') {
    const drop = new Set(spec.labels.map((l) => l.toLowerCase()))
    next = current.filter((l) => !drop.has(l.toLowerCase()))
  } else if (action === 'set') {
    next = [...spec.labels]
  } else if (action === 'rename') {
    const fromLow = spec.fromLabel.toLowerCase()
    const toLow = spec.toLabel.toLowerCase()
    if (current.some((l) => l.toLowerCase() === fromLow)) {
      const seen = new Set()
      next = []
      for (const l of current) {
        const low = l.toLowerCase()
        const mapped = low === fromLow || low === toLow ? spec.toLabel : l
        const key = mapped.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        next.push(mapped)
      }
    }
  } else if (action === 'delete') {
    const dropLow = spec.label.toLowerCase()
    next = current.filter((l) => l.toLowerCase() !== dropLow)
  }
  const changed = next.length !== current.length || next.some((l, i) => l !== current[i])
  return { labels: next, changed }
}

async function updateContactLabelsBatch(ctx, updates, updatedAt) {
  if (!updates.length) return
  const now = updatedAt || nowIso()
  const MAX_ROWS_PER_STMT = 400
  const overhead = 160 + lit(now).length
  let caseParts = []
  let idParts = []
  let size = overhead

  const flush = async () => {
    if (!caseParts.length) return
    const sql = `UPDATE contacts SET labels = CASE id ${caseParts.join(' ')} END, updated_at = ${lit(now)} WHERE id IN (${idParts.join(', ')})`
    await commerceQuery(ctx, sql)
    caseParts = []
    idParts = []
    size = overhead
  }

  for (const u of updates) {
    const idLit = lit(u.id)
    const valLit = lit(JSON.stringify(u.labels))
    const whenPart = `WHEN ${idLit} THEN ${valLit}`
    const addSize = whenPart.length + idLit.length + 3
    if (addSize + overhead > MAX_SQL) throw statusError(`one contact label update is larger than ${MAX_SQL} bytes`, 400)
    if (caseParts.length >= MAX_ROWS_PER_STMT || size + addSize > MAX_SQL) await flush()
    caseParts.push(whenPart)
    idParts.push(idLit)
    size += addSize
  }
  await flush()
}

async function selectContactsByIds(ctx, ids, full = false) {
  const cols = full ? '*' : 'id, labels'
  const rows = []
  const chunkLimit = 1000
  const overhead = 80
  let part = []
  let size = overhead
  const flush = async () => {
    if (!part.length) return
    const got = await commerceQuery(ctx, `SELECT ${cols} FROM contacts WHERE id IN (${part.join(', ')})`)
    rows.push(...got)
    part = []
    size = overhead
  }
  for (const id of ids) {
    const idLit = lit(id)
    if (part.length >= chunkLimit || size + idLit.length + 2 > MAX_SQL) await flush()
    part.push(idLit)
    size += idLit.length + 2
  }
  await flush()
  return rows
}

async function selectContactsByLabel(ctx, targetLabel) {
  const targetLow = targetLabel.toLowerCase()
  // SQLite LOWER() only folds ASCII; use json_each fast-path for pure ASCII and paginated JS
  // Unicode matching when the label contains non-ASCII characters (e.g. æ/ø/å).
  if (/^[\x00-\x7F]+$/.test(targetLabel)) {
    return await commerceQuery(
      ctx,
      `SELECT id, labels FROM contacts WHERE EXISTS (SELECT 1 FROM json_each(contacts.labels) WHERE LOWER(value) = LOWER(?))`,
      [targetLabel],
    )
  }
  const matched = []
  let offset = 0
  const pageSize = 2000
  while (true) {
    const rows = await commerceQuery(
      ctx,
      `SELECT id, labels FROM contacts WHERE labels IS NOT NULL AND labels != '' AND labels != '[]' ORDER BY id LIMIT ? OFFSET ?`,
      [pageSize, offset],
    )
    for (const r of rows) {
      if (parseArr(r.labels).some((l) => str(l).toLowerCase() === targetLow)) matched.push(r)
    }
    if (rows.length < pageSize) break
    offset += pageSize
  }
  return matched
}

async function applyWorldContactLabels(ctx, domain, payload = {}) {
  const action = str(payload.action).toLowerCase()
  if (!LABEL_ACTIONS.has(action)) {
    throw statusError('action must be one of: add, remove, set, rename, delete', 400)
  }

  if (action === 'add' || action === 'remove' || action === 'set') {
    const ids = [...new Set([
      ...(payload.contactId ? [str(payload.contactId)] : []),
      ...(Array.isArray(payload.contactIds) ? payload.contactIds.map(str) : []),
    ].filter(Boolean))]
    if (!ids.length) {
      throw statusError(`contactId or contactIds is required for action "${action}"`, 400)
    }
    if (action === 'set') {
      const hasExplicitLabels = Array.isArray(payload.labels)
        || typeof payload.labels === 'string'
        || typeof payload.label === 'string'
      if (!hasExplicitLabels) {
        throw statusError('labels (array or comma-separated string, may be empty []) is required for action "set"', 400)
      }
    }
    const labelList = normalizeLabelList(payload.label, payload.labels)
    if ((action === 'add' || action === 'remove') && !labelList.length) {
      throw statusError(`label or labels is required for action "${action}"`, 400)
    }

    const single = ids.length === 1
    const rows = await selectContactsByIds(ctx, ids, single)
    if (single && !rows.length) throw statusError('no such contact', 404)

    const now = nowIso()
    const updates = []
    let singleRow = single ? rows[0] : null
    for (const r of rows) {
      const next = computeNextLabels(r.labels, { action, labels: labelList })
      if (next.changed) {
        updates.push({ id: r.id, labels: next.labels })
        if (single) {
          singleRow = { ...r, labels: JSON.stringify(next.labels), updated_at: now }
        }
      }
    }
    await updateContactLabelsBatch(ctx, updates, now)
    const result = {
      success: true,
      world: domain,
      action,
      labels: labelList,
      matched: rows.length,
      updated: updates.length,
    }
    if (single && singleRow) {
      result.record = rowOut(singleRow)
      result.contact = leanWorldContact(singleRow)
    }
    return result
  }

  if (action === 'rename') {
    const fromLabel = cleanLabel(payload.fromLabel ?? payload.label)
    const toLabel = cleanLabel(payload.toLabel)
    if (!fromLabel || !toLabel) {
      throw statusError('fromLabel and toLabel are required for action "rename"', 400)
    }
    if (fromLabel === toLabel) {
      return { success: true, world: domain, action: 'rename', fromLabel, toLabel, matched: 0, updated: 0 }
    }
    const rows = await selectContactsByLabel(ctx, fromLabel)
    const now = nowIso()
    const updates = []
    for (const r of rows) {
      const next = computeNextLabels(r.labels, { action: 'rename', fromLabel, toLabel })
      if (next.changed) updates.push({ id: r.id, labels: next.labels })
    }
    await updateContactLabelsBatch(ctx, updates, now)
    return {
      success: true,
      world: domain,
      action: 'rename',
      fromLabel,
      toLabel,
      matched: rows.length,
      updated: updates.length,
    }
  }

  // action === 'delete'
  const targetLabel = cleanLabel(payload.label ?? payload.fromLabel)
  if (!targetLabel) {
    throw statusError('label is required for action "delete"', 400)
  }
  const rows = await selectContactsByLabel(ctx, targetLabel)
  const now = nowIso()
  const updates = []
  for (const r of rows) {
    const next = computeNextLabels(r.labels, { action: 'delete', label: targetLabel })
    if (next.changed) updates.push({ id: r.id, labels: next.labels })
  }
  await updateContactLabelsBatch(ctx, updates, now)
  return {
    success: true,
    world: domain,
    action: 'delete',
    label: targetLabel,
    matched: rows.length,
    updated: updates.length,
  }
}
const primaryEmail = (emails) => {
  const first = parseArr(emails).map((e) => str(e && e.value).toLowerCase()).find((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))
  return first || null
}

// The app's Contact object (camelCase) → a row in the World's table.
export function contactToRow(c) {
  const org = c.organization || {}
  return {
    full_name: str(c.fullName) || [c.firstName, c.middleName, c.lastName].map(str).filter(Boolean).join(' ') || 'Unnamed Contact',
    first_name: str(c.firstName), middle_name: str(c.middleName), last_name: str(c.lastName),
    nickname: str(c.nickname), birthday: str(c.birthday), notes: str(c.notes), photo: str(c.photo),
    labels: [...new Set((c.labels || []).map(str).filter(Boolean))],
    emails: (c.emails || []).filter((e) => e && str(e.value)).map((e) => ({ label: str(e.label) || 'Other', value: str(e.value) })),
    phones: (c.phones || []).filter((p) => p && str(p.value)).map((p) => ({ label: str(p.label) || 'Mobile', value: str(p.value) })),
    addresses: (c.addresses || []).filter((a) => a && (str(a.formatted) || str(a.street))),
    websites: (c.websites || []).filter((w) => w && str(w.value)),
    organization: { name: str(org.name), title: str(org.title), department: str(org.department) },
  }
}

// Merge an incoming row into an existing one: nothing a person wrote is lost. Labels, e-mails, phones,
// addresses and websites are unions; a blank field takes the incoming value; notes are kept and the
// incoming notes appended only when they are new.
export function mergeRows(have, add) {
  const out = { ...have }
  for (const k of ['full_name', 'first_name', 'middle_name', 'last_name', 'nickname', 'birthday', 'photo']) {
    if (!str(out[k]) || (k === 'full_name' && out[k] === 'Unnamed Contact')) out[k] = add[k] || out[k] || ''
  }
  const hn = str(have.notes), an = str(add.notes)
  out.notes = !hn ? an : (an && !hn.includes(an) ? `${hn}\n${an}` : hn)
  const union = (a, b, key) => {
    const seen = new Set(); const res = []
    for (const x of [...parseArr(a), ...parseArr(b)]) {
      const id = key(x); if (!id || seen.has(id)) continue
      seen.add(id); res.push(x)
    }
    return res
  }
  out.labels = union(have.labels, add.labels, (x) => str(x))
  out.emails = union(have.emails, add.emails, (x) => str(x && x.value).toLowerCase())
  out.phones = union(have.phones, add.phones, (x) => str(x && x.value).replace(/[\s-]/g, ''))
  out.addresses = union(have.addresses, add.addresses, (x) => str(x && (x.formatted || x.street)).toLowerCase())
  out.websites = union(have.websites, add.websites, (x) => str(x && x.value).toLowerCase())
  const ho = parseObj(have.organization), ao = parseObj(add.organization)
  out.organization = { name: ho.name || ao.name || '', title: ho.title || ao.title || '', department: ho.department || ao.department || '' }
  return out
}

// A row as the app reads it (drizzle shape: JSON columns as strings, `_id` as the id).
function rowOut(r) {
  const o = { _id: r.id }
  for (const k of CONTACT_COLUMNS) o[k] = r[k] ?? ''
  o.source = r.source || ''
  o.created_at = r.created_at; o.updated_at = r.updated_at
  return o
}

async function hasContactsTable(ctx) {
  const r = await commerceQuery(ctx, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'contacts'`)
  return r.length > 0
}

// Write rows (already merged) in as few statements as fit under the size limit.
async function upsertRows(ctx, rows) {
  const cols = ['id', 'email', ...CONTACT_COLUMNS, 'source', 'created_at', 'updated_at']
  const updates = ['email', ...CONTACT_COLUMNS, 'updated_at'].map((c) => `${c} = excluded.${c}`).join(', ')
  const head = `INSERT INTO contacts (${cols.join(', ')}) VALUES `
  const tail = ` ON CONFLICT(id) DO UPDATE SET ${updates}`
  let batch = []
  let size = head.length + tail.length
  const flush = async () => {
    if (!batch.length) return
    await commerceQuery(ctx, head + batch.join(', ') + tail)
    batch = []; size = head.length + tail.length
  }
  for (const r of rows) {
    const values = `(${cols.map((c) => {
      const v = r[c]
      return lit(JSON_ARRAYS.includes(c) || c === 'organization' ? JSON.stringify(v ?? (c === 'organization' ? {} : [])) : v)
    }).join(', ')})`
    if (values.length + head.length + tail.length > MAX_SQL) throw new Error(`one contact is larger than ${MAX_SQL} bytes`)
    if (size + values.length + 2 > MAX_SQL) await flush()
    batch.push(values); size += values.length + 2
  }
  await flush()
}

async function importContacts(ctx, list, source) {
  const now = nowIso()
  const incoming = list.map((c) => {
    const row = contactToRow(c)
    return { row, email: primaryEmail(row.emails) }
  })
  // Existing rows for the e-mails in this batch (IN lists under D1's 100-parameter limit).
  const emails = [...new Set(incoming.map((x) => x.email).filter(Boolean))]
  const existing = new Map()
  for (let i = 0; i < emails.length; i += 90) {
    const part = emails.slice(i, i + 90)
    const rows = await commerceQuery(ctx, `SELECT * FROM contacts WHERE email IN (${part.map(() => '?').join(', ')})`, part)
    for (const r of rows) existing.set(r.email, r)
  }
  const pending = new Map() // email → row to write (merged with the database and with earlier rows of this batch)
  const writes = []
  const ids = []
  let inserted = 0, merged = 0
  for (const { row, email } of incoming) {
    if (email && pending.has(email)) {
      const p = pending.get(email)
      Object.assign(p, mergeRows(p, row), { id: p.id, email, source: p.source, created_at: p.created_at, updated_at: now })
      merged++; ids.push(p.id); continue
    }
    if (email && existing.has(email)) {
      const h = existing.get(email)
      const m = { ...mergeRows(h, row), id: h.id, email, source: h.source, created_at: h.created_at, updated_at: now }
      pending.set(email, m); writes.push(m); merged++; ids.push(h.id); continue
    }
    const r = { ...row, id: uuid(), email, source: source || 'import', created_at: now, updated_at: now }
    if (email) pending.set(email, r)
    writes.push(r); inserted++; ids.push(r.id)
  }
  await upsertRows(ctx, writes)
  return { inserted, merged, ids }
}

export async function handleWorldContacts(request, env, url, cors, resolveCaller) {
  // The Contacts app sends X-API-Token; the shared resolver reads Authorization.
  // Only the headers are copied: building a Request from `request` would take its body, and the
  // import's {world, contacts} would then read as empty (bug found live 2026-10-26).
  let req = request
  const xTok = request.headers.get('X-API-Token')
  if (xTok && !request.headers.get('Authorization')) {
    const h = new Headers(request.headers); h.set('Authorization', `Bearer ${xTok}`)
    req = new Request(request.url, { method: 'GET', headers: h })
  }
  const caller = await resolveCaller(req, env).catch(() => null)
  if (!caller || !caller.authenticated || !caller.email) return json({ success: false, error: 'not signed in' }, 401, cors)
  const who = { email: String(caller.email).toLowerCase(), role: caller.role || '' }

  if (url.pathname === '/world-contacts/worlds' && request.method === 'GET') {
    const stores = await env.DB.prepare('SELECT domain FROM world_commerce_stores ORDER BY domain').all().catch(() => ({ results: [] }))
    const worlds = []
    for (const s of stores.results || []) {
      const gate = await mayHoldContacts(env, who, s.domain)
      if (!gate.ok) continue
      const wf = await env.DB.prepare('SELECT world_name FROM world_founders WHERE LOWER(domain) = ? ORDER BY created_at LIMIT 1').bind(s.domain).first().catch(() => null)
      const relation = await relationTo(env, who, s.domain)
      const { profile } = await worldContactsProfile(env, s.domain)
      worlds.push({ domain: s.domain, name: (wf && wf.world_name) || s.domain, relation, features: effectiveFeatures(profile, relation) })
    }
    return json({ success: true, worlds }, 200, cors)
  }

  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {}
  const world = url.searchParams.get('world') || body.world
  const gate = await mayHoldContacts(env, who, world)
  if (!gate.ok) return json({ success: false, error: gate.error }, gate.status, cors)
  const ctx = await commerceContext(env, gate.domain)
  if (ctx.error) return json({ success: false, error: `${ctx.error}. Run provision_world_commerce for ${gate.domain}.` }, ctx.status, cors)

  try {
    if (!(await hasContactsTable(ctx))) {
      return json({ success: false, error: `${gate.domain}'s customer database has no contacts table yet. Run provision_world_commerce for ${gate.domain} (schema 2).` }, 409, cors)
    }

    if (url.pathname === '/world-contacts/list' && request.method === 'GET') {
      const offset = Math.max(0, parseInt(url.searchParams.get('offset')) || 0)
      const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit')) || 500, 1), MAX_PAGE)
      const [{ n }] = await commerceQuery(ctx, 'SELECT COUNT(*) AS n FROM contacts')
      const rows = await commerceQuery(ctx, 'SELECT * FROM contacts ORDER BY full_name COLLATE NOCASE, id LIMIT ? OFFSET ?', [limit, offset])
      return json({ success: true, world: gate.domain, total: Number(n), offset, limit, records: rows.map(rowOut) }, 200, cors)
    }

    if (url.pathname === '/world-contacts/import' && request.method === 'POST') {
      const list = Array.isArray(body.contacts) ? body.contacts : null
      if (!list || !list.length) return json({ success: false, error: 'contacts must be a non-empty array' }, 400, cors)
      if (list.length > MAX_IMPORT) return json({ success: false, error: `at most ${MAX_IMPORT} contacts per call; send the rest in further calls` }, 400, cors)
      const r = await importContacts(ctx, list, String(body.source || 'import').slice(0, 40))
      const [{ n }] = await commerceQuery(ctx, 'SELECT COUNT(*) AS n FROM contacts')
      return json({ success: true, world: gate.domain, ...r, total: Number(n) }, 200, cors)
    }

    if (url.pathname === '/world-contacts/update' && request.method === 'POST') {
      const id = str(body.id)
      const rec = body.record && typeof body.record === 'object' ? body.record : null
      if (!id || !rec) return json({ success: false, error: 'id and record are required' }, 400, cors)
      const keys = Object.keys(rec).filter((k) => CONTACT_COLUMNS.includes(k))
      if (!keys.length) return json({ success: false, error: `record has no known field (${CONTACT_COLUMNS.join(', ')})` }, 400, cors)
      const vals = keys.map((k) => (typeof rec[k] === 'string' ? rec[k] : JSON.stringify(rec[k] ?? null)))
      const sets = keys.map((k) => `${k} = ?`)
      if (keys.includes('emails')) { sets.push('email = ?'); vals.push(primaryEmail(rec.emails)) }
      sets.push('updated_at = ?'); vals.push(nowIso())
      await commerceQuery(ctx, `UPDATE contacts SET ${sets.join(', ')} WHERE id = ?`, [...vals, id])
      const back = await commerceQuery(ctx, 'SELECT * FROM contacts WHERE id = ?', [id])
      if (!back.length) return json({ success: false, error: 'no such contact' }, 404, cors)
      return json({ success: true, record: rowOut(back[0]) }, 200, cors)
    }

    if (url.pathname === '/world-contacts/delete' && request.method === 'POST') {
      const id = str(body.id)
      if (!id) return json({ success: false, error: 'id is required' }, 400, cors)
      await commerceQuery(ctx, 'DELETE FROM contacts WHERE id = ?', [id])
      return json({ success: true, id }, 200, cors)
    }

    if (url.pathname === '/world-contacts/labels' && request.method === 'POST') {
      const result = await applyWorldContactLabels(ctx, gate.domain, body)
      return json(result, 200, cors)
    }

    return json({ success: false, error: 'not found' }, 404, cors)
  } catch (e) {
    return json({ success: false, error: e.message }, e.status || 502, cors)
  }
}

// ---- MCP /contacts/* bridge into a World's own contacts database (2026-12-11) ---------------------
// Founders whose contacts live in their World's D1 database (table `contacts`, schema 2) have no
// per-user Drizzle contacts table on the platform. These helpers project World rows into the exact
// lean shape returned by /contacts/list, /contacts/search, and /contacts/create.

function leanWorldContact(r) {
  const addr = parseArr(r.addresses)[0] || null
  const org = parseObj(r.organization)
  const orgName = typeof r.organization === 'string' && !r.organization.trim().startsWith('{')
    ? str(r.organization)
    : str(org.name)
  return {
    id: String(r.id || ''),
    name: str(r.full_name) || [r.first_name, r.last_name].map(str).filter(Boolean).join(' ') || null,
    emails: parseArr(r.emails).map((e) => str(e && e.value)).filter(Boolean),
    phones: parseArr(r.phones).map((p) => str(p && p.value)).filter(Boolean),
    labels: parseArr(r.labels).map(str).filter(Boolean),
    organization: orgName || null,
    address: addr
      ? {
          street: str(addr.street) || null,
          postalCode: str(addr.postalCode) || null,
          city: str(addr.city) || null,
          country: str(addr.country) || null,
        }
      : null,
    createdAt: r.created_at || null,
  }
}

function statusError(message, status) {
  const e = new Error(message)
  e.status = status
  return e
}

// Resolve a World's contacts database for `who`:
// - With explicit `requestedWorld`: enforces `mayHoldContacts` (founder, account holder, or system owner).
// - Without `requestedWorld`: finds the first World contacts store where `who.email` is founder or account holder.
export async function resolveWorldContactsStore(env, who, requestedWorld = null) {
  const me = str(who && who.email).toLowerCase()
  if (!me) throw statusError('not signed in', 401)
  const reqDomain = str(requestedWorld).toLowerCase()
  if (reqDomain) {
    const gate = await mayHoldContacts(env, { email: me }, reqDomain)
    if (!gate.ok) throw statusError(gate.error, gate.status)
    const ctx = await commerceContext(env, gate.domain)
    if (ctx.error) throw statusError(`${ctx.error}. Run provision_world_commerce for ${gate.domain}.`, ctx.status || 409)
    if (!(await hasContactsTable(ctx))) {
      throw statusError(`${gate.domain}'s customer database has no contacts table yet. Run provision_world_commerce for ${gate.domain} (schema 2).`, 409)
    }
    return { domain: gate.domain, ctx }
  }
  const rows = await env.DB.prepare(
    `SELECT DISTINCT s.domain
     FROM world_commerce_stores s
     JOIN world_founders wf ON LOWER(wf.domain) = LOWER(s.domain)
     WHERE LOWER(wf.founder_email) = ? OR LOWER(wf.account_holder_email) = ?
     ORDER BY s.domain`,
  ).bind(me, me).all().catch(() => ({ results: [] }))
  for (const row of rows.results || []) {
    const ctx = await commerceContext(env, row.domain)
    if (ctx.error) continue
    if (await hasContactsTable(ctx)) return { domain: row.domain, ctx }
  }
  return null
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

export async function listWorldContacts(env, who, { world = null, label = null, limit = 50, offset = 0, createdFrom = null, createdTo = null } = {}) {
  const fromDay = str(createdFrom)
  const toDay = str(createdTo)
  if (fromDay && !DAY_RE.test(fromDay)) throw statusError(`Not a date: ${fromDay}`, 400)
  if (toDay && !DAY_RE.test(toDay)) throw statusError(`Not a date: ${toDay}`, 400)
  const store = await resolveWorldContactsStore(env, who, world)
  if (!store) return null
  const where = []
  const params = []
  const lbl = str(label)
  if (lbl) {
    where.push(`EXISTS (SELECT 1 FROM json_each(contacts.labels) WHERE LOWER(value) = LOWER(?))`)
    params.push(lbl)
  }
  if (fromDay) {
    where.push(`substr(created_at, 1, 10) >= ?`)
    params.push(fromDay)
  }
  if (toDay) {
    where.push(`substr(created_at, 1, 10) <= ?`)
    params.push(toDay)
  }
  const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : ''
  const orderSql = fromDay || toDay ? 'created_at DESC, full_name COLLATE NOCASE, id' : 'full_name COLLATE NOCASE, id'
  const lim = Math.min(Math.max(Number(limit) || 50, 1), 200)
  const off = Math.max(Number(offset) || 0, 0)
  const countRows = await commerceQuery(store.ctx, `SELECT COUNT(*) AS n FROM contacts${whereSql}`, params)
  const total = Number(countRows[0]?.n || 0)
  const rows = await commerceQuery(store.ctx, `SELECT * FROM contacts${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`, [...params, lim, off])
  return { world: store.domain, contacts: rows.map(leanWorldContact), total }
}

// SQLite LIKE is ASCII-case-insensitive; include case variants so Norwegian/Unicode letters
// (e.g. æ/ø/å) match regardless of capitalisation.
function likeVariants(q) {
  const s = str(q)
  const lower = s.toLowerCase()
  const upper = s.toUpperCase()
  const cap = lower ? lower[0].toUpperCase() + lower.slice(1) : ''
  return [...new Set([s, lower, upper, cap].filter(Boolean))].map((v) => `%${v}%`)
}

export async function searchWorldContacts(env, who, { world = null, query, limit = 20 } = {}) {
  const q = str(query)
  if (!q) throw statusError('query is required', 400)
  const store = await resolveWorldContactsStore(env, who, world)
  if (!store) return null
  const fields = ['full_name', 'first_name', 'last_name', 'nickname', 'email', 'emails', 'phones', 'labels', 'organization', 'addresses']
  const patterns = likeVariants(q)
  const clauses = []
  const params = []
  for (const f of fields) {
    for (const p of patterns) {
      clauses.push(`${f} LIKE ?`)
      params.push(p)
    }
  }
  const whereSql = ` WHERE (${clauses.join(' OR ')})`
  const lim = Math.min(Math.max(Number(limit) || 20, 1), 200)
  const countRows = await commerceQuery(store.ctx, `SELECT COUNT(*) AS n FROM contacts${whereSql}`, params)
  const total = Number(countRows[0]?.n || 0)
  const rows = await commerceQuery(store.ctx, `SELECT * FROM contacts${whereSql} ORDER BY full_name COLLATE NOCASE, id LIMIT ?`, [...params, lim])
  return { world: store.domain, contacts: rows.map(leanWorldContact), total }
}

export async function createWorldContact(env, who, { world = null, name, email, phone, company, job_title, labels, notes } = {}) {
  const cleanName = str(name)
  const cleanEmail = str(email).toLowerCase()
  const cleanPhone = str(phone)
  if (!cleanName || !cleanEmail || !cleanPhone) {
    throw statusError('create_contact requires name, email, and phone', 400)
  }
  const store = await resolveWorldContactsStore(env, who, world)
  if (!store) return null
  // Duplicate check: exact normalized e-mail, or last 8 digits of phone.
  const byEmail = await commerceQuery(store.ctx, `SELECT id, full_name FROM contacts WHERE LOWER(email) = ? LIMIT 1`, [cleanEmail])
  if (byEmail.length) {
    return {
      success: false,
      duplicate: true,
      world: store.domain,
      contactId: String(byEmail[0].id),
      message: `A contact with e-mail ${cleanEmail} already exists (${byEmail[0].full_name || byEmail[0].id}) in ${store.domain}.`,
    }
  }
  const digits = cleanPhone.replace(/\D/g, '')
  const tail = digits.length >= 8 ? digits.slice(-8) : ''
  if (tail) {
    const byPhone = await commerceQuery(
      store.ctx,
      `SELECT id, full_name, phones FROM contacts WHERE REPLACE(REPLACE(REPLACE(REPLACE(phones, ' ', ''), '-', ''), '+', ''), '(', '') LIKE ? LIMIT 20`,
      [`%${tail}%`],
    )
    const dup = byPhone.find((r) => parseArr(r.phones).some((p) => str(p && p.value).replace(/\D/g, '').endsWith(tail)))
    if (dup) {
      return {
        success: false,
        duplicate: true,
        world: store.domain,
        contactId: String(dup.id),
        message: `A contact with phone ${cleanPhone} already exists (${dup.full_name || dup.id}) in ${store.domain}.`,
      }
    }
  }
  const labelList = Array.isArray(labels)
    ? labels.map((l) => str(l).replace(/^#/, '')).filter(Boolean)
    : str(labels)
      ? str(labels).split(',').map((l) => l.trim().replace(/^#/, '')).filter(Boolean)
      : []
  const parts = cleanName.split(/\s+/)
  const now = nowIso()
  const id = uuid()
  const row = {
    id,
    email: cleanEmail,
    full_name: cleanName,
    first_name: parts[0] || '',
    middle_name: '',
    last_name: parts.slice(1).join(' '),
    nickname: '',
    birthday: '',
    notes: str(notes),
    photo: '',
    labels: [...new Set(labelList)],
    emails: [{ label: 'Other', value: cleanEmail }],
    phones: [{ label: 'Mobile', value: cleanPhone }],
    addresses: [],
    websites: [],
    organization: { name: str(company), title: str(job_title), department: '' },
    source: 'mcp',
    created_at: now,
    updated_at: now,
  }
  await upsertRows(store.ctx, [row])
  return { success: true, world: store.domain, contactId: id, name: cleanName, email: cleanEmail, phone: cleanPhone }
}

export async function mutateWorldContactLabels(env, who, { world = null, action, contactId, contactIds, label, labels, fromLabel, toLabel } = {}) {
  const store = await resolveWorldContactsStore(env, who, world)
  if (!store) return null
  return await applyWorldContactLabels(store.ctx, store.domain, { action, contactId, contactIds, label, labels, fromLabel, toLabel })
}
