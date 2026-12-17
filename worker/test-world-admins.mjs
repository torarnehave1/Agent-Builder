// Tests for world-admins.js: delegated World admins stored in the founder's OWN Cloudflare D1
// (world-commerce-<stem>), integrated with mayHoldContacts and /world-admins HTTP routes.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mayHoldContacts } from './world-contacts.js'
import { listWorldAdmins, upsertWorldAdmin, removeWorldAdmin, isDelegatedWorldAdmin, handleWorldAdmins } from './world-admins.js'

function d1() {
  const db = new DatabaseSync(':memory:')
  const prep = (sql, args) => {
    const order = []
    const plain = sql.replace(/\?(\d+)/g, (_, n) => { order.push(Number(n) - 1); return '?' })
    const vals = order.length ? order.map((i) => args[i]) : args
    return { st: db.prepare(plain), vals: vals.map((v) => (v === undefined ? null : v)) }
  }
  return {
    raw: db,
    prepare(sql) {
      let args = []
      const api = {
        bind(...a) { args = a; return api },
        async run() { const { st, vals } = prep(sql, args); st.run(...vals); return { success: true } },
        async first() { const { st, vals } = prep(sql, args); return st.get(...vals) ?? null },
        async all() { const { st, vals } = prep(sql, args); return { results: st.all(...vals) } },
      }
      return api
    },
  }
}

// Platform DB (vegvisr_org): holds only world_founders + system_owners
const platformDb = d1()
platformDb.raw.exec(`
  CREATE TABLE world_founders (domain TEXT, founder_email TEXT, account_holder_email TEXT, created_at TEXT DEFAULT '2026-10-01');
  CREATE TABLE system_owners (email TEXT);
  INSERT INTO world_founders (domain, founder_email, account_holder_email) VALUES ('sodesign.no', 'stine@sodesign.no', 'stine@sodesign.no');
  INSERT INTO system_owners (email) VALUES ('torarnehave@gmail.com');
`)

// Founder's OWN Cloudflare D1 (world-commerce-sodesign)
const founderStoreDb = new DatabaseSync(':memory:')
const fakeCtx = { domain: 'sodesign.no', founderEmail: 'stine@sodesign.no', account: 'cf-stine', dbId: 'd1-stine', token: 'tok' }
const fakeQuery = async (_ctx, sql, params = []) => {
  const st = founderStoreDb.prepare(sql)
  if (/^\s*SELECT/i.test(sql)) return st.all(...params)
  st.run(...params)
  return []
}
const deps = {
  contextFor: async (_env, domain) => (domain === 'sodesign.no' ? fakeCtx : { error: 'no store', status: 404 }),
  query: fakeQuery,
}
const env = { DB: platformDb }

// 1. Before adding Maiken: Stine (founder) and Tor Arne (system owner) pass; Maiken & random Superadmin fail
assert.equal((await mayHoldContacts(env, { email: 'stine@sodesign.no' }, 'sodesign.no', deps)).ok, true)
assert.equal((await mayHoldContacts(env, { email: 'torarnehave@gmail.com' }, 'sodesign.no', deps)).ok, true)
assert.equal((await mayHoldContacts(env, { email: 'maiken@example.com' }, 'sodesign.no', deps)).ok, false)
assert.equal((await mayHoldContacts(env, { email: 'other-superadmin@example.com', role: 'Superadmin' }, 'sodesign.no', deps)).ok, false)

// 2. Stine adds Maiken to her OWN Cloudflare D1 (`world_admins`)
const added = await upsertWorldAdmin(fakeCtx, { email: 'Maiken@Example.com', name: 'Maiken Sneegge', role: 'admin', addedBy: 'stine@sodesign.no' }, fakeQuery)
assert.equal(added.email, 'maiken@example.com')
assert.equal(added.role, 'admin')
assert.equal((await isDelegatedWorldAdmin(env, 'sodesign.no', 'maiken@example.com', deps)).isAdmin, true)

// Now Maiken passes mayHoldContacts (products, contacts, payments, reports, admin UI)!
const gate = await mayHoldContacts(env, { email: 'maiken@example.com' }, 'sodesign.no', deps)
assert.equal(gate.ok, true)
assert.equal(gate.delegatedRole, 'admin')

// 3. HTTP routes: delegated admin can GET /world-admins (canManage: false), but CANNOT add/remove other admins (403)
const cors = { 'Content-Type': 'application/json' }
const makeCaller = (email) => async () => ({ authenticated: true, email, role: 'User' })
const getRes = await handleWorldAdmins(
  new Request('https://agent.vegvisr.org/world-admins?world=sodesign.no'),
  env,
  new URL('https://agent.vegvisr.org/world-admins?world=sodesign.no'),
  cors,
  makeCaller('maiken@example.com'),
  { ...deps, mayHold: (e, w, d) => mayHoldContacts(e, w, d, deps) },
)
assert.equal(getRes.status, 200)
const getData = await getRes.json()
assert.equal(getData.canManage, false)
assert.equal(getData.admins.length, 1)

const postForbidden = await handleWorldAdmins(
  new Request('https://agent.vegvisr.org/world-admins', { method: 'POST', body: JSON.stringify({ world: 'sodesign.no', email: 'hacker@example.com' }) }),
  env,
  new URL('https://agent.vegvisr.org/world-admins'),
  cors,
  makeCaller('maiken@example.com'),
  { ...deps, mayHold: (e, w, d) => mayHoldContacts(e, w, d, deps) },
)
assert.equal(postForbidden.status, 403, 'delegated admin cannot add other admins')

// 4. Founder removes Maiken → access immediately revoked
const removed = await removeWorldAdmin(fakeCtx, 'maiken@example.com', fakeQuery)
assert.equal(removed.removed, true)
assert.equal((await listWorldAdmins(fakeCtx, fakeQuery)).length, 0)
assert.equal((await mayHoldContacts(env, { email: 'maiken@example.com' }, 'sodesign.no', deps)).ok, false)

console.log('test-world-admins: all passed')
