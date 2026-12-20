// set_component_option (architect 2026-12-06): a World's founder changes ONE listed setting of a
// served component on a page of their own World, and the page is republished to the same host.
//
// Properties this guards:
//   1. the list in component-options.js is the whole permission — an unlisted option or value is
//      refused, and every attribute on the list is one the component's source actually reads;
//   2. the change is exactly one attribute on the marker element; nothing else on the page moves;
//   3. only a Superadmin or the founder of the HOST's World may; a member, another World's founder
//      and a founder on a page kept outside their World are refused with nothing changed;
//   4. a founder cannot publish somebody else's unpublished edits along with the option;
//   5. a publish that does not verify puts the page's source back;
//   6. publish_html_node itself is still Superadmin-only for that same founder.
//
// Drives the REAL executors through executeTool: SQLite behind the D1 API, an in-memory KG worker,
// a fake World brand proxy behind globalThis.fetch.
//
// Run:  node worker/test-set-component-option.mjs   (exit 0 = pass, 1 = fail)

import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { DatabaseSync } from 'node:sqlite'

const dir = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'component-option-'))
// The copy is removed when the test ends, pass or fail. Left behind, 500 of these filled the
// system disk (2026-12-06). test-temp-cleanup.mjs fails a test that makes a folder and keeps it.
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
for (const f of fs.readdirSync(dir)) if (f.endsWith('.js')) fs.copyFileSync(path.join(dir, f), path.join(tmp, f))
fs.writeFileSync(path.join(tmp, 'package.json'), '{"type":"module"}')
fs.symlinkSync(path.join(dir, 'node_modules'), path.join(tmp, 'node_modules'))
const { executeTool } = await import(path.join(tmp, 'tool-executors.js'))
const { COMPONENT_OPTIONS, resolveComponentOption, setMarkerAttribute, readComponentOptions } = await import(path.join(tmp, 'component-options.js'))

let failures = 0
const check = (name, cond, detail) => {
  if (cond) console.log(`ok    ${name}`)
  else { failures++; console.error(`FAIL  ${name}\n      ${detail}`) }
}

// ── 1. The list ────────────────────────────────────────────────────────────────────────────
for (const [name, c] of Object.entries(COMPONENT_OPTIONS)) {
  const src = fs.readFileSync(path.join(dir, 'components', `${name}.js`), 'utf8')
  check(`${name}: the marker is one the component mounts on`, src.includes(`[${c.marker}]`), c.marker)
  for (const [opt, o] of Object.entries(c.options)) {
    check(`${name}.${opt}: the component reads ${o.attr}`, src.includes(`getAttribute('${o.attr}')`), o.attr)
  }
}
const NEVER = ['data-world', 'data-token-from', 'data-include', 'data-endpoint', 'data-viewer', 'data-vegvisr-portfolio', 'data-portfolio-graph']
check('what decides WHAT is shown, or to whom, is not on the list',
  !Object.values(COMPONENT_OPTIONS['graph-portfolio'].options).some((o) => NEVER.includes(o.attr)))
check('an unlisted option is refused by name', resolveComponentOption('graph-portfolio', 'data-include', 'all').ok === false)
check('"world" is refused', resolveComponentOption('graph-portfolio', 'world', 'nibi.no').ok === false)
check('an unknown component is refused', resolveComponentOption('theme-picker', 'search', 'on').ok === false)
check('a value off the list is refused', resolveComponentOption('graph-portfolio', 'search', 'content').ok === false)
check('"på" and true mean on; "av" means off',
  resolveComponentOption('graph-portfolio', 'search', 'på').value === 'on' &&
  resolveComponentOption('graph-portfolio', 'search', true).value === 'on' &&
  resolveComponentOption('graph-portfolio', 'search', 'av').value === 'off')
check('lang "no" stays "no" (it is a language, not a refusal)', resolveComponentOption('graph-portfolio', 'lang', 'no').value === 'no')
check('data-search and search are the same option', resolveComponentOption('graph-portfolio', 'data-search', 'on').attr === 'data-search')
check('columns: auto and 1–6 only',
  resolveComponentOption('graph-portfolio', 'columns', '3').ok && resolveComponentOption('graph-portfolio', 'columns', 'auto').ok &&
  !resolveComponentOption('graph-portfolio', 'columns', '9').ok && !resolveComponentOption('graph-portfolio', 'columns', '2;x').ok)
check('badges: "all", "alle" or a number 0–20',
  resolveComponentOption('graph-portfolio', 'badges', 'all').value === 'all' && resolveComponentOption('graph-portfolio', 'badges', 'Alle').value === 'all' &&
  resolveComponentOption('graph-portfolio', 'badges', '05').value === '5' && !resolveComponentOption('graph-portfolio', 'badges', '21').ok &&
  !resolveComponentOption('graph-portfolio', 'badges', '-1').ok && !resolveComponentOption('graph-portfolio', 'badges', 'many').ok)
check('categories: "all" or a number 0–20; the default is none',
  resolveComponentOption('graph-portfolio', 'categories', 'all').value === 'all' && resolveComponentOption('graph-portfolio', 'categories', '0').value === '0' &&
  !resolveComponentOption('graph-portfolio', 'categories', 'on').ok)
check('limit is a whole number in range', resolveComponentOption('graph-portfolio', 'limit', '12').value === '12' &&
  !resolveComponentOption('graph-portfolio', 'limit', '-1').ok && !resolveComponentOption('graph-portfolio', 'limit', '1e3').ok)
check('a title cannot carry markup or break out of the attribute',
  !resolveComponentOption('graph-portfolio', 'title', 'x"><script>').ok && !resolveComponentOption('graph-portfolio', 'title', 'a<b').ok &&
  resolveComponentOption('graph-portfolio', 'title', 'Samtaler & notater').value === 'Samtaler &amp; notater')
check('hidden: comma/space-separated graph IDs, de-duplicated, empty/none/ingen clears, markup refused',
  resolveComponentOption('graph-portfolio', 'hidden', 'graph_1, graph_2, graph_1').value === 'graph_1,graph_2' &&
  resolveComponentOption('graph-portfolio', 'hidden', '').value === '' &&
  resolveComponentOption('graph-portfolio', 'hidden', 'none').value === '' &&
  resolveComponentOption('graph-portfolio', 'hidden', 'ingen').value === '' &&
  !resolveComponentOption('graph-portfolio', 'hidden', 'graph_1"><script>').ok &&
  !resolveComponentOption('graph-portfolio', 'hidden', 'a/b').ok)
check('default-hidden: on/off enum with ja/nei aliases',
  resolveComponentOption('graph-portfolio', 'default-hidden', 'on').value === 'on' &&
  resolveComponentOption('graph-portfolio', 'data-default-hidden', 'off').attr === 'data-default-hidden' &&
  resolveComponentOption('graph-portfolio', 'default-hidden', 'ja').value === 'on' &&
  !resolveComponentOption('graph-portfolio', 'default-hidden', 'maybe').ok)
check('shown: comma/space-separated graph IDs, de-duplicated, empty/none/ingen clears, markup refused',
  resolveComponentOption('graph-portfolio', 'shown', 'graph_1, graph_2, graph_1').value === 'graph_1,graph_2' &&
  resolveComponentOption('graph-portfolio', 'shown', '').value === '' &&
  resolveComponentOption('graph-portfolio', 'shown', 'none').value === '' &&
  !resolveComponentOption('graph-portfolio', 'shown', 'graph_1"><script>').ok)

// ── 2. The transform ───────────────────────────────────────────────────────────────────────
const PAGE = `<!DOCTYPE html>
<html lang="no">
<head><title>Gruppesamtaler</title><style>main { max-width:1200px }</style></head>
<body>
<!-- <div data-vegvisr-portfolio="OLD"></div> -->
<main id="portfolio">
  <div data-vegvisr-portfolio="GRPSMT"
       data-world="enkelendring.no"
       data-token-from="localStorage:vegvisr_user"
       data-include="all"
       data-filters="off"
       data-lang="no"></div>
</main>
<script>var note = '<div data-vegvisr-portfolio="X" data-search="off">'</script>
<script src="https://api.vegvisr.org/components/graph-portfolio.js" defer></script>
</body>
</html>`
{
  const a = setMarkerAttribute(PAGE, 'data-vegvisr-portfolio', 'data-search', 'on')
  check('a missing attribute is added to the one real marker', a.ok && a.changed && a.previous === null && a.instances === 1, JSON.stringify(a).slice(0, 200))
  check('it goes on its own line, like the others', a.html.includes('data-lang="no"\n       data-search="on"></div>'), a.html.slice(280, 520))
  check('nothing else on the page changed', a.html.replace('\n       data-search="on"', '') === PAGE)
  check('the marker in a comment and the one in a script are left alone',
    a.html.includes('<!-- <div data-vegvisr-portfolio="OLD"></div> -->') && a.html.includes(`'<div data-vegvisr-portfolio="X" data-search="off">'`))
  const b = setMarkerAttribute(a.html, 'data-vegvisr-portfolio', 'data-search', 'off')
  check('an existing attribute is replaced in place', b.changed && b.previous === 'on' && b.html.includes('data-search="off"></div>') && b.html.length === a.html.length + 1)
  const c = setMarkerAttribute(a.html, 'data-vegvisr-portfolio', 'data-search', 'on')
  check('the same value again changes nothing', c.ok && c.changed === false && c.html === a.html)
  const d = setMarkerAttribute(PAGE, 'data-vegvisr-portfolio', 'data-filters', 'on')
  check('a neighbouring attribute is not touched by name overlap', d.previous === 'off' && d.html.includes('data-filters="on"') && d.html.includes('data-token-from="localStorage:vegvisr_user"'))
  const none = setMarkerAttribute('<main><p>no grid</p></main>', 'data-vegvisr-portfolio', 'data-search', 'on')
  check('a page without the component is refused', none.ok === false && none.instances === 0)
  const two = '<div data-vegvisr-portfolio="A"></div><section><div data-vegvisr-portfolio="B" data-search="off"/></section>'
  const ask = setMarkerAttribute(two, 'data-vegvisr-portfolio', 'data-search', 'on')
  check('two of the component: refused until one is named', ask.ok === false && ask.instances === 2 && /instance \(1–2\)/.test(ask.error), JSON.stringify(ask))
  const second = setMarkerAttribute(two, 'data-vegvisr-portfolio', 'data-search', 'on', 2)
  check('instance 2 changes only the second', second.ok && second.html === '<div data-vegvisr-portfolio="A"></div><section><div data-vegvisr-portfolio="B" data-search="on"/></section>', second.html)
}

// ── 2b. Reading what the page says ─────────────────────────────────────────────────────────
{
  const got = readComponentOptions(PAGE)
  const o = Object.fromEntries((got[0]?.options || []).map((x) => [x.option, x]))
  check('one component is found, the copies in a comment and a script are not', got.length === 1 && got[0].component === 'graph-portfolio' && got[0].instances === 1, JSON.stringify(got).slice(0, 200))
  check('an option the page sets is reported as set', o.filters?.value === 'off' && o.filters.set === true && o.lang.value === 'no' && o.lang.set === true)
  check("an option the page does not set shows the component's default", o.search?.value === 'off' && o.search.set === false && o.sort.value === 'updated' && o.sort.set === false && o.gap.value === '16')
  check('every option carries its allowed values and what it does', got[0].options.every((x) => x.allowed && x.about) && got[0].options.length === Object.keys(COMPONENT_OPTIONS['graph-portfolio'].options).length)
  check('only listed options are reported — not world, token or include', !JSON.stringify(got).includes('enkelendring.no') && !JSON.stringify(got).includes('localStorage'))
  check('a page without the component reports none', readComponentOptions('<main><p>x</p></main>').length === 0)
  const src = fs.readFileSync(path.join(dir, 'components', 'graph-portfolio.js'), 'utf8')
  for (const [opt, x] of Object.entries(COMPONENT_OPTIONS['graph-portfolio'].options)) {
    // The default named here must be the one the component falls back to: getAttribute('data-x') || '<default>'.
    const m = src.match(new RegExp(`getAttribute\\('${x.attr}'\\) \\|\\| '([^']*)'`))
    check(`graph-portfolio.${opt}: the default named here is the component's own`, m ? m[1] === x.default : (x.default === '' || x.default === 'no'), m ? `${m[1]} vs ${x.default}` : 'no fallback found in source')
  }
}

// ── 3–6. The executor ──────────────────────────────────────────────────────────────────────
const GRAPH = 'fcfcf97c-11a8-471a-9489-dab8dd18aee0'
const NODE = 'html-gruppesamtaler-portfolio'
const HOST = 'gruppesamtaler.enkelendring.no'
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

function makeEnv({ graphWorld = 'enkelendring.no', editedAfterPublish = false, publishFails = false, kgRefuses = false } = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE config (user_id TEXT, email TEXT, Role TEXT, bio TEXT, profileimage TEXT, phone TEXT, phone_verified_at TEXT, data TEXT, group_tags TEXT);
    CREATE TABLE world_founders (id TEXT, founder_email TEXT, account_holder_email TEXT, domain TEXT, world_name TEXT, meta_area_tag TEXT, hosting_model TEXT, created_at TEXT);
  `)
  const addUser = (id, email, role, tags) => db.prepare('INSERT INTO config (user_id, email, Role, group_tags) VALUES (?, ?, ?, ?)').run(id, email, role, tags)
  addUser('heine-uuid', 'Heine@Example.com', 'Admin', '#ENKELENDRING')
  addUser('member-uuid', 'member@example.com', 'Admin', '#ENKELENDRING')
  addUser('stine-uuid', 'stine@example.com', 'Admin', '#SODESIGN')
  addUser('boss-uuid', 'boss@example.com', 'Superadmin', '#VEGR.AI')
  db.prepare(`INSERT INTO world_founders VALUES ('w1', 'heine@example.com', 'heine@example.com', 'enkelendring.no', 'Enkel Endring', '#ENKELENDRING', 'own_account', '2026-11-01')`).run()
  db.prepare(`INSERT INTO world_founders VALUES ('w2', 'stine@example.com', null, 'sodesign.no', 'SO Design', '#SODESIGN', 'own_account', '2026-10-15')`).run()
  const DB = { prepare(sql) { let a = []; const st = { bind(...x) { a = x; return st }, async first() { return db.prepare(sql).get(...a) ?? null }, async all() { return { results: db.prepare(sql).all(...a) } }, async run() { db.prepare(sql).run(...a); return { success: true } } }; return st } }

  const publishedAt = '2026-12-04T22:09:54.309Z'
  const graph = {
    metadata: { title: 'Gruppesamtaler | Portefølje', version: 5 },
    nodes: [{
      id: NODE, type: 'html-node', label: 'Gruppesamtaler – Portefølje', info: PAGE, bibl: [`https://${HOST}`],
      updatedAt: editedAfterPublish ? '2026-12-05T09:00:00.000Z' : '2026-12-04T22:09:50.966Z',
      metadata: { updatedAt: '2026-12-04T22:09:51.175Z', publishGate: { [HOST]: { gate: true, gateRole: '', gateAppName: 'Gruppesamtaler', gateLogo: '', gateRegisterMode: '', gateLang: 'nb' } } },
    }],
    edges: [],
  }
  const acting = []
  const KG_WORKER = {
    async fetch(input, init = {}) {
      const req = input instanceof Request ? input : new Request(input, init)
      const u = new URL(req.url)
      acting.push(req.headers.get('x-acting-user-email'))
      if (u.pathname === '/getknowgraph' && kgRefuses) return json({ error: 'Forbidden' }, 403)
      if (u.pathname === '/getknowgraph') return json(JSON.parse(JSON.stringify(graph)), 200, graphWorld ? { 'X-Graph-World': graphWorld } : {})
      if (u.pathname === '/recordPublishedSite') return json({ success: true })
      if (u.pathname === '/patchNode') {
        const b = JSON.parse(await req.text())
        Object.assign(graph.nodes.find((x) => x.id === b.nodeId), b.fields)
        graph.metadata.version += 1
        return json({ success: true, newVersion: graph.metadata.version })
      }
      return json({ error: 'not found' }, 404)
    },
  }
  const store = { [HOST]: { html: 'OLD SERVED COPY', nodeId: NODE, publishedAt } }
  const publishes = []
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url)
    if (u.pathname === '/__html/publish') {
      const b = JSON.parse(init.body)
      publishes.push(b)
      if (publishFails) return json({ ok: false, error: 'proxy refused' }, 500)
      store[b.hostname] = { html: b.html, nodeId: b.nodeId, publishedAt: new Date().toISOString() }
      return json({ ok: true })
    }
    if (u.pathname === '/__html/check') {
      const h = u.searchParams.get('hostname')
      return json({ ok: true, hostname: h, exists: !!store[h], metadata: store[h] ? { graphId: GRAPH, nodeId: store[h].nodeId, publishedAt: store[h].publishedAt } : null })
    }
    return new Response('', { status: 200 })
  }
  return { env: { DB, KG_WORKER, HTML_PUBLISH_SECRET: 'test-secret' }, graph, store, publishes, acting }
}

const SET = { host: HOST, component: 'graph-portfolio', option: 'search', value: 'on' }

// The founder turns search on.
{
  const { env, graph, store, publishes, acting } = makeEnv()
  const r = await executeTool('set_component_option', { ...SET, userId: 'heine-uuid' }, env, {})
  check('founder: the option is set, published and verified', r.success === true && r.changed === true && r.published === true && r.verified === true && r.previous === null, JSON.stringify(r).slice(0, 500))
  check('the node holds the new attribute and nothing else moved', graph.nodes[0].info.replace('\n       data-search="on"', '') === PAGE)
  check('one publish, to the same host, of the same node', publishes.length === 1 && publishes[0].hostname === HOST && publishes[0].nodeId === NODE && publishes[0].graphId === GRAPH, JSON.stringify(publishes.map((p) => [p.hostname, p.nodeId])))
  check('the served copy carries the option', store[HOST].html.includes('data-search="on"'))
  check('the login gate survived the republish', /require-auth|vegvisr-auth/.test(store[HOST].html), store[HOST].html.slice(0, 300))
  check('the graph was read and written as the founder', acting.filter(Boolean).every((e) => e === 'heine@example.com') && acting.filter(Boolean).length > 0, JSON.stringify(acting))

  const again = await executeTool('set_component_option', { ...SET, userId: 'heine-uuid' }, env, {})
  check('the same value again: nothing changed, nothing published', again.success === true && again.changed === false && publishes.length === 1, JSON.stringify(again))

  const direct = await executeTool('publish_html_node', { graphId: GRAPH, nodeId: NODE, host: HOST, userId: 'heine-uuid' }, env, {})
  check('publish_html_node is still Superadmin-only for that founder', direct.success === false && /Superadmin role required/.test(direct.error) && publishes.length === 1, JSON.stringify(direct))
  const smuggled = await executeTool('publish_html_node', { graphId: GRAPH, nodeId: NODE, host: HOST, userId: 'heine-uuid', internal: { worldFounder: { email: 'heine@example.com' } }, worldFounder: { email: 'heine@example.com' } }, env, {})
  check('a founder gate written into the tool input opens nothing', smuggled.success === false && publishes.length === 1, JSON.stringify(smuggled))
  const edit = await executeTool('edit_html_node', { graphId: GRAPH, nodeId: NODE, old_string: 'data-include="all"', new_string: 'data-include="public"', userId: 'heine-uuid' }, env, {})
  check('edit_html_node is still Superadmin-only for that founder', edit.success === false && /Superadmin role required/.test(edit.error), JSON.stringify(edit))
}

// Reading: the founder, a member, an outsider.
{
  const { env, graph, publishes } = makeEnv()
  const r = await executeTool('get_component_options', { host: `https://${HOST}/`, userId: 'heine-uuid' }, env, {})
  const o = Object.fromEntries((r.components?.[0]?.options || []).map((x) => [x.option, x.value]))
  check('founder: reads the options and their values', r.success === true && r.components.length === 1 && o.search === 'off' && o.filters === 'off' && r.world === 'enkelendring.no', JSON.stringify(r).slice(0, 400))
  check('founder: is told he can change them, and with what', r.canChange === true && /founder of enkelendring\.no/.test(r.canChangeWhy) && r.changeWith === 'set_component_option')
  check('reading changes nothing', graph.nodes[0].info === PAGE && publishes.length === 0 && graph.metadata.version === 5)
  const m = await executeTool('get_component_options', { host: HOST, userId: 'member-uuid' }, env, {})
  check('a member who can read the page sees the options but cannot change them', m.success === true && m.canChange === false && /Only the founder of enkelendring\.no/.test(m.canChangeWhy), JSON.stringify(m).slice(0, 300))
  await executeTool('set_component_option', { ...SET, userId: 'heine-uuid' }, env, {})
  const after = await executeTool('get_component_options', { host: HOST, userId: 'heine-uuid' }, env, {})
  check('after a change the read shows the new value', after.components[0].options.find((x) => x.option === 'search').value === 'on' && after.components[0].options.find((x) => x.option === 'search').set === true)
  const none = await executeTool('get_component_options', { host: HOST }, env, {})
  check('nobody signed in: refused', none.success === false && /No signed-in user/.test(none.error))
}
{
  const { env } = makeEnv({ kgRefuses: true })
  const r = await executeTool('get_component_options', { host: HOST, userId: 'stine-uuid' }, env, {})
  check('a page the caller cannot read is refused, and its graph is not named', r.success === false && /not one you can read/.test(r.error) && !JSON.stringify(r).includes(GRAPH) && !JSON.stringify(r).includes(NODE), JSON.stringify(r))
}

// Dry run.
{
  const { env, graph, publishes } = makeEnv()
  const r = await executeTool('set_component_option', { ...SET, dryRun: true, userId: 'heine-uuid' }, env, {})
  check('dryRun reports and changes nothing', r.success === true && r.dryRun === true && graph.nodes[0].info === PAGE && publishes.length === 0, JSON.stringify(r))
}

// Who may not.
for (const [who, userId, pattern] of [
  ['a member of the World', 'member-uuid', /Only the founder of enkelendring\.no/],
  ["another World's founder", 'stine-uuid', /Only the founder of enkelendring\.no/],
  ['nobody', undefined, /No signed-in user/],
  ['an unknown user', 'ghost-uuid', /No signed-in user/],
]) {
  const { env, graph, publishes } = makeEnv()
  const r = await executeTool('set_component_option', { ...SET, userId }, env, {})
  check(`${who} is refused, nothing changed`, r.success === false && pattern.test(r.error) && graph.nodes[0].info === PAGE && publishes.length === 0, JSON.stringify(r))
}
{
  const { env, graph, publishes } = makeEnv()
  const r = await executeTool('set_component_option', { ...SET, userId: 'member-uuid', authContext: { role: 'Superadmin', email: 'heine@example.com' } }, env, {})
  check('who is asking comes from the signed-in user, not from a claimed role', r.success === false && graph.nodes[0].info === PAGE && publishes.length === 0, JSON.stringify(r))
}
{
  const { env, graph, publishes } = makeEnv({ graphWorld: 'sodesign.no' })
  const r = await executeTool('set_component_option', { ...SET, userId: 'heine-uuid' }, env, {})
  check('founder: a page kept in another World is refused', r.success === false && /not yours to change/.test(r.error) && graph.nodes[0].info === PAGE && publishes.length === 0, JSON.stringify(r))
}
{
  const { env, publishes } = makeEnv()
  const r = await executeTool('set_component_option', { ...SET, host: 'fonemer.vegvisr.org', userId: 'heine-uuid' }, env, {})
  check('founder: a host outside every World is Superadmin-only', r.success === false && /does not belong to a registered World/.test(r.error) && publishes.length === 0, JSON.stringify(r))
}
{
  const { env, graph, publishes } = makeEnv()
  const r = await executeTool('set_component_option', { ...SET, option: 'include', value: 'all', userId: 'heine-uuid' }, env, {})
  check('founder: an unlisted option is refused and the options are named', r.success === false && /not an option/.test(r.error) && Array.isArray(r.options) && r.options.some((o) => o.option === 'search') && graph.nodes[0].info === PAGE && publishes.length === 0, JSON.stringify(r).slice(0, 300))
}

// Unpublished edits.
{
  const { env, graph, publishes } = makeEnv({ editedAfterPublish: true })
  const r = await executeTool('set_component_option', { ...SET, userId: 'heine-uuid' }, env, {})
  check('founder: refused when the page has changes saved after its last publish', r.success === false && /changes saved after it was last published/.test(r.error) && graph.nodes[0].info === PAGE && publishes.length === 0, JSON.stringify(r))
  const s = await executeTool('set_component_option', { ...SET, userId: 'boss-uuid' }, env, {})
  check('Superadmin: allowed, and told that those changes went live too', s.success === true && s.published === true && typeof s.alsoPublished === 'string' && publishes.length === 1, JSON.stringify(s).slice(0, 400))
}

// A publish that fails.
{
  const { env, graph, store, publishes } = makeEnv({ publishFails: true })
  const r = await executeTool('set_component_option', { ...SET, userId: 'heine-uuid' }, env, {})
  check('a refused publish is reported as not live', r.success === false && r.published === false && /NOT put live/.test(r.error) && publishes.length === 1, JSON.stringify(r))
  check("…and the page's source is put back", r.sourceRestored === true && graph.nodes[0].info === PAGE && store[HOST].html === 'OLD SERVED COPY')
}

// Superadmin on a World host.
{
  const { env, graph, store } = makeEnv()
  const r = await executeTool('set_component_option', { ...SET, option: 'sort', value: 'title', userId: 'boss-uuid' }, env, {})
  check('Superadmin: sets another option on a World page', r.success === true && r.verified === true && graph.nodes[0].info.includes('data-sort="title"') && store[HOST].html.includes('data-sort="title"'), JSON.stringify(r).slice(0, 300))
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed.')
process.exit(failures ? 1 : 0)
