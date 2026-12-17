// world-admins.js — delegated World admin rights stored inside the World founder's OWN Cloudflare D1
// database (e.g. world-commerce-sodesign), alongside products, orders, grants and contacts.
//
// Why here (not in platform vegvisr_org):
//   - vegvisr_org.world_founders holds only the bootstrap pointer (domain → founder_email,
//     account_holder_email, cf_account_id, d1_database_id).
//   - Who the founder delegates day-to-day World Admin access to (e.g. Maiken Sneegge on sodesign.no)
//     lives in the founder's own Cloudflare D1 (`world_admins`), so the founder owns and controls
//     access to their own shop/contacts/reports directly.
//
// Who may list: any World admin (founder, account holder, system owner, or active delegated admin).
// Who may add / update / remove: ONLY the World's founder, account holder, or system owner.
import { commerceContext, commerceQuery } from './world-customer.js'

const VALID_ROLES = new Set(['admin', 'editor', 'viewer'])
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function ensureWorldAdminsTable(ctx, queryFn = commerceQuery) {
  await queryFn(
    ctx,
    `CREATE TABLE IF NOT EXISTS world_admins (
      email TEXT PRIMARY KEY,
      name TEXT,
      role TEXT NOT NULL DEFAULT 'admin',
      added_by TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    [],
  )
}

/**
 * Check whether `email` is an active delegated admin in `domain`'s own Cloudflare D1.
 * Fails closed (returns { isAdmin: false }) if the store or table does not exist yet.
 */
export async function isDelegatedWorldAdmin(env, domain, email, deps = {}) {
  const me = String(email || '').trim().toLowerCase()
  if (!me || !domain) return { isAdmin: false }
  const contextFor = deps.contextFor || commerceContext
  const queryFn = deps.query || commerceQuery
  try {
    const ctx = await contextFor(env, domain)
    if (!ctx || ctx.error) return { isAdmin: false }
    const rows = await queryFn(
      ctx,
      'SELECT email, role, name FROM world_admins WHERE LOWER(email) = ? AND active = 1 LIMIT 1',
      [me],
    )
    const row = Array.isArray(rows) ? rows[0] : null
    if (!row) return { isAdmin: false }
    return { isAdmin: true, role: row.role || 'admin', name: row.name || null }
  } catch (e) {
    // Missing table on a fresh commerce DB is expected until the first admin is added.
    const msg = String(e?.message || e || '')
    if (!/no such table/i.test(msg)) console.error('[world-admins] lookup failed', domain, msg)
    return { isAdmin: false }
  }
}

export async function listWorldAdmins(ctx, queryFn = commerceQuery) {
  await ensureWorldAdminsTable(ctx, queryFn)
  const rows = await queryFn(
    ctx,
    'SELECT email, name, role, added_by, active, created_at, updated_at FROM world_admins WHERE active = 1 ORDER BY created_at ASC, email ASC',
    [],
  )
  return (rows || []).map((r) => ({
    email: String(r.email || '').toLowerCase(),
    name: r.name || null,
    role: r.role || 'admin',
    addedBy: r.added_by || null,
    createdAt: r.created_at || null,
    updatedAt: r.updated_at || null,
  }))
}

export async function upsertWorldAdmin(ctx, { email, name = null, role = 'admin', addedBy = null }, queryFn = commerceQuery) {
  const cleanEmail = String(email || '').trim().toLowerCase()
  if (!EMAIL_RE.test(cleanEmail)) throw new Error('Valid email is required.')
  const cleanRole = VALID_ROLES.has(String(role || '').toLowerCase()) ? String(role).toLowerCase() : 'admin'
  const cleanName = name != null && String(name).trim() ? String(name).trim() : null
  const actor = addedBy ? String(addedBy).trim().toLowerCase() : null

  await ensureWorldAdminsTable(ctx, queryFn)
  await queryFn(
    ctx,
    `INSERT INTO world_admins (email, name, role, added_by, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, datetime('now'), datetime('now'))
     ON CONFLICT(email) DO UPDATE SET
       name = COALESCE(excluded.name, world_admins.name),
       role = excluded.role,
       added_by = excluded.added_by,
       active = 1,
       updated_at = datetime('now')`,
    [cleanEmail, cleanName, cleanRole, actor],
  )
  return { email: cleanEmail, name: cleanName, role: cleanRole, addedBy: actor, active: true }
}

export async function removeWorldAdmin(ctx, email, queryFn = commerceQuery) {
  const cleanEmail = String(email || '').trim().toLowerCase()
  if (!cleanEmail) throw new Error('email is required.')
  await ensureWorldAdminsTable(ctx, queryFn)
  const existing = await queryFn(ctx, 'SELECT email FROM world_admins WHERE LOWER(email) = ? AND active = 1 LIMIT 1', [cleanEmail])
  if (!existing?.length) return { removed: false, email: cleanEmail }
  await queryFn(ctx, "UPDATE world_admins SET active = 0, updated_at = datetime('now') WHERE LOWER(email) = ?", [cleanEmail])
  return { removed: true, email: cleanEmail }
}

/** Check if caller is the World's founder, account holder, or platform system owner (may manage admins). */
async function isPrimaryOwner(env, email, domain) {
  const d = String(domain || '').trim().toLowerCase()
  const me = String(email || '').trim().toLowerCase()
  if (!d || !me) return false
  const wf = await env.DB.prepare('SELECT founder_email, account_holder_email FROM world_founders WHERE LOWER(domain) = ? ORDER BY created_at LIMIT 1').bind(d).first().catch(() => null)
  if (!wf) return false
  if ([wf.founder_email, wf.account_holder_email].some((e) => e && String(e).toLowerCase() === me)) return true
  return Boolean(await env.DB.prepare('SELECT 1 AS ok FROM system_owners WHERE LOWER(email) = ? LIMIT 1').bind(me).first().catch(() => null))
}

/**
 * HTTP handler for /world-admins:
 *   GET    /world-admins?world=<domain>
 *   POST   /world-admins                { world, email, name?, role? }
 *   DELETE /world-admins?world=<domain>&email=<email>
 */
export async function handleWorldAdmins(request, env, url, corsHeaders, resolveCaller, deps = {}) {
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: corsHeaders })
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {}
  const caller = body.authToken
    ? await resolveCaller(request, env, body.authToken)
    : await resolveCaller(request, env)
  if (!caller?.authenticated || !caller.email) return json({ error: 'Unauthorized' }, 401)

  const world = String(url.searchParams.get('world') || body.world || '').trim().toLowerCase()
  if (!world) return json({ error: 'world is required, e.g. sodesign.no' }, 400)

  const mayHold = deps.mayHold
  const contextFor = deps.contextFor || commerceContext
  const queryFn = deps.query || commerceQuery

  if (request.method === 'GET') {
    const gate = await mayHold(env, { email: caller.email, role: caller.role || '' }, world)
    if (!gate.ok) return json({ error: gate.error }, gate.status)
    const ctx = await contextFor(env, gate.domain)
    if (ctx.error) return json({ error: ctx.error }, ctx.status || 500)
    const admins = await listWorldAdmins(ctx, queryFn)
    const canManage = await isPrimaryOwner(env, caller.email, gate.domain)
    return json({ domain: gate.domain, founderEmail: gate.founderEmail, canManage, admins })
  }

  // Only founder, account holder, or system owner may add/remove delegated admins
  const allowed = await isPrimaryOwner(env, caller.email, world)
  if (!allowed) {
    return json({ error: `Only ${world}'s founder, account holder, or system owner may manage admins.` }, 403)
  }
  const ctx = await contextFor(env, world)
  if (ctx.error) return json({ error: ctx.error }, ctx.status || 500)

  if (request.method === 'POST') {
    try {
      const admin = await upsertWorldAdmin(ctx, {
        email: body.email,
        name: body.name,
        role: body.role || 'admin',
        addedBy: caller.email,
      }, queryFn)
      const admins = await listWorldAdmins(ctx, queryFn)
      return json({ ok: true, domain: world, admin, admins })
    } catch (err) {
      return json({ error: err?.message || String(err) }, 400)
    }
  }

  if (request.method === 'DELETE') {
    const email = url.searchParams.get('email') || ''
    try {
      const result = await removeWorldAdmin(ctx, email, queryFn)
      const admins = await listWorldAdmins(ctx, queryFn)
      return json({ ok: true, domain: world, ...result, admins })
    } catch (err) {
      return json({ error: err?.message || String(err) }, 400)
    }
  }

  return json({ error: 'Method not allowed' }, 405)
}
