// World product register (2026-12-14): one fixed product number per item, in the World's own
// customer database; the World code lives in the platform table world_sku_prefixes. Drives the real
// functions and HTTP handler against an in-memory platform D1 and a fake Cloudflare D1 API.
//
// Run:  node worker/test-world-products.mjs   (exit 0 = pass, 1 = fail)

import { DatabaseSync } from 'node:sqlite'
import { parseSku, productRow, setWorldSkuPrefix, worldSkuPrefix, upsertProducts, listProducts, resolveGrantRefs, handleWorldProducts } from './world-products.js'
import { commerceContext } from './world-customer.js'
import { mayHoldContacts } from './world-contacts.js'
import { purchaseRow, importPurchases, purchaseSummary } from './world-purchases.js'

let failures = 0
const check = (name, cond, detail) => {
  if (cond) console.log(`ok    ${name}`)
  else { failures++; console.error(`FAIL  ${name}\n      ${detail}`) }
}
const ACCOUNT = 'acc0000000000000000000000000000a'
const FOUNDER = 'founder@example.com'

const db = new DatabaseSync(':memory:')
db.exec(`
  CREATE TABLE config (user_id TEXT, email TEXT, Role TEXT, cf_account_id TEXT, cf_api_token TEXT);
  CREATE TABLE world_founders (id TEXT, founder_email TEXT, account_holder_email TEXT, hosting_model TEXT, cf_account_id TEXT, domain TEXT, world_name TEXT, created_at TEXT);
  CREATE TABLE world_commerce_stores (domain TEXT PRIMARY KEY, cf_account_id TEXT, d1_database_id TEXT);
  CREATE TABLE system_owners (email TEXT);
`)
db.prepare(`INSERT INTO config VALUES ('f', ?, 'Admin', ?, 'tok')`).run(FOUNDER, ACCOUNT)
db.prepare(`INSERT INTO world_founders VALUES ('wf', ?, null, 'own_account', ?, 'shop.example', 'Shop', '2026-10-15')`).run(FOUNDER, ACCOUNT)
db.prepare(`INSERT INTO world_commerce_stores VALUES ('shop.example', ?, 'cdb')`).run(ACCOUNT)
db.prepare(`INSERT INTO system_owners VALUES ('owner@example.com')`).run()
const DB = { prepare(sql) { let a = []; const st = { bind(...x) { a = x; return st }, async first() { return db.prepare(sql).get(...a) ?? null }, async all() { return { results: db.prepare(sql).all(...a) } }, async run() { db.prepare(sql).run(...a); return { success: true } } }; return st } }

const founderDb = new DatabaseSync(':memory:')
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url)
  const p = url.pathname.replace('/client/v4', '')
  if (p === `/accounts/${ACCOUNT}/d1/database/cdb/query`) {
    const b = JSON.parse(init.body)
    try {
      const st = founderDb.prepare(b.sql)
      const results = /^\s*select/i.test(b.sql) ? st.all(...(b.params || [])) : (st.run(...(b.params || [])), [])
      return new Response(JSON.stringify({ success: true, result: [{ results }] }))
    } catch (e) { return new Response(JSON.stringify({ success: false, errors: [{ message: e.message }] }), { status: 400 }) }
  }
  return new Response(JSON.stringify({ success: false, errors: [{ message: `unexpected ${p}` }] }), { status: 404 })
}
const env = { DB }

// ---- the number ---------------------------------------------------------------------------------
check('a valid number parses into code, type, number', JSON.stringify(parseSku('SOD-OPP-0001')) === JSON.stringify({ sku: 'SOD-OPP-0001', prefix: 'SOD', type: 'OPP', number: '0001' }), JSON.stringify(parseSku('SOD-OPP-0001')))
check('an unknown type is not a number', parseSku('SOD-XYZ-0001') === null, 'parsed')
check('a graph id is not a number', parseSku('8bc7b368-492a-4433-9109-e7ecbef8b437') === null, 'parsed')
check('another World\'s code is refused', /World's code is SOD/.test(productRow({ sku: 'ABC-OPP-0001', name: 'x' }, 'SOD').error || ''), JSON.stringify(productRow({ sku: 'ABC-OPP-0001' }, 'SOD')))
check('a type that disagrees with the number is refused', /type is read from the number/.test(productRow({ sku: 'SOD-OPP-0001', type: 'KUR' }, 'SOD').error || ''), 'accepted')
check('a price must be whole øre', /whole number of øre/.test(productRow({ sku: 'SOD-OPP-0001', prices: [{ label: 'x', amount_minor: 75.5 }] }, 'SOD').error || ''), 'accepted')

// ---- the World code -----------------------------------------------------------------------------
check('a lower-case or too long code is refused', (await setWorldSkuPrefix(env, 'shop.example', 'TOOLONGX')).error, 'accepted')
const set1 = await setWorldSkuPrefix(env, 'shop.example', 'sod', 'u1')
check('the code is set once, upper-cased', set1.prefix === 'SOD' && set1.already === false && (await worldSkuPrefix(env, 'shop.example')) === 'SOD', JSON.stringify(set1))
check('setting the same code again is harmless', (await setWorldSkuPrefix(env, 'shop.example', 'SOD')).already === true, 'not harmless')
check('a World\'s code is never changed', /never changed/.test((await setWorldSkuPrefix(env, 'shop.example', 'XYZ')).error || ''), 'changed')
check('one code belongs to one World', /belongs to shop.example/.test((await setWorldSkuPrefix(env, 'other.example', 'SOD')).error || ''), 'shared')

// ---- the register -------------------------------------------------------------------------------
const ctx = await commerceContext(env, 'shop.example')
check('without a code nothing is written', /no World code/.test((await upsertProducts(ctx, null, [{ sku: 'SOD-OPP-0001', name: 'x' }])).error || ''), 'written')
const first = await upsertProducts(ctx, 'SOD', [
  { sku: 'SOD-MED-0001', name: 'Medlemskap', family: 'Medlemskap', legacy_ids: { kajabi: ['1', '2'], edpay: ['1070'] },
    prices: [{ label: 'Månedlig', amount_minor: 24900, billing: 'monthly', legacy_kajabi_offer: '1' }, { label: 'Halvår', amount_minor: 80400, billing: 'halfyear' }] },
  { sku: 'SOD-OPP-0001', name: 'Genser', family: 'Genser', prices: [{ label: 'Engangskjøp', amount_minor: 7500 }] },
])
check('new items and prices are written', first.created === 2 && first.changed === 0 && first.prices === 3 && first.total === 2, JSON.stringify(first))
const listed = await listProducts(ctx, {})
const med = listed.products.find((p) => p.sku === 'SOD-MED-0001')
check('a new item starts as draft with its type from the number', med.status === 'draft' && med.type === 'MED', JSON.stringify(med))
check('legacy ids come back as an object, prices with the item', med.legacy_ids.edpay[0] === '1070' && med.prices.length === 2 && med.prices[0].active === true, JSON.stringify(med))
check('a new item without a name is refused, and nothing is written', /needs a name/.test((await upsertProducts(ctx, 'SOD', [{ sku: 'SOD-OPP-0002', name: 'B' }, { sku: 'SOD-OPP-0003' }])).error || '') && (await listProducts(ctx, {})).total === 2, 'written')
const second = await upsertProducts(ctx, 'SOD', [{ sku: 'SOD-OPP-0001', status: 'active', graph_id: 'g-genser', prices: [{ label: 'Engangskjøp', amount_minor: 8000 }] }])
const genser = (await listProducts(ctx, { sku: 'SOD-OPP-0001' })).products[0]
check('a change touches only the fields sent', second.changed === 1 && genser.name === 'Genser' && genser.family === 'Genser' && genser.status === 'active' && genser.graph_id === 'g-genser', JSON.stringify(genser))
check('a price is changed by its label, not duplicated', genser.prices.length === 1 && genser.prices[0].amount_minor === 8000, JSON.stringify(genser.prices))
check('a list can be filtered by type', (await listProducts(ctx, { type: 'MED' })).total === 1, 'unfiltered')
check('the same number twice in one call is refused', /appears twice/.test((await upsertProducts(ctx, 'SOD', [{ sku: 'SOD-OPP-0001' }, { sku: 'SOD-OPP-0001' }])).error || ''), 'accepted')

// ---- grants -------------------------------------------------------------------------------------
const owned = await resolveGrantRefs(ctx, ['SOD-OPP-0001', 'SOD-MED-0001', 'old-graph-id'])
check('a number opens its graph; an old graph-id grant still works; a number without a graph opens nothing', owned.has('g-genser') && owned.has('old-graph-id') && owned.size === 2, JSON.stringify([...owned]))

// ---- the purchase list (kjøperliste) -------------------------------------------------------------
check('a purchase needs a known source', /source must be/.test(purchaseRow({ sku: 'SOD-OPP-0001', email: 'a@x.no', source: 'paypal', ref: '1' }).error || ''), 'accepted')
check('a purchase needs an e-mail', /email is missing/.test(purchaseRow({ sku: 'SOD-OPP-0001', email: 'nope', source: 'edpay', ref: '1' }).error || ''), 'accepted')
check('an ISO date is accepted and stored as date time', purchaseRow({ sku: 'sod-opp-0001', email: 'A@X.no', source: 'edpay', ref: '1', purchased_at: '2026-03-01T10:11:12Z' }).purchased_at === '2026-03-01 10:11:12', JSON.stringify(purchaseRow({ sku: 'sod-opp-0001', email: 'A@X.no', source: 'edpay', ref: '1', purchased_at: '2026-03-01T10:11:12Z' })))
const unknownSku = await importPurchases(ctx, [{ sku: 'SOD-HEF-0009', email: 'a@x.no', source: 'edpay', ref: 'c1' }])
check('a number not in the register is refused and no table is made', /not in the product register: SOD-HEF-0009/.test(unknownSku.error || '') && (await purchaseSummary(ctx)).total_rows === 0, JSON.stringify(unknownSku))
const imp = await importPurchases(ctx, [
  { sku: 'SOD-OPP-0001', email: 'A@x.no', source: 'kajabi_stripe', ref: 'ch_1', purchased_at: '2024-01-02', amount_minor: 7500 },
  { sku: 'SOD-OPP-0001', email: 'a@x.no', source: 'kajabi_stripe', ref: 'ch_1', purchased_at: '2024-01-02', amount_minor: 7500 },
  { sku: 'SOD-OPP-0001', email: 'a@x.no', source: 'kajabi_tag', ref: 'Genser', status: 'granted' },
  { sku: 'SOD-OPP-0001', email: 'b@x.no', source: 'edpay', ref: 'e9', amount_minor: 7500, status: 'refunded' },
  { sku: 'SOD-MED-0001', email: 'b@x.no', source: 'edpay', ref: 'e10', amount_minor: 24900 },
])
check('purchases are written; the same row twice in one call counts once', imp.written === 4 && imp.skipped_duplicates === 1 && imp.total_rows === 4 && imp.total_buyers === 2, JSON.stringify(imp))
const again = await importPurchases(ctx, [{ sku: 'SOD-OPP-0001', email: 'a@x.no', source: 'kajabi_stripe', ref: 'ch_1', purchased_at: '2024-01-02', amount_minor: 7000, status: 'refunded' }])
const sum = await purchaseSummary(ctx)
const genserSum = sum.by_sku.find((r) => r.sku === 'SOD-OPP-0001')
check('importing again updates the row instead of adding one', again.total_rows === 4 && genserSum.rows === 3 && genserSum.refunded === 2, JSON.stringify({ again, genserSum }))
check('the summary counts distinct buyers per number, with its name and sources, and no e-mails', genserSum.buyers === 2 && genserSum.name === 'Genser' && /kajabi_tag/.test(genserSum.sources) && !JSON.stringify(sum).includes('@'), JSON.stringify(sum).slice(0, 400))

// ---- HTTP ---------------------------------------------------------------------------------------
const as = (email) => async () => ({ authenticated: true, email })
const call = async (method, pathq, resolveCaller, body) => {
  const res = await handleWorldProducts(
    new Request(`https://agent.example${pathq}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env, new URL(`https://agent.example${pathq}`), {}, resolveCaller, { mayHold: mayHoldContacts, contextFor: commerceContext })
  return { status: res.status, body: await res.json() }
}
const stranger = await call('GET', '/world-products/list?world=shop.example', as('someone@example.com'))
check('a stranger is refused', stranger.status === 403, JSON.stringify(stranger))
const own = await call('GET', '/world-products/list?world=shop.example', as(FOUNDER))
check('the founder reads the register with its code', own.status === 200 && own.body.prefix === 'SOD' && own.body.total === 2, JSON.stringify(own.body).slice(0, 300))
const up = await call('POST', '/world-products/upsert', as('owner@example.com'), { world: 'shop.example', products: [{ sku: 'SOD-GRA-0001', name: 'Gratis', prices: [{ label: 'Gratis', amount_minor: 0 }] }] })
check('the system owner adds an item over HTTP', up.status === 200 && up.body.created === 1 && up.body.total === 3, JSON.stringify(up))

const pimp = await call('POST', '/world-products/purchases/import', as(FOUNDER), { world: 'shop.example', purchases: [{ sku: 'SOD-GRA-0001', email: 'c@x.no', source: 'kajabi_sequence', ref: '2147806117', status: 'free' }] })
check('the founder imports purchases over HTTP', pimp.status === 200 && pimp.body.written === 1 && pimp.body.total_buyers === 3, JSON.stringify(pimp))
const psum = await call('GET', '/world-products/purchases/summary?world=shop.example', as(FOUNDER))
check('the founder reads the purchase summary over HTTP, without e-mails', psum.status === 200 && psum.body.total_rows === 5 && !JSON.stringify(psum.body).includes('@'), JSON.stringify(psum.body).slice(0, 300))
const pstr = await call('GET', '/world-products/purchases/summary?world=shop.example', as('someone@example.com'))
check('a stranger cannot read the purchase list', pstr.status === 403, JSON.stringify(pstr))

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall world-products checks passed')
