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

  if (isCrawler || forceStatic || isRawRoute) {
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

  // Generate HTML content from nodes
  const nodesToRender = Number.isFinite(maxNodes) ? nodes.slice(0, maxNodes) : nodes
  nodesToRender.forEach(node => {
    if (includeHiddenNodes || node.visible !== false) {
      const nodeTitle = escapeHtml(node.label || '')
      // Truncate the SOURCE (not the rendered HTML) so a cut never lands
      // inside an element's markup or inside a generated tag.
      const rawInfo = typeof maxNodeInfoLength === 'number'
        ? String(node.info || '').substring(0, maxNodeInfoLength)
        : node.info || ''
      const nodeInfo = renderNodeInfo(rawInfo)

      contentHTML += `
        <section class="graph-node">
          <h2>${nodeTitle}</h2>
          ${nodeInfo}
        </section>
      `
    }
  })

  const createdBy = graphData?.metadata?.createdBy || 'Unknown'
  const createdDate = graphData?.metadata?.createdAt || new Date().toISOString()

  // JSON-LD structured data
  const structuredData = {
    "@context": "https://schema.org",
    "@type": "Article",
    "headline": title,
    "description": description,
    "image": imageUrl,
    "datePublished": createdDate,
    "author": {
      "@type": "Person",
      "name": createdBy
    },
    "publisher": {
      "@type": "Organization",
      "name": siteName,
      "logo": {
        "@type": "ImageObject",
        "url": logoUrl || "https://www.vegvisr.org/favicon.ico"
      }
    },
    "mainEntityOfPage": {
      "@type": "WebPage",
      "@id": url
    }
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">

  <!-- Primary Meta Tags -->
  <title>${escapeHtml(title)} | ${siteName}</title>
  <meta name="title" content="${escapeHtml(title)}">
  <meta name="description" content="${escapeHtml(description)}">
  ${keywords ? `<meta name="keywords" content="${escapeHtml(keywords)}">` : ''}
  <meta name="author" content="${escapeHtml(createdBy)}">

  <!-- Open Graph / Facebook -->
  <meta property="og:type" content="article">
  <meta property="og:url" content="${url}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:image" content="${imageUrl}">
  <meta property="og:image:secure_url" content="${imageUrl}">
  <meta property="og:image:type" content="image/jpeg">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${escapeHtml(title)} - ${siteName}">
  <meta property="og:site_name" content="${siteName}">
  <meta property="og:locale" content="en_US">
  <meta property="fb:app_id" content="1234567890123456">

  <!-- Twitter -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:url" content="${url}">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">
  <meta name="twitter:image" content="${imageUrl}">
  <meta name="twitter:image:alt" content="${escapeHtml(title)} - ${siteName}">

  <!-- LinkedIn -->

  <!-- Canonical URL -->
  <link rel="canonical" href="${url}">

  <!-- Structured Data -->
  <script type="application/ld+json">
  ${JSON.stringify(structuredData, null, 2)}
  </script>

  <style>
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }

    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      line-height: 1.6;
      color: #2c3e50;
      background: #f8f9fa;
      padding: 2rem 1rem;
    }

    .container {
      max-width: 1200px;
      margin: 0 auto;
      background: white;
      padding: 2rem;
      border-radius: 12px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.1);
    }

    header {
      border-bottom: 3px solid #667eea;
      padding-bottom: 1.5rem;
      margin-bottom: 2rem;
    }

    h1 {
      font-size: 2.5rem;
      color: #2c3e50;
      margin-bottom: 1rem;
      font-weight: 700;
    }

    .meta-info {
      display: flex;
      gap: 1.5rem;
      color: #6c757d;
      font-size: 0.95rem;
    }

    .description {
      font-size: 1.125rem;
      color: #495057;
      line-height: 1.8;
      margin-bottom: 2rem;
      padding: 1.5rem;
      background: #f8f9fa;
      border-left: 4px solid #667eea;
      border-radius: 6px;
    }

    .graph-content {
      margin-top: 2rem;
    }

    .graph-node {
      margin-bottom: 2rem;
      padding: 1.5rem;
      background: #f8f9fa;
      border-radius: 8px;
      border: 1px solid #dee2e6;
    }

    .graph-node h2 {
      font-size: 1.5rem;
      color: #2c3e50;
      margin-bottom: 1rem;
      font-weight: 600;
    }

    .graph-node p {
      color: #495057;
      line-height: 1.7;
    }

    .image-quote {
      position: relative;
      display: block;
      margin: 1.5rem 0;
      border-radius: 8px;
      overflow: hidden;
      min-height: 200px;
      background: #2c3e50;
    }

    .image-quote img {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }

    .image-quote blockquote {
      position: relative;
      z-index: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
      min-height: 200px;
      margin: 0;
      border: 0;
      color: #fff;
      font-weight: 600;
      text-shadow: 2px 2px 4px rgba(0,0,0,0.7);
    }

    .image-quote .image-quote-cite {
      position: absolute;
      z-index: 1;
      bottom: 10px;
      right: 15px;
      color: #fff;
      font-size: 0.9rem;
      font-style: normal;
      opacity: 0.9;
      text-shadow: 2px 2px 4px rgba(0,0,0,0.7);
    }

    .cta-section {
      margin-top: 3rem;
      padding: 2rem;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      border-radius: 12px;
      text-align: center;
      color: white;
    }

    .cta-section h3 {
      margin-bottom: 1rem;
      font-size: 1.75rem;
    }

    .cta-button {
      display: inline-block;
      padding: 1rem 2rem;
      background: white;
      color: #667eea;
      text-decoration: none;
      border-radius: 8px;
      font-weight: 600;
      transition: transform 0.2s;
      margin-top: 1rem;
    }

    .cta-button:hover {
      transform: translateY(-2px);
      box-shadow: 0 4px 12px rgba(0,0,0,0.2);
    }

    footer {
      margin-top: 3rem;
      padding-top: 2rem;
      border-top: 1px solid #dee2e6;
      text-align: center;
      color: #6c757d;
      font-size: 0.9rem;
    }

    @media (max-width: 768px) {
      body {
        padding: 1rem 0.5rem;
      }

      .container {
        padding: 1.5rem;
      }

      h1 {
        font-size: 1.75rem;
      }

      .meta-info {
        flex-direction: column;
        gap: 0.5rem;
      }
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>${escapeHtml(title)}</h1>
      <div class="meta-info">
        <span>📝 By ${escapeHtml(createdBy)}</span>
        <span>📅 ${formatDate(createdDate)}</span>
        <span>🔗 Knowledge Graph</span>
      </div>
    </header>

    <div class="description">
      ${escapeHtml(description)}
    </div>

    ${contentHTML ? `
    <div class="graph-content">
      <h2 style="margin-bottom: 1.5rem; color: #2c3e50;">Content Overview</h2>
      ${contentHTML}
      ${nodes.length > 5 ? `<p style="color: #6c757d; font-style: italic; margin-top: 1rem;">+ ${nodes.length - 5} more nodes in the interactive version...</p>` : ''}
    </div>
    ` : ''}

    <div class="cta-section">
      <h3>🎯 Explore the Interactive Knowledge Graph</h3>
      <p>This is a static preview for search engines and social media. View the full interactive version with all features, visualizations, and connections.</p>
      <a href="${escapeHtml(interactiveUrl)}" class="cta-button">
        View Interactive Graph →
      </a>
    </div>

    <footer>
      <p>Powered by <strong>${siteName}</strong> - Visual Knowledge Management</p>
      <p style="margin-top: 0.5rem;">
        <a href="${escapeHtml(siteHome)}" style="color: #667eea; text-decoration: none;">Home</a>${homeUrl ? '' : ` •
        <a href="https://${originDomain}/about" style="color: #667eea; text-decoration: none;">About</a>`}
      </p>
    </footer>
  </div>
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
function renderPlainText(text) {
  return String(text || '')
    .split(/\n\s*\n/)
    .map(block => block.trim())
    .filter(Boolean)
    .map(block => `<p>${escapeHtml(block)}</p>`)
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
