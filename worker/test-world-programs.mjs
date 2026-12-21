import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { handleWorldCustomer } from './world-customer.js'

// Set up in-memory platform DB (world_commerce_stores, world_founders, config)
const platformSqlite = new DatabaseSync(':memory:')
platformSqlite.exec(`
  CREATE TABLE world_commerce_stores (domain TEXT PRIMARY KEY, cf_account_id TEXT, d1_database_id TEXT);
  CREATE TABLE world_founders (domain TEXT, founder_email TEXT, account_holder_email TEXT, created_at TEXT);
  CREATE TABLE config (email TEXT PRIMARY KEY, cf_account_id TEXT, cf_api_token TEXT);
`)
platformSqlite.prepare('INSERT INTO world_commerce_stores VALUES (?, ?, ?)').run('vegr.ai', 'acct-vegr', 'db-vegr')
platformSqlite.prepare('INSERT INTO world_founders VALUES (?, ?, ?, ?)').run('vegr.ai', 'post@vegr.ai', 'torarnehave@gmail.com', '2026-12-01')
platformSqlite.prepare('INSERT INTO config VALUES (?, ?, ?)').run('post@vegr.ai', 'acct-vegr', 'cf-tok-vegr')

const platformDb = {
  prepare(sql) {
    let bound = []
    const s = {
      bind(...args) { bound = args; return s },
      async first() { return platformSqlite.prepare(sql).get(...bound) ?? null },
    }
    return s
  },
}

// Set up in-memory World commerce D1 (initially WITHOUT progress table to verify missing-table resilience!)
const worldSqlite = new DatabaseSync(':memory:')
worldSqlite.exec(`
  CREATE TABLE products (sku TEXT PRIMARY KEY, type TEXT, name TEXT, family TEXT, graph_id TEXT, sales_graph_id TEXT, status TEXT);
  CREATE TABLE grants (id TEXT PRIMARY KEY, email TEXT, product_ref TEXT, kind TEXT, source TEXT, source_ref TEXT, starts_at TEXT, ends_at TEXT, revoked_at TEXT);
  CREATE TABLE program_courses (program_sku TEXT, course_sku TEXT, sort_order INTEGER, section TEXT, PRIMARY KEY (program_sku, course_sku));
`)
worldSqlite.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?)').run('VEG-PRO-0001', 'PRO', 'Program A', 'Test', 'g-prog-a-delivery', null, 'active')
worldSqlite.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?)').run('VEG-PRO-0002', 'PRO', 'Program B', 'Test', 'g-prog-b-delivery', null, 'active')
worldSqlite.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?)').run('VEG-KUR-0001', 'KUR', 'Course 1 Shared', 'Test', 'g-kur-1', null, 'active')
worldSqlite.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?)').run('VEG-KUR-0002', 'KUR', 'Course 2 ProgA Only', 'Test', 'g-kur-2', null, 'active')
worldSqlite.prepare('INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?)').run('VEG-KUR-0003', 'KUR', 'Course 3 Shared', 'Test', 'g-kur-3', null, 'active')

worldSqlite.prepare('INSERT INTO program_courses VALUES (?, ?, ?, ?)').run('VEG-PRO-0001', 'VEG-KUR-0001', 10, 'Core')
worldSqlite.prepare('INSERT INTO program_courses VALUES (?, ?, ?, ?)').run('VEG-PRO-0001', 'VEG-KUR-0002', 20, 'Testing')
worldSqlite.prepare('INSERT INTO program_courses VALUES (?, ?, ?, ?)').run('VEG-PRO-0001', 'VEG-KUR-0003', 30, 'Commerce')
worldSqlite.prepare('INSERT INTO program_courses VALUES (?, ?, ?, ?)').run('VEG-PRO-0002', 'VEG-KUR-0001', 10, 'Core')
worldSqlite.prepare('INSERT INTO program_courses VALUES (?, ?, ?, ?)').run('VEG-PRO-0002', 'VEG-KUR-0003', 20, 'Commerce')

worldSqlite.prepare('INSERT INTO grants VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('g1', 'alice@example.com', 'VEG-PRO-0001', 'program', 'stripe', 'pi_1', '2026-01-01T00:00:00Z', null, null)
worldSqlite.prepare('INSERT INTO grants VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run('g2', 'bob@example.com', 'VEG-PRO-0002', 'program', 'stripe', 'pi_2', '2026-01-01T00:00:00Z', null, null)

const GRAPHS = {
  'g-prog-a-delivery': { metadata: { title: 'Program A Delivery' }, nodes: [{ id: 'delivery', label: 'Welcome', type: 'fulltext', info: 'Welcome to Program A' }] },
  'g-kur-1': {
    metadata: { title: 'Course 1 Shared' },
    nodes: [
      { id: 'produkt', type: 'fulltext', metadata: { product: { kind: 'course', lessons: 1, level: 'beginner' } } },
      { id: 'l01', label: 'Step 1 of 1 – Intro', type: 'kurs-steg', visible: true, info: 'Intro text', metadata: { lesson: { order: 1, type: 'text', title: 'Intro' } } },
    ],
  },
  'g-kur-2': {
    metadata: { title: 'Course 2 ProgA Only' },
    nodes: [
      { id: 'produkt', type: 'fulltext', metadata: { product: { kind: 'course', lessons: 2, level: 'intermediate' } } },
      { id: 'l01-bottom-up', label: 'Step 1 of 2 – Bottom-Up', type: 'kurs-steg', visible: true, info: 'Full step 1', metadata: { lesson: { order: 1, type: 'text', title: 'Bottom-Up' } } },
      { id: 'l02-hud', label: 'Step 2 of 2 – HUD', type: 'kurs-steg', visible: true, info: 'Full step 2', metadata: { lesson: { order: 2, type: 'text', title: 'HUD' } } },
    ],
  },
  'g-kur-3': {
    metadata: { title: 'Course 3 Shared' },
    nodes: [
      { id: 'produkt', type: 'fulltext', metadata: { product: { kind: 'course', lessons: 1, level: 'beginner' } } },
      { id: 'l01', label: 'Step 1 of 1 – Portal', type: 'kurs-steg', visible: true, info: 'Portal text', metadata: { lesson: { order: 1, type: 'text', title: 'Portal' } } },
    ],
  },
}

const env = {
  DB: platformDb,
  KG_WORKER: {
    async fetch(url) {
      const u = new URL(url)
      const id = u.searchParams.get('id')
      if (!GRAPHS[id]) return new Response('not found', { status: 404 })
      return new Response(JSON.stringify(GRAPHS[id]), { status: 200 })
    },
  },
}

const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = String(typeof input === 'string' ? input : input.url)
  if (url.includes('/d1/database/db-vegr/query')) {
    const body = JSON.parse(init.body)
    const sql = body.sql
    const params = body.params || []
    try {
      const trimmed = sql.trim().toUpperCase()
      if (trimmed.startsWith('SELECT')) {
        const results = worldSqlite.prepare(sql).all(...params)
        return new Response(JSON.stringify({ success: true, result: [{ results }] }), { status: 200 })
      } else {
        worldSqlite.prepare(sql).run(...params)
        return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 })
      }
    } catch (err) {
      return new Response(JSON.stringify({ success: false, errors: [{ message: err.message }] }), { status: 400 })
    }
  }
  return realFetch(input, init)
}

const callerFor = (email) => async () => (email ? { authenticated: true, email } : null)

async function call(path, email, opts = {}) {
  const url = new URL(`https://agent.vegvisr.org${path}`)
  const req = new Request(url.toString(), opts)
  const res = await handleWorldCustomer(req, env, url, {}, callerFor(email))
  return { status: res.status, body: await res.json() }
}

try {
  // 1. Unauthenticated -> 401
  const r401 = await call('/world-customer/me?world=vegr.ai', null)
  assert.equal(r401.status, 401)

  // 2. Alice (Program A) -> 200 even before progress table exists! Sees Program A with 3 ordered courses, excludes placeholder container graph
  const aliceMe = await call('/world-customer/me?world=vegr.ai', 'alice@example.com')
  assert.equal(aliceMe.status, 200)
  assert.equal(aliceMe.body.programs.length, 1)
  assert.equal(aliceMe.body.programs[0].sku, 'VEG-PRO-0001')
  assert.deepEqual(aliceMe.body.programs[0].courses.map((c) => c.sku), ['VEG-KUR-0001', 'VEG-KUR-0002', 'VEG-KUR-0003'])
  assert.equal(aliceMe.body.programs[0].totalLessons, 4)
  assert.equal(aliceMe.body.products.length, 3)
  assert.ok(!aliceMe.body.products.some((p) => p.graphId === 'g-prog-a-delivery'), 'Program delivery placeholder should not appear as a course card')

  // 3. Alice can open Course 2 (unlocked via Program A) and mark a step done (auto-creates progress table!)
  const aliceKur2 = await call('/world-customer/course?world=vegr.ai&graphId=g-kur-2', 'alice@example.com')
  assert.equal(aliceKur2.status, 200)
  assert.equal(aliceKur2.body.steps.length, 2)
  assert.equal(aliceKur2.body.done, 0)

  const markDone = await call('/world-customer/progress', 'alice@example.com', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ world: 'vegr.ai', graphId: 'g-kur-2', lesson: 'l01-bottom-up', done: true }),
  })
  assert.equal(markDone.status, 200)

  const aliceMe2 = await call('/world-customer/me?world=vegr.ai', 'alice@example.com')
  assert.equal(aliceMe2.body.programs[0].doneLessons, 1)

  // 4. Bob (Program B) sees ONLY Program B (Courses 1 & 3) and gets 403 on Course 2!
  const bobMe = await call('/world-customer/me?world=vegr.ai', 'bob@example.com')
  assert.equal(bobMe.status, 200)
  assert.equal(bobMe.body.programs.length, 1)
  assert.equal(bobMe.body.programs[0].sku, 'VEG-PRO-0002')
  assert.deepEqual(bobMe.body.programs[0].courses.map((c) => c.sku), ['VEG-KUR-0001', 'VEG-KUR-0003'])

  const bobKur2 = await call('/world-customer/course?world=vegr.ai&graphId=g-kur-2', 'bob@example.com')
  assert.equal(bobKur2.status, 403)

  console.log('test-world-programs: all passed')
} finally {
  globalThis.fetch = realFetch
}
