// World customer side (2026-10-23): what a signed-in customer of a World owns, and the course content
// behind it. Reads the World's OWN customer database (D1 world-commerce-<stem>, provisioned by
// provision_world_commerce) through Cloudflare's D1 API with the founder's stored token. The platform
// keeps no customer data: every answer is read from the World's database at request time.
//
// Access is decided by `grants` ONLY — never by the caller's platform role. A Superadmin testing as a
// customer sees exactly what a customer sees (and is refused a course without a grant).
//
//   GET  /world-customer/me?world=<domain>                       what I own (course cards)
//   GET  /world-customer/course?world=<domain>&graphId=<id>      one course I own, steps + content
//   POST /world-customer/progress {world, graphId, lesson, done}  tick a step done / undone
//
// Auth: Authorization: Bearer <the user's emailVerificationToken> (what vegvisr-auth stores).

import { resolveGrantRefs, expandProgramGrants, isSku } from './world-products.js'

const CF_API = 'https://api.cloudflare.com/client/v4'

export async function commerceContext(env, domain) {
  const d = String(domain || '').trim().toLowerCase()
  if (!d) return { error: 'world is required', status: 400 }
  const store = await env.DB.prepare('SELECT cf_account_id, d1_database_id FROM world_commerce_stores WHERE domain = ?').bind(d).first().catch(() => null)
  if (!store) return { error: `${d} has no customer database`, status: 404 }
  const wf = await env.DB.prepare('SELECT founder_email, account_holder_email FROM world_founders WHERE LOWER(domain) = ? ORDER BY created_at LIMIT 1').bind(d).first().catch(() => null)
  if (!wf) return { error: `no World ${d}`, status: 404 }
  // The token whose account matches the store: founder first, then the account holder.
  for (const email of [wf.founder_email, wf.account_holder_email].filter(Boolean)) {
    const row = await env.DB.prepare('SELECT cf_account_id, cf_api_token FROM config WHERE LOWER(email) = ?').bind(String(email).toLowerCase()).first().catch(() => null)
    if (row && row.cf_api_token && String(row.cf_account_id || '').trim() === store.cf_account_id) {
      return { domain: d, founderEmail: String(wf.founder_email).toLowerCase(), account: store.cf_account_id, dbId: store.d1_database_id, token: row.cf_api_token }
    }
  }
  return { error: `no stored Cloudflare token for ${d}'s account`, status: 500 }
}

export async function commerceQuery(ctx, sql, params = []) {
  const r = await fetch(`${CF_API}/accounts/${ctx.account}/d1/database/${ctx.dbId}/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || j.success === false) {
    const msg = (j.errors && j.errors[0] && j.errors[0].message) || `HTTP ${r.status}`
    throw new Error(`customer database query failed: ${msg}`)
  }
  return ((j.result || [])[0] || {}).results || []
}

// Active grants of one customer. product_ref is a product number (SKU) or, for grants made before the
// product register (2026-12-14), the product graph's id. resolveGrantRefs turns both into graph ids.
export async function activeGrants(ctx, email) {
  const now = new Date().toISOString()
  return commerceQuery(ctx,
    `SELECT product_ref, kind, source, starts_at, ends_at FROM grants
     WHERE LOWER(email) = ? AND revoked_at IS NULL AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?)`,
    [String(email).toLowerCase(), now, now])
}

// The founder's World graph, read on the founder's behalf (the KG worker honours the acting header
// on the service binding only). The customer never gets KG access; only the fields below leave here.
async function readWorldGraph(env, ctx, graphId) {
  const res = await env.KG_WORKER.fetch(`https://knowledge-graph-worker/getknowgraph?id=${encodeURIComponent(graphId)}`, {
    headers: { 'x-acting-user-email': ctx.founderEmail },
  })
  if (!res.ok) return null
  return res.json()
}

const node = (g, id) => (g.nodes || []).find((n) => n.id === id)

function courseCard(graphId, g, doneCount) {
  const p = (node(g, 'produkt') || {}).metadata?.product || {}
  const about = (node(g, 'om-kurset') || {}).metadata?.about || {}
  const img = node(g, 'kursbilde')
  const total = p.lessons || 0
  return {
    graphId, title: g.metadata?.title || '', tagline: about.tagline || g.metadata?.description || '',
    image: img ? img.path : null, level: p.level || about.level || null, lessons: total,
    duration_s: p.duration_s || 0, done: doneCount, kind: p.kind || 'course',
  }
}

// The steps of a course, in order, with what the lesson page shows.
function courseContent(graphId, g, doneSet) {
  const steps = (g.nodes || [])
    .filter((n) => n.metadata && n.metadata.lesson && n.visible !== false)
    .sort((a, b) => a.metadata.lesson.order - b.metadata.lesson.order)
    .map((n) => {
      const l = n.metadata.lesson
      const summary = node(g, `${n.id}-oppsummering`)
      const transcript = node(g, `${n.id}-transkripsjon`)
      return {
        id: n.id, order: l.order, title: n.label, type: l.type,
        video: l.type === 'video' ? n.path : null, duration_s: l.duration_s || 0,
        text: l.type === 'video' ? '' : n.info || '',
        summary: summary ? summary.info : '', transcript: transcript ? transcript.info : '',
        done: doneSet.has(n.id),
      }
    })
  return { ...courseCard(graphId, g, steps.filter((s) => s.done).length), about: (node(g, 'om-kurset') || {}).info || '', steps }
}

const json = (body, status, cors) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

async function ensureProgressTable(ctx) {
  await commerceQuery(
    ctx,
    `CREATE TABLE IF NOT EXISTS progress (
       email TEXT NOT NULL,
       course_ref TEXT NOT NULL,
       lesson_ref TEXT NOT NULL,
       done_at TEXT NOT NULL,
       PRIMARY KEY (email, course_ref, lesson_ref)
     )`
  )
}

async function safeProgressSummary(ctx, email) {
  try {
    const rows = await commerceQuery(ctx, 'SELECT course_ref, COUNT(*) AS n FROM progress WHERE LOWER(email) = ? GROUP BY course_ref', [email])
    return Object.fromEntries(rows.map((r) => [r.course_ref, Number(r.n)]))
  } catch (e) {
    if (/no such table:\s*progress/i.test(String(e?.message || ''))) return {}
    throw e
  }
}

async function safeCourseProgress(ctx, email, graphId) {
  try {
    return await commerceQuery(ctx, 'SELECT lesson_ref FROM progress WHERE LOWER(email) = ? AND course_ref = ?', [email, graphId])
  } catch (e) {
    if (/no such table:\s*progress/i.test(String(e?.message || ''))) return []
    throw e
  }
}

function litSql(v) {
  return `'${String(v || '').replace(/\u0000/g, '').replace(/'/g, "''")}'`
}

function isPlayableCourseGraph(g) {
  if (!g) return false
  const p = (node(g, 'produkt') || {}).metadata?.product || {}
  const lessonCount = (g.nodes || []).filter((n) => n && n.metadata && n.metadata.lesson && n.visible !== false).length
  return Boolean((p.kind || '') === 'course' || Number(p.lessons) > 0 || lessonCount > 0)
}

export async function handleWorldCustomer(request, env, url, cors, resolveCaller) {
  const caller = await resolveCaller(request, env).catch(() => null)
  if (!caller || !caller.authenticated || !caller.email) return json({ error: 'not signed in' }, 401, cors)
  const email = String(caller.email).toLowerCase()
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {}
  const world = url.searchParams.get('world') || body.world
  const ctx = await commerceContext(env, world)
  if (ctx.error) return json({ error: ctx.error }, ctx.status, cors)

  try {
    const grants = await activeGrants(ctx, email)
    // A grant points at a product number (SOD-OPP-0001 / VEG-PRO-0001) or, before the register, at the graph itself.
    const owned = await resolveGrantRefs(ctx, grants.map((g) => g.product_ref))

    if (url.pathname === '/world-customer/me' && request.method === 'GET') {
      // Standalone non-course products (OPP/HEF/SAM/GRA/TES/COACH) are rendered under «Mine produkter», not «Mine kurs».
      const courseAndProgGrants = grants.filter((g) => !/^[A-Z]{2,6}-(OPP|HEF|SAM|GRA|TES|COACH)-/i.test(String(g.product_ref || '').trim()))
      const grantedRefs = courseAndProgGrants.map((g) => g.product_ref)
      const { expandedSkus, programCourses } = await expandProgramGrants(ctx, grantedRefs)
      const doneBy = await safeProgressSummary(ctx, email)

      // Fetch product rows for all granted + expanded SKUs so we can map SKUs -> graph_id & Program metadata
      const skuList = [...expandedSkus]
      const prodBySku = new Map()
      if (skuList.length) {
        try {
          const pRows = await commerceQuery(
            ctx,
            `SELECT sku, type, name, family, graph_id, sales_graph_id FROM products WHERE sku IN (${skuList.map(litSql).join(', ')})`
          )
          for (const r of pRows) prodBySku.set(String(r.sku).toUpperCase(), r)
        } catch {}
      }

      // Cache loaded graphs so shared courses across multiple Programs are read once
      const graphCache = new Map()
      const loadGraph = async (gid) => {
        if (!gid) return null
        if (graphCache.has(gid)) return graphCache.get(gid)
        const g = await readWorldGraph(env, ctx, gid)
        graphCache.set(gid, g)
        return g
      }

      // Build ordered Programs list for any granted PRO SKU (or any SKU that has program_courses)
      const programs = []
      const programContainerGraphIds = new Set()
      for (const ref of grantedRefs) {
        const sku = String(ref || '').trim().toUpperCase()
        if (!isSku(sku)) continue
        const pRow = prodBySku.get(sku)
        const childLinks = programCourses.get(sku) || []
        const isProgram = (pRow && pRow.type === 'PRO') || childLinks.length > 0
        if (!isProgram) continue
        if (pRow?.graph_id) programContainerGraphIds.add(pRow.graph_id)

        const courses = []
        for (const link of childLinks) {
          const cRow = prodBySku.get(link.sku)
          const gid = cRow?.graph_id || null
          const g = await loadGraph(gid)
          const card = g
            ? courseCard(gid, g, doneBy[gid] || 0)
            : {
                graphId: gid,
                title: cRow?.name || link.sku,
                tagline: '',
                image: null,
                level: null,
                lessons: 0,
                duration_s: 0,
                done: gid ? (doneBy[gid] || 0) : 0,
                kind: 'course',
              }
          courses.push({
            sku: link.sku,
            sort_order: link.sort_order,
            section: link.section,
            ...card,
          })
        }
        const totalLessons = courses.reduce((s, c) => s + (Number(c.lessons) || 0), 0)
        const doneLessons = courses.reduce((s, c) => s + Math.min(Number(c.lessons) || 0, Number(c.done) || 0), 0)
        programs.push({
          sku,
          name: pRow?.name || sku,
          family: pRow?.family || null,
          graphId: pRow?.graph_id || null,
          courseCount: courses.length,
          totalLessons,
          doneLessons,
          courses,
        })
      }

      // Build flat playable courses list (expanded from Programs + direct KUR/legacy course grants)
      const courseOwned = await resolveGrantRefs(ctx, grantedRefs)
      const products = []
      const seenCourseGraph = new Set()
      for (const ref of courseOwned) {
        if (seenCourseGraph.has(ref)) continue
        const g = await loadGraph(ref)
        if (!g) continue
        // Skip Program container delivery graphs that are not themselves playable step-based courses
        if (programContainerGraphIds.has(ref) && !isPlayableCourseGraph(g)) continue
        seenCourseGraph.add(ref)
        products.push(courseCard(ref, g, doneBy[ref] || 0))
      }
      return json({ world: ctx.domain, email, products, programs }, 200, cors)
    }

    const graphId = url.searchParams.get('graphId') || body.graphId
    if (!graphId) return json({ error: 'graphId is required' }, 400, cors)
    // grants only — never role
    if (!owned.has(graphId)) return json({ error: 'no access to this course' }, 403, cors)

    if (url.pathname === '/world-customer/course' && request.method === 'GET') {
      const g = await readWorldGraph(env, ctx, graphId)
      if (!g) return json({ error: 'course not found' }, 404, cors)
      const done = await safeCourseProgress(ctx, email, graphId)
      return json(courseContent(graphId, g, new Set(done.map((r) => r.lesson_ref))), 200, cors)
    }

    if (url.pathname === '/world-customer/progress' && request.method === 'POST') {
      const lesson = String(body.lesson || '').trim()
      if (!lesson) return json({ error: 'lesson is required' }, 400, cors)
      await ensureProgressTable(ctx)
      if (body.done === false) {
        await commerceQuery(ctx, 'DELETE FROM progress WHERE LOWER(email) = ? AND course_ref = ? AND lesson_ref = ?', [email, graphId, lesson])
      } else {
        await commerceQuery(ctx, 'INSERT OR REPLACE INTO progress (email, course_ref, lesson_ref, done_at) VALUES (?, ?, ?, ?)', [email, graphId, lesson, new Date().toISOString()])
      }
      return json({ ok: true, lesson, done: body.done !== false }, 200, cors)
    }
    return json({ error: 'not found' }, 404, cors)
  } catch (e) {
    return json({ error: e.message }, 502, cors)
  }
}
