// dropbox_to_portfolio (2026-12-04): a temporary link from Dropbox, then the shared portfolio import.
// Fake Dropbox (fetch), fake token store and fake upload executor; nothing leaves this process.
//
// Run:  node test-dropbox-import.mjs   (exit 0 = pass, 1 = fail)
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

// Same loading as test-portfolio-import.mjs: the worker's .js files are ES modules without a
// package.json saying so, so they are copied next to one.
const dir = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dropbox-import-'))
for (const f of fs.readdirSync(dir)) if (f.endsWith('.js')) fs.copyFileSync(path.join(dir, f), path.join(tmp, f))
fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}')
fs.symlinkSync(path.join(dir, 'node_modules'), path.join(tmp, 'node_modules'))
const { dropboxToPortfolio, DROPBOX_TO_PORTFOLIO } = await import(path.join(tmp, 'dropbox-import.js'))
const { importRecordingFromUrl } = await import(path.join(tmp, 'recording-import.js'))

let failures = 0
const check = (name, ok, msg = '') => { if (ok) console.log(`ok    ${name}`); else { failures++; console.error(`FAIL  ${name}\n      ${msg}`) } }

const LINK = 'https://uc123.dl.dropboxusercontent.com/cd/0/get/abc/file'
function world({ tokens = ['tok-1'], answers = [] } = {}) {
  const seen = { asks: [], tokenCalls: [], runs: [] }
  const queue = [...answers]
  const deps = {
    getToken: async (env, userId, id, d, opts = {}) => { seen.tokenCalls.push({ userId, id, force: !!opts.force }); return tokens.shift() ?? null },
    fetch: async (url, init) => {
      seen.asks.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) })
      const a = queue.shift() || { status: 200, body: { link: LINK, metadata: { name: '2026-11-30 Jannicke mentorsamtale 5.m4a', size: 61_000_000, path_display: '/Opptak/2026-11-30 Jannicke mentorsamtale 5.m4a' } } }
      const text = typeof a.body === 'string' ? a.body : JSON.stringify(a.body)
      return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => text }
    },
    run: async (name, input) => { seen.runs.push({ name, input }); return { success: true, recordingId: 'rec_42', fileName: input.filename } },
  }
  return { seen, deps }
}
const who = { userId: 'u-1', email: 'alice@example.com' }

// 1. Happy path: one link request with the stored token, then the shared import with Dropbox's name.
{
  const { seen, deps } = world()
  const r = await dropboxToPortfolio({}, who, { path: 'id:QFh5jbjdxBcAAAAAAAAFWw', tags: ['mentor'] }, deps)
  check('success', r.success === true && r.recordingId === 'rec_42', JSON.stringify(r))
  check('asks the temporary-link endpoint with the Bearer token', seen.asks.length === 1 && seen.asks[0].url === 'https://api.dropboxapi.com/2/files/get_temporary_link' && seen.asks[0].auth === 'Bearer tok-1', JSON.stringify(seen.asks))
  check('passes the path through', seen.asks[0].body.path === 'id:QFh5jbjdxBcAAAAAAAAFWw')
  check('runs upload_portfolio_recording once with the link', seen.runs.length === 1 && seen.runs[0].name === 'upload_portfolio_recording' && seen.runs[0].input.sourceUrl === LINK, JSON.stringify(seen.runs))
  check('writes to the verified caller', seen.runs[0].input.userId === 'u-1' && seen.runs[0].input.userEmail === 'alice@example.com')
  check('display name from Dropbox, extension kept in file name', r.name === '2026-11-30 Jannicke mentorsamtale 5' && /\.m4a$/.test(seen.runs[0].input.filename), `${r.name} ${seen.runs[0].input.filename}`)
  check('tagged url-import, dropbox and the caller tags', JSON.stringify(seen.runs[0].input.tags) === JSON.stringify(['url-import', 'dropbox', 'mentor']), JSON.stringify(seen.runs[0].input.tags))
  check('reports size and Dropbox path', r.size === 61_000_000 && r.dropboxPath.startsWith('/Opptak/'))
}

// 2. Not connected: nothing is asked of Dropbox, nothing is stored.
{
  const { seen, deps } = world({ tokens: [] })
  const r = await dropboxToPortfolio({}, who, { path: '/a.m4a' }, deps)
  check('not connected → refused with where to connect', r.success === false && /Tilkoblinger/.test(r.error), JSON.stringify(r))
  check('not connected → no Dropbox call, no upload', seen.asks.length === 0 && seen.runs.length === 0)
}

// 3. A 401 refreshes the token once and retries.
{
  const { seen, deps } = world({ tokens: ['old', 'new'], answers: [{ status: 401, body: { error_summary: 'expired_access_token/' } }] })
  const r = await dropboxToPortfolio({}, who, { path: '/a.m4a' }, deps)
  check('401 → forced refresh then success', r.success === true && seen.tokenCalls.length === 2 && seen.tokenCalls[1].force === true && seen.asks[1].auth === 'Bearer new', JSON.stringify(seen))
}

// 4. Dropbox errors become plain words, and nothing is stored.
{
  const { seen, deps } = world({ answers: [{ status: 409, body: { error_summary: 'path/not_found/..' } }] })
  const r = await dropboxToPortfolio({}, who, { path: '/missing.m4a' }, deps)
  check('not_found → says so', r.success === false && /has no file at \/missing\.m4a/.test(r.error), r.error)
  check('not_found → no upload', seen.runs.length === 0)
}
{
  const { deps } = world({ answers: [{ status: 409, body: { error_summary: 'path/not_file/' } }] })
  const r = await dropboxToPortfolio({}, who, { path: '/Opptak' }, deps)
  check('folder → says it is a folder', r.success === false && /is a folder/.test(r.error), r.error)
}

// 5. Not audio: refused by the shared import before anything is stored.
{
  const { seen, deps } = world({ answers: [{ status: 200, body: { link: LINK, metadata: { name: 'notes.pdf', size: 100 } } }] })
  const r = await dropboxToPortfolio({}, who, { path: '/notes.pdf' }, deps)
  check('pdf → refused', r.success === false && /must be one of/.test(r.error), JSON.stringify(r))
  check('pdf → no upload', seen.runs.length === 0)
}

// 6. Missing path → refused without calls.
{
  const { seen, deps } = world()
  const r = await dropboxToPortfolio({}, who, {}, deps)
  check('no path → refused', r.success === false && /path is required/.test(r.error) && seen.asks.length === 0)
}

// 7. The shared import keeps the /contacts/recordings/import contract.
{
  const runs = []
  const run = async (name, input) => { runs.push(input); return { success: true, recordingId: 'r1' } }
  const bad = await importRecordingFromUrl({}, { userId: 'u', url: 'http://x/a.m4a' }, run)
  check('import: http refused with 400', bad.ok === false && bad.status === 400 && runs.length === 0)
  const ok = await importRecordingFromUrl({}, { userId: 'u', url: 'https://x/dir/My%20Talk.mp3' }, run)
  check('import: name from URL, safe file name', ok.ok && ok.name === 'My Talk' && ok.fileName === 'My_Talk.mp3', JSON.stringify(ok))
  const thrown = await importRecordingFromUrl({}, { userId: 'u', url: 'https://x/a.m4a' }, async () => { throw new Error('boom') })
  check('import: exception → 502', thrown.ok === false && thrown.status === 502 && thrown.error === 'boom')
}

// 8. Tool definition shape for the Messages API.
check('tool definition', DROPBOX_TO_PORTFOLIO.name === 'dropbox_to_portfolio' && DROPBOX_TO_PORTFOLIO.input_schema.required[0] === 'path')

fs.rmSync(tmp, { recursive: true, force: true })
if (failures) { console.error(`\n${failures} failed`); process.exit(1) }
console.log('\nall passed')
