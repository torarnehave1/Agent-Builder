// Founder sign-in check (2026-12-04). A World was registered with a founder account the person could
// never sign in to: SMS login finds the account by PHONE, the phone sat on another account, and the
// MCP server refused him as "not a member" of his own World. register_world_founder now refuses an
// account nobody can sign in to, lists look-alike accounts, and writes only after the sign-in account
// is named back with the signin_check code. compose_world_mcp_setup_email names that account.
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { DatabaseSync } from 'node:sqlite'

const dir = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'founder-signin-'))
for (const f of fs.readdirSync(dir)) if (f.endsWith('.js')) fs.copyFileSync(path.join(dir, f), path.join(tmp, f))
fs.cpSync(path.join(dir, 'templates'), path.join(tmp, 'templates'), { recursive: true })
const { executeTool } = await import(path.join(tmp, 'tool-executors.js'))

let failures = 0
const check = (name, cond, detail) => { if (cond) console.log(`ok    ${name}`); else { failures++; console.error(`FAIL  ${name}\n      ${detail}`) } }

function makeEnv() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE world_founders (
      id TEXT PRIMARY KEY, founder_email TEXT NOT NULL, world_name TEXT, domain TEXT NOT NULL,
      cf_account_id TEXT, meta_area_tag TEXT, account_holder_email TEXT, notes TEXT,
      created_at TEXT DEFAULT (datetime('now')), hosting_model TEXT,
      founder_role TEXT DEFAULT 'World Founder', status TEXT DEFAULT 'active');
    CREATE TABLE domains (id TEXT PRIMARY KEY, domain TEXT, cf_account_id TEXT, hosting_model TEXT, kind TEXT, status TEXT);
    CREATE TABLE config (user_id TEXT, email TEXT, Role TEXT, phone TEXT, phone_verified_at TEXT, display_name TEXT, cf_account_id TEXT, group_tags TEXT);
  `)
  const user = (email, phone, verified, name, tags = null) =>
    db.prepare('INSERT INTO config (user_id, email, Role, phone, phone_verified_at, display_name, group_tags) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(email, email, 'Subscriber', phone, verified ? '2026-11-01' : null, name, tags)
  // The vitalinnsikt.no shape, with placeholder identities: the World's own address (no phone),
  // the person's real sign-in account (verified phone), and a typo account.
  user('ola@acme-world.no', null, false, 'Ola Nordmann')
  user('ola.nordmann@mail.example', '+4791111111', true, 'Ola Nordmann')
  user('ola@acme-woorld.no', null, false, '')
  user('kari@other.example', '+4792222222', false, 'Kari')           // phone never verified
  user('per@one.example', '+4793333333', true, 'Per')                // phone shared ...
  user('per.alt@two.example', '+4793333333', true, 'Per Alt')        // ... with this account
  user('post@acme-world.no', null, false, '')                        // generic local part
  const DB = { prepare(sql) { let a = []; const s = {
    bind(...v) { a = v; return s },
    async first() { return db.prepare(sql).get(...a) ?? null },
    async all() { return { results: db.prepare(sql).all(...a) } },
    async run() { db.prepare(sql).run(...a); return { success: true } },
  }; return s } }
  return { db, env: { DB } }
}
const AUTH = { userId: 'owner', authContext: { role: 'Superadmin', email: 'owner@example.com' } }
const founders = (db, d) => db.prepare('SELECT founder_email, account_holder_email FROM world_founders WHERE domain = ?').all(d)
const BASE = { ...AUTH, domain: 'acme-world.no', hosting_model: 'central' }

// 1. The account the World was registered with has no phone: refused, look-alike with a phone listed.
{
  const { db, env } = makeEnv()
  const r = await executeTool('register_world_founder', { ...BASE, founder_email: 'ola@acme-world.no' }, env)
  check('an account with no phone is refused', r.success === false && r.signin_check_failed === true, JSON.stringify(r).slice(0, 300))
  check('nothing is written', founders(db, 'acme-world.no').length === 0, JSON.stringify(founders(db, 'acme-world.no')))
  check('the account the person signs in to is listed', /ola\.nordmann@mail\.example/.test(r.error) && /same name/.test(r.error), r.error)
  check('the typo account is listed by email', /ola@acme-woorld\.no/.test(r.error), r.error)
  check('phone numbers are masked', !/91111111/.test(JSON.stringify(r)) && /••••1111/.test(r.error), r.error)
  check('generic post@ is not matched as the same person', !/post@acme-world\.no/.test(r.error), r.error)
  check('it says to register the sign-in account instead', /register THAT account as founder_email/.test(r.error), r.error)
}

// 2. The sign-in account: first call asks, writes nothing; only a named account + code writes.
{
  const { db, env } = makeEnv()
  const args = { ...BASE, founder_email: 'ola.nordmann@mail.example', account_holder_email: 'ola@acme-world.no' }
  const r1 = await executeTool('register_world_founder', args, env)
  check('first call asks for confirmation', r1.success === false && r1.needs_signin_confirmation === true && /^[0-9a-f]{8}$/.test(r1.signin_check || ''), JSON.stringify(r1).slice(0, 300))
  check('the question names the sign-in account and the World', /will sign in with their mobile number \(••••1111\), which puts them in account ola\.nordmann@mail\.example\. That account will be founder of acme-world\.no/.test(r1.message), r1.message)
  check('look-alikes are shown before the yes', /ola@acme-world\.no/.test(r1.message), r1.message)
  check('nothing written on the first call', founders(db, 'acme-world.no').length === 0, '')
  const r2 = await executeTool('register_world_founder', { ...args, confirm_signin_account: 'ola.nordmann@mail.example' }, env)
  check('a named account without the code is not enough', r2.needs_signin_confirmation === true && founders(db, 'acme-world.no').length === 0, JSON.stringify(r2).slice(0, 200))
  const r3 = await executeTool('register_world_founder', { ...args, confirm_signin_account: 'ola@acme-world.no', signin_check: r1.signin_check }, env)
  check('naming a different account is refused and explained', r3.needs_signin_confirmation === true && /call again with founder_email: ola@acme-world\.no/.test(r3.message), r3.message)
  const r4 = await executeTool('register_world_founder', { ...args, confirm_signin_account: 'ola.nordmann@mail.example', signin_check: r1.signin_check }, env)
  const rows = founders(db, 'acme-world.no')
  check('the confirmed call writes the row', r4.success === true && rows.length === 1, JSON.stringify(r4).slice(0, 200))
  check('founder = sign-in account, holder = Cloudflare account', rows[0]?.founder_email === 'ola.nordmann@mail.example' && rows[0]?.account_holder_email === 'ola@acme-world.no', JSON.stringify(rows))
  // Re-registering the same founder writes no new founder_email, so it is not gated.
  const r5 = await executeTool('register_world_founder', { ...args, world_name: 'Acme' }, env)
  check('re-registering an existing founder is not gated', r5.success === true && !r5.needs_signin_confirmation, JSON.stringify(r5).slice(0, 200))
}

// 3. Unverified phone, and a phone shared by two accounts: refused, no confirmation possible.
{
  const { db, env } = makeEnv()
  const a = await executeTool('register_world_founder', { ...BASE, founder_email: 'kari@other.example' }, env)
  check('an unverified phone is refused', a.signin_check_failed === true && /never been verified/.test(a.error), JSON.stringify(a).slice(0, 200))
  const b = await executeTool('register_world_founder', { ...BASE, founder_email: 'per@one.example', confirm_signin_account: 'per@one.example', signin_check: 'whatever' }, env)
  check('a phone on two accounts is refused even with a confirmation', b.signin_check_failed === true && /also on per\.alt@two\.example/.test(b.error), JSON.stringify(b).slice(0, 300))
  check('nothing written for either', founders(db, 'acme-world.no').length === 0, '')
  const c = await executeTool('register_world_founder', { ...BASE, founder_email: 'nobody@nowhere.example' }, env)
  check('an email with no account is refused', c.signin_check_failed === true && /has no VEGR\.AI account/.test(c.error), JSON.stringify(c).slice(0, 200))
}

// 4. Replacing a founder with an account nobody can sign in to leaves the old row alone.
{
  const { db, env } = makeEnv()
  db.prepare("INSERT INTO world_founders (id, founder_email, domain, account_holder_email, hosting_model) VALUES ('wf1', 'ola.nordmann@mail.example', 'acme-world.no', 'ola@acme-world.no', 'central')").run()
  const r = await executeTool('register_world_founder', { ...BASE, founder_email: 'ola@acme-woorld.no', replace_founder_email: 'ola.nordmann@mail.example' }, env)
  const rows = founders(db, 'acme-world.no')
  check('replacement into a phoneless account is refused', r.signin_check_failed === true, JSON.stringify(r).slice(0, 200))
  check('the old founder row is untouched', rows.length === 1 && rows[0].founder_email === 'ola.nordmann@mail.example', JSON.stringify(rows))
}

// 5. The MCP setup e-mail: to the sign-in account, naming it; refused for anyone the MCP server refuses.
{
  const { db, env } = makeEnv()
  db.prepare("INSERT INTO world_founders (id, founder_email, world_name, domain, meta_area_tag, account_holder_email, hosting_model) VALUES ('wf1', 'ola.nordmann@mail.example', 'Acme', 'acme-world.no', '#ACME', 'ola@acme-world.no', 'own_account')").run()
  const f = await executeTool('compose_world_mcp_setup_email', { ...AUTH, domain: 'acme-world.no' }, env)
  check('founder e-mail composed to the sign-in account', f.success === true && f.to === 'ola.nordmann@mail.example' && f.role === 'founder', JSON.stringify(f).slice(0, 200))
  check('it names the account and the phone', /tar deg inn i kontoen <strong>ola\.nordmann@mail\.example<\/strong>/.test(f.html) && /••••1111/.test(f.html), f.html)
  check('it names the MCP server and the World', /https:\/\/knowledge\.vegvisr\.org\/mcp/.test(f.html) && /grunnlegger i acme-world\.no/.test(f.html) && f.subject === 'Koble Claude til Acme', f.subject)
  check('no placeholder is left', !/\{[a-zA-Z]+\}/.test(f.html + f.subject), f.html)
  check('nothing is sent', /Nothing was sent/.test(f.message), f.message)
  const en = await executeTool('compose_world_mcp_setup_email', { ...AUTH, domain: 'acme-world.no', language: 'en' }, env)
  check('English version', en.success === true && /That puts you in account <strong>ola\.nordmann@mail\.example/.test(en.html), en.html)
  db.prepare("UPDATE config SET group_tags = '#ACME #OTHER' WHERE email = 'per@one.example'").run()
  const m = await executeTool('compose_world_mcp_setup_email', { ...AUTH, domain: 'acme-world.no', email: 'per.alt@two.example' }, env)
  check('a non-member is refused (the MCP server would refuse them)', m.success === false && /neither founder of acme-world\.no nor a member \(no #ACME tag\)/.test(m.error), JSON.stringify(m).slice(0, 200))
  const s = await executeTool('compose_world_mcp_setup_email', { ...AUTH, domain: 'acme-world.no', email: 'per@one.example' }, env)
  check('a member whose phone is shared is refused', s.success === false && /also on per\.alt@two\.example/.test(s.error), JSON.stringify(s).slice(0, 200))
  db.prepare("UPDATE config SET group_tags = '#ACME' WHERE email = 'ola@acme-world.no'").run()
  const p = await executeTool('compose_world_mcp_setup_email', { ...AUTH, domain: 'acme-world.no', email: 'ola@acme-world.no' }, env)
  check('a member account with no phone is refused', p.success === false && /cannot sign in to/.test(p.error), JSON.stringify(p).slice(0, 200))
  const n = await executeTool('compose_world_mcp_setup_email', { userId: 'x', authContext: { role: 'Subscriber' }, domain: 'acme-world.no' }, env)
  check('Superadmin only', n.success === false && /Superadmin role required/.test(n.error), JSON.stringify(n).slice(0, 200))
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n${failures} FAILED` : '\nPASS — a founder must be an account the person can sign in to, confirmed by name; the MCP setup e-mail names that account.')
process.exit(failures ? 1 : 0)
