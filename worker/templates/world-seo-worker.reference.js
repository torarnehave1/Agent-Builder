/**
 * World SEO Worker — Standalone, World-Owned Static SEO Server & Generator
 *
 * Runs inside an own_account World's own Cloudflare account with its own SEO_PAGES KV.
 * Zero platform routing, zero cross-account proxying.
 *
 * Required bindings:
 *   - env.WORLD_DOMAIN  (plain text, e.g. "torarnehave.no")
 *   - env.SEO_PAGES     (KV namespace in this World's Cloudflare account)
 *
 * Optional bindings:
 *   - env.GRAPH_API_ORIGIN (defaults to "https://knowledge.vegvisr.org" for ownership check on /generate and /delete)
 */

const pageKey = (host, slug) => `host:${host}:graph:${slug}`
const mappingKey = (host, graphId) => `host:${host}:mapping:${graphId}`

function worldHostFrom(env, url) {
  const domain = String(env.WORLD_DOMAIN || '').trim().toLowerCase()
  if (domain) return `seo.${domain}`
  return url.hostname.toLowerCase()
}

function worldDomainFrom(env, url) {
  const domain = String(env.WORLD_DOMAIN || '').trim().toLowerCase()
  if (domain) return domain
  const h = url.hostname.toLowerCase()
  return h.startsWith('seo.') ? h.slice(4) : h
}

async function fetchWorldBrand(domain) {
  for (const h of [`editor.${domain}`, domain]) {
    try {
      const r = await fetch(`https://${h}/branding.json`, { cf: { cacheTtl: 300 } })
      if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) continue
      const b = await r.json()
      const name = b?.brand?.name
      if (name) return { name, logoUrl: b?.brand?.logoUrl || '' }
    } catch {
      // try next host
    }
  }
  return { name: domain, logoUrl: '' }
}

async function fetchLiveGraphData(graphId, env) {
  const origin = String(env.GRAPH_API_ORIGIN || 'https://knowledge.vegvisr.org').replace(/\/+$/, '')
  const res = await fetch(`${origin}/getknowgraph?id=${encodeURIComponent(graphId)}`, {
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) return null
  return res.json()
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const pathname = url.pathname
    const world = worldDomainFrom(env, url)
    const host = worldHostFrom(env, url)

    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-API-Token, Authorization',
    }

    if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

    if (pathname === '/health') {
      return new Response(
        JSON.stringify({ status: 'ok', service: 'world-seo-worker', world, host, store: 'world-seo-worker' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    if (pathname === '/robots.txt' && request.method === 'GET') {
      return new Response(
        `User-agent: *\nAllow: /\nSitemap: https://${host}/sitemap.xml\n`,
        { headers: { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } }
      )
    }

    if (pathname === '/sitemap.xml' && request.method === 'GET' && env.SEO_PAGES) {
      const prefix = `host:${host}:graph:`
      const listed = await env.SEO_PAGES.list({ prefix })
      const urls = (listed.keys || [])
        .map((k) => k.name.slice(prefix.length))
        .filter(Boolean)
        .map((s) => `  <url><loc>https://${host}/graph/${s}</loc></url>`)
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
      return new Response(xml, {
        headers: { ...corsHeaders, 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
      })
    }

    if (pathname === '/generate' && request.method === 'POST') {
      return handleGenerate(request, env, world, host, corsHeaders)
    }

    if (pathname === '/delete' && request.method === 'POST') {
      return handleDelete(request, env, world, host, corsHeaders)
    }

    if (pathname === '/meta-by-graph' && request.method === 'GET') {
      return handleMetaByGraphId(env, host, url, corsHeaders)
    }

    if (pathname.startsWith('/graph/')) {
      return handleGraphPage(request, env, world, host, url, corsHeaders)
    }

    return new Response('Not Found', { status: 404, headers: corsHeaders })
  },
}

async function verifyGraphOwnership(graphId, world, token, env) {
  const origin = String(env.GRAPH_API_ORIGIN || 'https://knowledge.vegvisr.org').replace(/\/+$/, '')
  const check = await fetch(`${origin}/getknowgraph?id=${encodeURIComponent(graphId)}`, {
    headers: token ? { 'X-API-Token': token } : {},
  })
  const graphWorld = String(check.headers.get('X-Graph-World') || '').toLowerCase()
  if (!check.ok || graphWorld !== world) {
    return {
      ok: false,
      reason: !check.ok
        ? `the graph could not be read with your sign-in (${check.status})`
        : `the graph lives in ${graphWorld || 'another store'}, not ${world}`,
    }
  }
  return { ok: true }
}

async function handleGenerate(request, env, world, host, corsHeaders) {
  try {
    const data = await request.json()
    const { graphId, slug, title, description, ogImage, keywords, graphData, createdByApp } = data || {}
    if (!graphId || !slug || !title || !description) {
      return new Response(
        JSON.stringify({ error: 'Missing required fields: graphId, slug, title, description' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const token = request.headers.get('X-API-Token') || ''
    const check = await verifyGraphOwnership(graphId, world, token, env)
    if (!check.ok) {
      return new Response(
        JSON.stringify({ error: `Not published on ${host}: ${check.reason}.` }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const brand = await fetchWorldBrand(world)
    const canonicalUrl = `https://${host}/graph/${slug}`
    const viewUrl = `https://editor.${world}/view?graphId=${encodeURIComponent(graphId)}`
    const homeUrl = `https://${world}`

    const html = generateStaticHTML({
      graphId,
      slug,
      title,
      description,
      ogImage,
      keywords,
      graphData,
      originDomain: world,
      canonicalUrl,
      siteName: brand.name,
      logoUrl: brand.logoUrl,
      viewUrl,
      homeUrl,
    })

    if (env.SEO_PAGES) {
      const previousSlug = await env.SEO_PAGES.get(mappingKey(host, graphId))
      if (previousSlug && previousSlug !== slug) {
        await env.SEO_PAGES.put(
          pageKey(host, previousSlug),
          JSON.stringify({ graphId, redirectTo: slug, movedAt: new Date().toISOString() })
        )
      }
      const pageData = {
        graphId,
        slug,
        title,
        description,
        ogImage,
        keywords,
        html,
        host,
        world,
        canonicalUrl,
        siteName: brand.name,
        logoUrl: brand.logoUrl,
        viewUrl,
        homeUrl,
        createdByApp: createdByApp || 'world-seo-worker',
        createdAt: new Date().toISOString(),
      }
      await env.SEO_PAGES.put(pageKey(host, slug), JSON.stringify(pageData))
      await env.SEO_PAGES.put(mappingKey(host, graphId), slug)
    }

    return new Response(
      JSON.stringify({ success: true, url: canonicalUrl, slug, store: 'world-seo-worker' }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
}

async function handleDelete(request, env, world, host, corsHeaders) {
  try {
    const token = request.headers.get('X-API-Token') || ''
    if (!token) {
      return new Response(
        JSON.stringify({ error: 'Authentication required (X-API-Token).' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
    const body = await request.json().catch(() => ({}))
    const { graphId, slug: requestedSlug } = body || {}
    if (!graphId) {
      return new Response(
        JSON.stringify({ error: 'Missing required field: graphId' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }
    const check = await verifyGraphOwnership(graphId, world, token, env)
    if (!check.ok) {
      return new Response(
        JSON.stringify({ error: `Not deleted on ${host}: ${check.reason}.` }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      )
    }

    const deletedSlugs = []
    if (env.SEO_PAGES) {
      const mappedSlug = await env.SEO_PAGES.get(mappingKey(host, graphId))
      const slugs = new Set([mappedSlug, requestedSlug].filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().toLowerCase()))
      for (const s of slugs) {
        await env.SEO_PAGES.delete(pageKey(host, s))
        deletedSlugs.push(s)
      }
      await env.SEO_PAGES.delete(mappingKey(host, graphId))
    }

    return new Response(
      JSON.stringify({ success: true, graphId, host, deletedSlugs }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  } catch (error) {
    return new Response(
      JSON.stringify({ error: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    )
  }
}

async function handleMetaByGraphId(env, host, url, corsHeaders) {
  const graphId = (url.searchParams.get('graphId') || '').trim()
  if (!graphId) {
    return new Response(JSON.stringify({ error: 'Missing graphId' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
  const slug = env.SEO_PAGES ? await env.SEO_PAGES.get(mappingKey(host, graphId)) : null
  if (!slug) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
  const stored = await env.SEO_PAGES.get(pageKey(host, slug))
  if (!stored) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
  const pageData = JSON.parse(stored)
  return new Response(
    JSON.stringify({
      graphId: pageData.graphId,
      slug: pageData.slug || slug,
      title: pageData.title,
      description: pageData.description,
      ogImage: pageData.ogImage || null,
    }),
    { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } }
  )
}

async function handleGraphPage(request, env, world, host, url, corsHeaders) {
  const pathToken = url.pathname.split('/graph/')[1] || ''
  const normalizedPath = pathToken.replace(/^\/+|\/+$/g, '')
  const isRawRoute = normalizedPath.endsWith('/raw')
  const slug = isRawRoute ? normalizedPath.slice(0, -4).replace(/\/+$/g, '') : normalizedPath
  if (!slug) return new Response('Not Found', { status: 404, headers: corsHeaders })

  const stored = env.SEO_PAGES ? await env.SEO_PAGES.get(pageKey(host, slug)) : null
  if (!stored) return new Response('Page not found', { status: 404, headers: corsHeaders })

  const pageData = JSON.parse(stored)
  const wantsJson = (url.searchParams.get('format') || '').toLowerCase() === 'json'

  if (pageData.redirectToUrl && !wantsJson) {
    return new Response(null, { status: 301, headers: { ...corsHeaders, Location: `${pageData.redirectToUrl}${isRawRoute ? '/raw' : ''}` } })
  }
  if (pageData.redirectTo && pageData.redirectTo !== slug && !wantsJson) {
    return new Response(null, { status: 301, headers: { ...corsHeaders, Location: `https://${host}/graph/${pageData.redirectTo}${isRawRoute ? '/raw' : ''}` } })
  }
  if (wantsJson) {
    return new Response(
      JSON.stringify({
        graphId: pageData.graphId,
        slug: pageData.slug || slug,
        title: pageData.title,
        description: pageData.description,
        ogImage: pageData.ogImage || null,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } }
    )
  }

  const userAgent = request.headers.get('User-Agent') || ''
  const isCrawler = detectCrawler(userAgent)
  const forceStatic = ['1', 'true', 'yes'].includes((url.searchParams.get('static') || '').toLowerCase())

  if (isRawRoute && pageData.graphId) {
    try {
      const liveGraphData = await fetchLiveGraphData(pageData.graphId, env)
      if (liveGraphData) {
        const rawHtml = generateStaticHTML({
          graphId: pageData.graphId,
          slug: pageData.slug || slug,
          title: pageData.title,
          description: pageData.description,
          ogImage: pageData.ogImage,
          keywords: pageData.keywords,
          graphData: liveGraphData,
          originDomain: world,
          canonicalUrl: pageData.canonicalUrl || `https://${host}/graph/${slug}`,
          siteName: pageData.siteName || world,
          logoUrl: pageData.logoUrl || null,
          viewUrl: pageData.viewUrl || `https://editor.${world}/view?graphId=${encodeURIComponent(pageData.graphId)}`,
          homeUrl: pageData.homeUrl || `https://${world}`,
        })
        return new Response(rawHtml, {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        })
      }
    } catch {
      // fall back to cached KV HTML
    }
  }

  const serveDirect = String(env.SERVE_DIRECT || '').toLowerCase() === 'true'
  if (serveDirect || isCrawler || forceStatic || isRawRoute) {
    return new Response(pageData.html || '', {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': isRawRoute ? 'no-store' : 'public, max-age=3600',
      },
    })
  }

  const targetView = pageData.viewUrl || `https://editor.${world}/view?graphId=${encodeURIComponent(pageData.graphId)}`
  return new Response(null, { status: 302, headers: { ...corsHeaders, Location: targetView } })
}

function detectCrawler(userAgent) {
  const crawlerPatterns = [
    'NotebookLM',
    'facebookexternalhit',
    'Facebot',
    'Twitterbot',
    'LinkedInBot',
    'Slackbot',
    'WhatsApp',
    'Googlebot',
    'Bingbot',
    'Slurp', // Yahoo
    'DuckDuckBot',
    'Baiduspider',
    'YandexBot',
    'crawler',
    'spider',
    'bot',
  ]

  const lowerUA = userAgent.toLowerCase()
  return crawlerPatterns.some(pattern => lowerUA.includes(pattern.toLowerCase()))
}

/**
 * Generate static HTML with SEO and Open Graph tags
 */
function generateStaticHTML(options) {
  const {
    graphId,
    slug,
    title,
    description,
    ogImage,
    keywords,
    graphData,
    originDomain = '',
    maxNodes = Number.POSITIVE_INFINITY,
    maxNodeInfoLength = null,
    includeHiddenNodes = false,
    // Set for a World's own SEO host (seo.<World domain>); otherwise the platform's values.
    canonicalUrl = null,
    siteName: worldSiteName = null,
    logoUrl = null,
    viewUrl = null,
    homeUrl = null,
  } = options

  // Canonical URL on this World's own seo.<domain>.
  const url = canonicalUrl || `https://seo.${originDomain}/graph/${slug}`
  const siteName = escapeHtml(worldSiteName || originDomain)
  const interactiveUrl = viewUrl || `https://editor.${originDomain}/view?graphId=${graphId}`
  const siteHome = homeUrl || `https://${originDomain}`
  const defaultImage = ''

  // Facebook requires minimum 200x200px, recommends 1200x630px for optimal display

  // Ensure we always have a valid, accessible image URL with proper dimensions for Facebook
  // Fall back to the first image found in the graph itself (image node,
  // IMAGEQUOTE background, markdown or inline <img>) when no OG image was
  // picked in the editor - otherwise a graph whose only picture lives inside
  // an IMAGEQUOTE shares with the generic default image.
  const resolvedOgImage = ogImage && ogImage.startsWith('http')
    ? ogImage
    : extractGraphImage(graphData)

  let imageUrl = defaultImage
  if (resolvedOgImage && resolvedOgImage.startsWith('http')) {
    if (resolvedOgImage.includes('vegvisr.imgix.net')) {
      // For imgix URLs, extract the base URL and apply proper OG dimensions
      const baseUrl = resolvedOgImage.split('?')[0] // Remove existing parameters
      imageUrl = `${baseUrl}?w=1200&h=630&fit=crop&auto=compress,format&q=80`
    } else {
      // For non-imgix URLs, use as-is but warn that dimensions might not be optimal
      imageUrl = resolvedOgImage
    }
  }

  // Extract some content from graph data for the page body. Same reading order as the
  // viewers: by node.order, a node without one falling back to its array position.
  const nodes = sortNodesByOrder(graphData?.nodes || [])
  let contentHTML = ''

  // Generate rich HTML content per node type (sanskrit-ord, wnote-node, epost-nyhetsbrev, oppgave/milepael/timeline, images, fulltext)
  const nodesToRender = Number.isFinite(maxNodes) ? nodes.slice(0, maxNodes) : nodes
  let heroImageUrl = ''
  const customNodes = []
  const wrapCustom = (node, fallbackHtml) => {
    const idx = customNodes.length
    customNodes.push(node)
    return `<div class="vn-host" data-vn-idx="${idx}"><div class="seo-fallback">${fallbackHtml}</div></div>`
  }
  nodesToRender.forEach((node) => {
    if (!includeHiddenNodes && node.visible === false) return
    const type = String(node.type || 'fulltext')
    const meta = node.metadata && typeof node.metadata === 'object' ? node.metadata : {}
    const nodeTitle = escapeHtml(node.label || '')
    const rawInfo = typeof maxNodeInfoLength === 'number'
      ? String(node.info || '').substring(0, maxNodeInfoLength)
      : String(node.info || '')

    // Hero / header image node
    if (type === 'markdown-image' || type === 'portfolio-image' || type === 'image') {
      const m = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/.exec(rawInfo)
      const imgSrc = (node.path && /^https?:\/\//.test(node.path) ? node.path : null) || (m ? m[1] : null)
      if (imgSrc) {
        if (!heroImageUrl) {
          heroImageUrl = imgSrc
          return
        }
        contentHTML += `<figure class="node-figure"><img src="${escapeHtml(imgSrc)}" alt="${nodeTitle}" loading="lazy"></figure>`
      }
      return
    }

    // Sanskrit word node (5 layers: Devanagari, akshara/build, sounds/mouth, syllables, roots & meaning)
    if (type === 'sanskrit-ord') {
      const dev = meta.devanagari ? `<div class="sk-dev">${escapeHtml(meta.devanagari)}</div>` : ''
      const trans = meta.meaning?.translation || rawInfo
      const aksharaHtml = Array.isArray(meta.akshara) && meta.akshara.length
        ? `<div class="sk-row"><span class="sk-label">Skrift (akṣara)</span><div class="sk-chips">${meta.akshara.map((a) => `<span class="sk-chip"><strong>${escapeHtml(a.d || '')}</strong> ${escapeHtml(a.iast || '')}</span>`).join('')}</div></div>`
        : ''
      const soundsHtml = Array.isArray(meta.sounds) && meta.sounds.length
        ? `<div class="sk-row"><span class="sk-label">Lyder &amp; munnsted</span><div class="sk-chips">${meta.sounds.map((s) => `<span class="sk-chip"><strong>${escapeHtml(s.d || '')}</strong> ${escapeHtml(s.iast || '')} · <em>${escapeHtml(s.place || '')}</em></span>`).join('')}</div>${meta.mouthNote ? `<p class="sk-note">${escapeHtml(meta.mouthNote)}</p>` : ''}</div>`
        : ''
      const sylHtml = Array.isArray(meta.syllables) && meta.syllables.length
        ? `<div class="sk-row"><span class="sk-label">Stavelser &amp; lengde</span><div class="sk-chips">${meta.syllables.map((s) => `<span class="sk-chip"><strong>${escapeHtml(s.t || '')}</strong> (${escapeHtml(s.weight || '')}${s.matra ? `, ${s.matra} mātrā` : ''})</span>`).join('')}</div>${meta.lengthNote ? `<p class="sk-note">${escapeHtml(meta.lengthNote)}</p>` : ''}</div>`
        : ''
      const rootsHtml = Array.isArray(meta.meaning?.roots) && meta.meaning.roots.length
        ? `<div class="sk-row"><span class="sk-label">Rot &amp; betydning</span><ul class="sk-list">${meta.meaning.roots.map((r) => `<li><strong>${escapeHtml(r.t || '')}</strong> — ${escapeHtml(r.no || '')}${r.cognate ? ` (${escapeHtml(r.cognate)})` : ''}</li>`).join('')}</ul>${meta.meaning?.note ? `<p class="sk-note">${escapeHtml(meta.meaning.note)}</p>` : ''}</div>`
        : (meta.meaning?.note ? `<div class="sk-row"><span class="sk-label">Betydning</span><p class="sk-note">${escapeHtml(meta.meaning.note)}</p></div>` : '')
      const biblHtml = Array.isArray(node.bibl) && node.bibl.length
        ? `<div class="sk-bibl">Kilder: ${node.bibl.map((b) => /^https?:\/\//.test(b) ? `<a href="${escapeHtml(b)}" target="_blank" rel="noopener">${escapeHtml(b)}</a>` : escapeHtml(b)).join(' · ')}</div>`
        : ''

      contentHTML += wrapCustom(node, `
        <section class="graph-node node-sanskrit">
          <div class="sk-head">
            ${dev}
            <div>
              <h2>${nodeTitle}</h2>
              ${trans ? `<p class="sk-trans">${escapeHtml(trans)}</p>` : ''}
            </div>
          </div>
          ${aksharaHtml}${soundsHtml}${sylHtml}${rootsHtml}${biblHtml}
        </section>`)
      return
    }

    // Newsletter node (epost-nyhetsbrev)
    if (type === 'epost-nyhetsbrev') {
      const sub = meta.subject || node.label || 'Nyhetsbrev'
      const metaBits = [meta.from || meta.sender, meta.date || meta.sentAt].filter(Boolean).map(escapeHtml).join(' · ')
      const summary = meta.summary ? `<div class="node-summary">${escapeHtml(meta.summary)}</div>` : ''
      contentHTML += wrapCustom(node, `
        <section class="graph-node node-newsletter">
          <div class="node-kicker">Nyhetsbrev${metaBits ? ` · ${metaBits}` : ''}</div>
          <h2>${escapeHtml(sub)}</h2>
          ${summary}
          <div class="node-body">${renderNodeInfo(rawInfo)}</div>
        </section>`)
      return
    }

    // Plan / task / milestone / timeline event nodes
    if (type === 'oppgave' || type === 'project-timeline-event' || type.startsWith('milepael-')) {
      const status = meta.status ? `<span class="badge badge-${escapeHtml(String(meta.status).toLowerCase())}">${escapeHtml(meta.status)}</span>` : ''
      const bits = [meta.date, meta.ansvarlig, meta.oppdatert ? `Oppdatert ${meta.oppdatert}` : ''].filter(Boolean).map(escapeHtml).join(' · ')
      contentHTML += wrapCustom(node, `
        <section class="graph-node node-plan">
          <div class="node-kicker">${status}${bits ? ` <span>${bits}</span>` : ''}</div>
          <h2>${nodeTitle}</h2>
          <div class="node-body">${renderNodeInfo(rawInfo)}</div>
        </section>`)
      return
    }

    // Reflection / note node (wnote-node)
    if (type === 'wnote-node') {
      const bits = [meta.kind, meta.author, meta.date].filter(Boolean).map(escapeHtml).join(' · ')
      contentHTML += wrapCustom(node, `
        <section class="graph-node node-wnote">
          ${bits ? `<div class="node-kicker">${bits}</div>` : ''}
          <h2>${nodeTitle}</h2>
          <div class="node-body">${renderNodeInfo(rawInfo)}</div>
        </section>`)
      return
    }

    // Default / fulltext (or any other custom node type)
    if (node.label || rawInfo.trim()) {
      const block = `
        <section class="graph-node">
          ${nodeTitle ? `<h2>${nodeTitle}</h2>` : ''}
          <div class="node-body">${renderNodeInfo(rawInfo)}</div>
        </section>`
      contentHTML += type !== 'fulltext' ? wrapCustom(node, block) : block
    }
  })

  const createdBy = graphData?.metadata?.createdBy || siteName || ''
  const createdDate = graphData?.metadata?.createdAt || new Date().toISOString()

  const structuredData = {
    "@context": "https://schema.org",
    "@type": "Article",
    "headline": title,
    "description": description,
    ...(imageUrl ? { "image": imageUrl } : {}),
    "datePublished": createdDate,
    "author": { "@type": "Person", "name": createdBy },
    "publisher": {
      "@type": "Organization",
      "name": siteName,
      ...(logoUrl ? { "logo": { "@type": "ImageObject", "url": logoUrl } } : {})
    },
    "mainEntityOfPage": { "@type": "WebPage", "@id": url }
  }

  const finalHero = heroImageUrl || resolvedOgImage || ''

  return `<!DOCTYPE html>
<html lang="no">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)} | ${siteName}</title>
  <meta name="title" content="${escapeHtml(title)}">
  <meta name="description" content="${escapeHtml(description)}">
  ${keywords ? `<meta name="keywords" content="${escapeHtml(keywords)}">` : ''}
  <meta name="author" content="${escapeHtml(createdBy)}">

  <meta property="og:type" content="article">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  ${imageUrl ? `<meta property="og:image" content="${imageUrl}"><meta property="og:image:secure_url" content="${imageUrl}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">` : ''}
  <meta property="og:site_name" content="${siteName}">

  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  ${imageUrl ? `<meta name="twitter:image" content="${imageUrl}">` : ''}

  <link rel="canonical" href="${url}">
  <script type="application/ld+json">${JSON.stringify(structuredData)}</script>

  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      line-height: 1.7;
      color: #1e293b;
      background: #f8fafc;
      padding: 0 1rem 4rem;
    }
    .topbar {
      max-width: 820px;
      margin: 0 auto;
      padding: 1.25rem 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      font-size: 0.9rem;
    }
    .topbar a { color: #4f6d7a; text-decoration: none; font-weight: 600; }
    .topbar a:hover { text-decoration: underline; }
    .topbar .open-editor {
      padding: 0.45rem 0.9rem;
      border-radius: 999px;
      background: #4f6d7a;
      color: #fff;
      font-size: 0.85rem;
    }
    .topbar .open-editor:hover { background: #3b5561; text-decoration: none; }
    article.container {
      max-width: 820px;
      margin: 0 auto;
      background: #fff;
      border-radius: 14px;
      box-shadow: 0 1px 3px rgba(15,23,42,0.06), 0 8px 24px rgba(15,23,42,0.05);
      overflow: hidden;
    }
    .hero { width: 100%; max-height: 420px; object-fit: cover; display: block; }
    .inner { padding: 2.25rem 2.25rem 2.5rem; }
    header { margin-bottom: 1.75rem; }
    h1 { font-size: 2.15rem; line-height: 1.2; color: #0f172a; margin-bottom: 0.65rem; letter-spacing: -0.015em; }
    .meta-info { color: #64748b; font-size: 0.9rem; display: flex; flex-wrap: wrap; gap: 0.9rem; }
    .description {
      font-size: 1.08rem;
      color: #334155;
      background: #f1f5f9;
      border-left: 4px solid #4f6d7a;
      padding: 1rem 1.25rem;
      border-radius: 6px;
      margin-bottom: 2rem;
    }
    .graph-node { margin-bottom: 1.75rem; padding: 1.4rem 1.5rem; background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; }
    .graph-node h2 { font-size: 1.3rem; color: #0f172a; margin-bottom: 0.75rem; }
    .graph-node h3 { font-size: 1.08rem; color: #1e293b; margin: 1.1rem 0 0.4rem; }
    .graph-node h4 { font-size: 1rem; color: #334155; margin: 0.9rem 0 0.35rem; }
    .node-body p { margin-bottom: 0.85rem; color: #334155; }
    .node-body p:last-child { margin-bottom: 0; }
    .node-body ul { margin: 0.5rem 0 0.9rem 1.35rem; color: #334155; }
    .node-body li { margin-bottom: 0.35rem; }
    .node-body blockquote { border-left: 3px solid #94a3b8; padding: 0.4rem 1rem; margin: 0.9rem 0; color: #475569; background: #f8fafc; border-radius: 4px; }
    .node-body a { color: #2b6cb0; text-decoration: underline; }
    .node-figure { margin: 1.25rem 0; }
    .node-figure img { width: 100%; border-radius: 8px; display: block; }
    .node-kicker { font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.04em; color: #64748b; margin-bottom: 0.5rem; display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; }
    .node-wnote { background: #f8fafc; border-left: 4px solid #4f6d7a; }
    .node-sanskrit { background: #fbfcfd; border-color: #cbd5e1; }
    .sk-head { display: flex; align-items: center; gap: 1.25rem; margin-bottom: 1.1rem; flex-wrap: wrap; }
    .sk-dev { font-size: 2.8rem; line-height: 1.1; color: #0f172a; background: #eef2f6; padding: 0.4rem 0.9rem; border-radius: 10px; }
    .sk-trans { color: #475569; font-size: 1.05rem; }
    .sk-row { margin-top: 0.95rem; padding-top: 0.85rem; border-top: 1px solid #e2e8f0; }
    .sk-label { display: block; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; margin-bottom: 0.45rem; font-weight: 600; }
    .sk-chips { display: flex; flex-wrap: wrap; gap: 0.45rem; }
    .sk-chip { background: #f1f5f9; border: 1px solid #e2e8f0; border-radius: 6px; padding: 0.25rem 0.6rem; font-size: 0.9rem; color: #1e293b; }
    .sk-note { margin-top: 0.5rem; color: #475569; font-size: 0.95rem; }
    .sk-list { margin: 0.35rem 0 0 1.25rem; color: #334155; }
    .sk-bibl { margin-top: 0.9rem; font-size: 0.82rem; color: #64748b; word-break: break-word; }
    .sk-bibl a { color: #4f6d7a; }
    .node-summary { background: #f1f5f9; padding: 0.75rem 1rem; border-radius: 6px; margin-bottom: 0.9rem; color: #334155; font-size: 0.95rem; }
    .badge { display: inline-block; padding: 0.15rem 0.55rem; border-radius: 999px; font-size: 0.75rem; font-weight: 600; background: #e2e8f0; color: #334155; }
    .badge-ferdig, .badge-done { background: #dcfce7; color: #166534; }
    .badge-pågår, .badge-doing { background: #fef3c7; color: #92400e; }
    footer {
      max-width: 820px;
      margin: 1.75rem auto 0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 0.75rem;
      font-size: 0.88rem;
      color: #64748b;
    }
    footer a { color: #4f6d7a; text-decoration: none; }
    footer a:hover { text-decoration: underline; }
    @media (max-width: 640px) {
      .inner { padding: 1.5rem 1.25rem; }
      h1 { font-size: 1.65rem; }
      .sk-dev { font-size: 2.1rem; }
    }
  </style>
</head>
<body>
  <nav class="topbar">
    <a href="${escapeHtml(siteHome)}">${siteName}</a>
    <a href="${escapeHtml(interactiveUrl)}" class="open-editor">Åpne interaktiv graf →</a>
  </nav>
  <article class="container">
    ${finalHero ? `<img class="hero" src="${escapeHtml(finalHero)}" alt="${escapeHtml(title)}">` : ''}
    <div class="inner">
      <header>
        <h1>${escapeHtml(title)}</h1>
        <div class="meta-info">
          <span>${siteName}</span>
          <span>${formatDate(createdDate)}</span>
        </div>
      </header>
      <div class="description">${escapeHtml(description)}</div>
      <div class="graph-content">${contentHTML}</div>
    </div>
  </article>
  <footer>
    <span>${siteName}</span>
    <span><a href="${escapeHtml(interactiveUrl)}">Åpne i interaktiv grafvisning →</a></span>
  </footer>
  ${customNodes.length ? `<script id="vn-data" type="application/json">${JSON.stringify(customNodes).replace(/</g, '\\u003c')}</script>
  <script src="https://api.vegvisr.org/components/vegvisr-node.js" defer></script>
  <script>
    (function () {
      var world = ${JSON.stringify(originDomain || '')};
      var raw = document.getElementById('vn-data');
      if (!raw) return;
      var nodes = [];
      try { nodes = JSON.parse(raw.textContent || '[]'); } catch (e) { return; }
      if (!nodes.length) return;
      function mount() {
        if (!window.VegvisrNode || !customElements.get('vegvisr-node')) return;
        window.VegvisrNode.approvedTypes(undefined, world).then(function (types) {
          document.querySelectorAll('.vn-host[data-vn-idx]').forEach(function (host) {
            var n = nodes[Number(host.getAttribute('data-vn-idx'))];
            if (!n || !types || !types.has(n.type)) return;
            var el = document.createElement('vegvisr-node');
            el.style.display = 'block';
            el.style.marginBottom = '1.75rem';
            el.world = world;
            el.theme = 'light';
            el.node = n;
            var fb = host.querySelector('.seo-fallback');
            if (fb) fb.style.display = 'none';
            host.appendChild(el);
          });
        }).catch(function () {});
      }
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { customElements.whenDefined('vegvisr-node').then(mount); });
      } else {
        customElements.whenDefined('vegvisr-node').then(mount);
      }
    })();
  </script>` : ''}
</body>
</html>`
}

function renderNodeInfo(info) {
  const source = String(info || '')
  if (!source.trim()) return ''

  const imageQuoteRegex = /\[IMAGEQUOTE\s*([^\]]*)\]([\s\S]*?)\[END\s+IMAGEQUOTE\]/gi
  let html = ''
  let lastIndex = 0
  let match

  while ((match = imageQuoteRegex.exec(source)) !== null) {
    html += renderPlainText(source.slice(lastIndex, match.index))
    html += renderImageQuote(match[1], match[2])
    lastIndex = match.index + match[0].length
  }
  html += renderPlainText(source.slice(lastIndex))

  return html
}

/**
 * Escape a run of text and wrap its blank-line-separated blocks in <p>.
 */
function formatInlineMd(escaped) {
  return escaped
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, '<figure class="node-figure"><img src="$2" alt="$1" loading="lazy"></figure>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
}

function renderPlainText(text) {
  return String(text || '')
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const lines = block.split(/\n/)
      if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
        return '<ul>' + lines.map((l) => `<li>${formatInlineMd(escapeHtml(l.replace(/^\s*[-*]\s+/, '')))}</li>`).join('') + '</ul>'
      }
      if (lines.every((l) => /^\s*>\s?/.test(l))) {
        return `<blockquote>${lines.map((l) => formatInlineMd(escapeHtml(l.replace(/^\s*>\s?/, '')))).join('<br>')}</blockquote>`
      }
      const h3 = /^###\s+(.+)$/.exec(block)
      if (h3) return `<h4>${formatInlineMd(escapeHtml(h3[1]))}</h4>`
      const h2 = /^##\s+(.+)$/.exec(block)
      if (h2) return `<h3>${formatInlineMd(escapeHtml(h2[1]))}</h3>`
      const h1 = /^#\s+(.+)$/.exec(block)
      if (h1) return `<h3>${formatInlineMd(escapeHtml(h1[1]))}</h3>`
      return `<p>${lines.map((l) => formatInlineMd(escapeHtml(l))).join('<br>')}</p>`
    })
    .join('\n')
}

/**
 * Parse IMAGEQUOTE params - parity with parseImageQuoteParams in the editor
 * and GNewDefaultNode: key:'value' | key:"value" | key:value pairs.
 */
function parseImageQuoteParams(params) {
  const parsed = {}
  const regex = /(\w+):\s*(?:'([^']*)'|"([^"]*)"|([^\s]+))/g
  let m
  while ((m = regex.exec(String(params || ''))) !== null) {
    parsed[m[1]] = m[2] || m[3] || m[4] || ''
  }
  return parsed
}

/**
 * Render one IMAGEQUOTE as a <figure> with a REAL <img> (crawlable by image
 * search, unlike a CSS background) plus the quote text as live text.
 */
function renderImageQuote(params, content) {
  const p = parseImageQuoteParams(params)
  const text = String(content || '').trim()
  const image = p.backgroundImage && /^https?:\/\//i.test(p.backgroundImage) ? p.backgroundImage : ''

  const figureStyle = [
    `aspect-ratio: ${p.aspectRatio || '16/9'}`,
    `width: ${p.width || '100%'}`,
    p.height && p.height !== 'auto' ? `height: ${p.height}` : null,
  ].filter(Boolean).join('; ')

  const quoteStyle = [
    `text-align: ${p.textAlign || 'center'}`,
    `padding: ${p.padding || '2rem'}`,
    `font-size: ${p.fontSize || '1.5rem'}`,
  ].join('; ')

  const alt = text ? text.substring(0, 120) : 'Quote background image'
  // No loading="lazy": this page exists for crawlers, and a hero image that
  // only loads on scroll is an image a crawler may never fetch.
  const img = image
    ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(alt)}">`
    : ''
  const cite = p.cited
    ? `<cite class="image-quote-cite">&mdash; ${escapeHtml(p.cited)}</cite>`
    : ''

  return `<figure class="image-quote" style="${figureStyle}">${img}<blockquote style="${quoteStyle}">${escapeHtml(text)}</blockquote>${cite}</figure>`
}

function sortNodesByOrder(nodes) {
  return nodes
    .map((n, i) => ({ n, key: Number(n && n.order) > 0 ? Number(n.order) : i + 1, i }))
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((x) => x.n)
}

/**
 * Find the first usable image in a graph, for og:image fallback. Checks image
 * nodes, IMAGEQUOTE backgrounds, markdown images and inline <img> tags, in
 * node order.
 */
function extractGraphImage(graphData) {
  const nodes = sortNodesByOrder(graphData?.nodes || [])

  const imageNode = nodes.find(n => n?.type === 'image' && typeof n.path === 'string' && n.path.startsWith('http'))
  if (imageNode) return imageNode.path

  for (const node of nodes) {
    const info = String(node?.info || '')
    if (!info) continue

    const quoteMatch = info.match(/\[IMAGEQUOTE\s*([^\]]*)\]/i)
    if (quoteMatch) {
      const bg = parseImageQuoteParams(quoteMatch[1]).backgroundImage
      if (bg && /^https?:\/\//i.test(bg)) return bg
    }

    const mdMatch = info.match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)/i)
    if (mdMatch) return mdMatch[1]

    const htmlMatch = info.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i)
    if (htmlMatch) return htmlMatch[1]
  }

  for (const node of nodes) {
    if (typeof node?.path === 'string' && /^https?:\/\/.*\.(jpg|jpeg|png|gif|webp|svg)(\?|$)/i.test(node.path)) {
      return node.path
    }
  }

  return ''
}

/**
 * Escape HTML special characters
 */
function escapeHtml(text) {
  if (!text) return ''
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

/**
 * Format date for display
 */
function formatDate(dateString) {
  try {
    const date = new Date(dateString)
    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    })
  } catch {
    return 'Unknown date'
  }
}
