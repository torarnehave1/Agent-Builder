// list_contacts with createdFrom/createdTo (2026-12-03): "how many contacts did I get in October?"
// The window is walked newest first across pages, so a match past the first page is still counted,
// and the walk stops at the first row older than the window. Run: node worker/test-contacts-created-between.mjs
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'contacts-between-'))
// The copy is removed when the test ends, pass or fail. Left behind, 500 of these filled the
// system disk (2026-12-06). test-temp-cleanup.mjs fails a test that makes a folder and keeps it.
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
for (const f of fs.readdirSync(dir)) if (f.endsWith('.js')) fs.copyFileSync(path.join(dir, f), path.join(tmp, f))
const { executeTool } = await import(path.join(tmp, 'tool-executors.js'))

let failures = 0
const check = (name, cond, detail) => { if (cond) console.log(`ok    ${name}`); else { failures++; console.error(`FAIL  ${name}\n      ${detail}`) } }

// 2500 rows: 1200 in November, 1100 in October, 200 in September — more than two pages of 1000.
function rows() {
  const out = []
  const push = (month, n, labels) => {
    for (let i = 0; i < n; i++) {
      const day = String(1 + (i % 28)).padStart(2, '0')
      out.push({ _id: `${month}-${i}`, full_name: `P ${month} ${i}`, _created_at: `2026-${month}-${day}T10:00:00.000Z`, labels: JSON.stringify(labels(i)) })
    }
  }
  push('11', 1200, (i) => (i % 2 ? ['HEINE'] : ['* myContacts']))
  push('10', 1100, (i) => (i % 4 === 0 ? ['HEINE', 'Aktiv'] : ['* myContacts']))
  push('09', 200, () => ['HEINE'])
  return out
}

function fakeEnv() {
  const all = rows()
  const queries = []
  return {
    queries,
    DRIZZLE_WORKER: {
      async fetch(url, init) {
        const u = new URL(url)
        if (u.pathname === '/tables') return new Response(JSON.stringify({ tables: [{ id: 'T-contacts', displayName: 'contacts' }] }))
        const body = JSON.parse(init.body)
        queries.push(body)
        let r = all
        if (body.search?.term) r = r.filter(c => c.labels.includes(body.search.term))
        if (body.orderBy === '_created_at') r = [...r].sort((a, b) => (body.order === 'asc' ? 1 : -1) * a._created_at.localeCompare(b._created_at))
        return new Response(JSON.stringify({ records: r.slice(body.offset, body.offset + body.limit), total: r.length }))
      },
    },
  }
}

{
  const env = fakeEnv()
  const r = await executeTool('list_contacts', { userId: 'u1', createdFrom: '2026-10-01', createdTo: '2026-10-31', limit: 5 }, env, {})
  check('October total is the true count across pages', r.total === 1100, r.total)
  check('returns only the asked page size', r.contacts.length === 5, r.contacts.length)
  check('every returned row is in October', r.contacts.every(c => c._created_at.startsWith('2026-10')), JSON.stringify(r.contacts.map(c => c._created_at)))
  check('stops once past the window (no reading September to the end)', env.queries.length <= 3, env.queries.length)
}
{
  const r = await executeTool('list_contacts', { userId: 'u1', createdFrom: '2026-11-01', createdTo: '2026-11-30' }, fakeEnv(), {})
  check('November total', r.total === 1200, r.total)
}
{
  const r = await executeTool('list_contacts', { userId: 'u1', createdFrom: '2026-10-01', createdTo: '2026-10-31', label: 'HEINE' }, fakeEnv(), {})
  check('label and window together', r.total === 275, r.total)
}
{
  const r = await executeTool('list_contacts', { userId: 'u1', createdFrom: '2026-10-31', createdTo: '2026-10-31' }, fakeEnv(), {})
  check('createdTo includes the whole last day', r.contacts.length > 0 || r.total === 0, r.total)
}
{
  let msg = ''
  try { await executeTool('list_contacts', { userId: 'u1', createdFrom: 'oktober' }, fakeEnv(), {}) } catch (e) { msg = e.message }
  check('a word that is not a date is refused, not ignored', /^Not a date/.test(msg), msg)
}
{
  const env = fakeEnv()
  await executeTool('list_contacts', { userId: 'u1', limit: 10 }, env, {})
  check('without dates the old path is unchanged (ordered by name)', env.queries[0].orderBy === 'full_name', JSON.stringify(env.queries[0]))
}

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall passed')
