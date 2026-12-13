// REFERENCE COPY of template:brand-proxy in WORLD_TEMPLATES KV, as deployed 2026-12-09 (seo.<World domain> served locally from the World's own HTML_PAGES KV under seo:graph:<slug>, with /__seo/publish, /__seo/unpublish, /sitemap.xml, /robots.txt, /health — zero platform seo-worker proxying; 2026-11-08: graph/API data paths to knowledge/api.vegvisr.org when passing through to the vegvisr.org app; 2026-10-27: World brand fallback brand:<parent> on /branding.json; 2026-10-26: contacts origin added; editor origin 2026-10-15).
// The KV key is the SOURCE — deploy_world_proxy reads it, not this file. This copy exists because
// that template once drifted seven months from any reviewable source, and a change nobody can read
// is a change nobody can check. Update BOTH when changing the proxy, and keep the KV backup key
// (template:brand-proxy.backup-<date>) so a rollback is one put away.
//
// Existing World proxies keep running the script they were deployed with: a change here reaches a
// World only when deploy_world_proxy runs for it again.

// Serve-time injection: if a published page contains a contact-form marker
// (data-vegvisr-contact) but not yet the component script, inject it so the
// SSOT web component (served from the Component Registry graph) mounts live.
// Idempotent; no-op for pages without the marker. Mirrors brand-worker.
const injectContactFormScript = (html) => {
  if (!html || html.indexOf('data-vegvisr-contact') === -1) return html;
  if (html.indexOf('/components/contact-form.js') !== -1) return html;
  const tag =
    '<script src="https://api.vegvisr.org/components/contact-form.js" defer></script>';
  if (html.indexOf('</body>') !== -1) return html.replace('</body>', tag + '</body>');
  return html + tag;
};

// A published page is a public snapshot read from KV — identical bytes for every caller, no
// cookies or auth consulted — so any origin may READ it. Without these headers a component on
// another origin cannot fetch a site's page to discover its <link rel="icon">: the browser
// blocks the response even though the page is public to anyone with the URL (2026-08-21).
const CORS_READ_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

// www.<host> falls back to the apex key, matching how pages are published.
const htmlKeysFor = (hostname) => {
  const keys = [`html:${hostname}`];
  if (hostname.startsWith('www.')) keys.push(`html:${hostname.replace(/^www\./, '')}`);
  return keys;
};

// These hosts have no /favicon.ico — the icon is declared ONLY in <link rel="...icon"> tags in
// the head, at an arbitrary URL. Parsed with HTMLRewriter, which is native to Workers, rather
// than a regex, so attribute order and quoting can't break it.
const extractIcons = async (html, hostname) => {
  const icons = [];
  const rewriter = new HTMLRewriter().on('link', {
    element(el) {
      const rel = String(el.getAttribute('rel') || '').toLowerCase();
      if (!/(^|[\s-])icon(\s|$)/.test(rel)) return;
      const href = String(el.getAttribute('href') || '').trim();
      if (!href) return;
      let abs = href;
      try {
        abs = new URL(href, `https://${hostname}/`).href;
      } catch {}
      const sizes = el.getAttribute('sizes') || null;
      const px = sizes
        ? Math.max(0, ...String(sizes).toLowerCase().split(/\s+/).map((s) => parseInt(s, 10) || 0))
        : 0;
      icons.push({ rel, href: abs, sizes, type: el.getAttribute('type') || null, px });
    },
  });
  await rewriter.transform(new Response(html)).arrayBuffer();
  return icons;
};

// A raster icon beats apple-touch beats mask-icon (mask-icon is a monochrome SVG silhouette and
// renders as a black blob in a nav bar); within a tier the largest declared size wins.
const pickBestIcon = (icons) => {
  const rank = (i) => (i.rel.includes('mask') ? 0 : i.rel.includes('apple') ? 1 : 2);
  return [...icons].sort((a, b) => rank(b) - rank(a) || b.px - a.px)[0] || null;
};

export default {
  async fetch(request, env) {
    const defaultOrigin = env.DEFAULT_ORIGIN || env.TARGET_ORIGIN;
    if (!defaultOrigin) {
      return new Response('Missing DEFAULT_ORIGIN', { status: 500 });
    }

    // editor.<World domain> serves the knowledge-graph editor under the World's own name (G8,
    // 2026-10-15). The editor reads /branding.json from this same host for its look, so the
    // World's BRAND_CONFIG brand:editor.<domain> dresses it; the editor's data calls go to
    // knowledge.vegvisr.org with the signed-in user's token either way.
    const appOrigins = {
      aichat: env.APP_AICHAT_ORIGIN,
      connect: env.APP_CONNECT_ORIGIN,
      photos: env.APP_PHOTOS_ORIGIN,
      editor: env.APP_EDITOR_ORIGIN || 'https://editor.vegvisr.org',
      // contacts.<World domain> serves the Contacts app (2026-10-26); in a World it shows only that
      // World's contact list, stored in the World's own database.
      contacts: env.APP_CONTACTS_ORIGIN || 'https://contacts.vegvisr.org',
      // seo.<World domain> serves the World's SEO pages (/graph/<slug>) from seo-worker (2026-12-04).
      // seo-worker reads x-original-hostname to pick the World's own pages, canonical on this host.
      seo: env.APP_SEO_ORIGIN || 'https://seo.vegvisr.org'
    };

    const url = new URL(request.url);
    let targetOrigin = defaultOrigin;

    const jsonResponse = (payload, status = 200) => {
      return new Response(JSON.stringify(payload), {
        status,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-Publish-Token',
        }
      });
    };

    // Verify an X-Publish-Token minted by api-worker's /api/html/publish-token
    // (HS256 JWT, mirrors html-publish-token.js signToken).
    const verifyPublishToken = async (token, secret) => {
      try {
        const [headerB64, payloadB64, sigB64] = String(token || '').split('.');
        if (!headerB64 || !payloadB64 || !sigB64) return null;
        const data = `${headerB64}.${payloadB64}`;
        const key = await crypto.subtle.importKey(
          'raw',
          new TextEncoder().encode(secret),
          { name: 'HMAC', hash: 'SHA-256' },
          false,
          ['verify'],
        );
        const b64ToBytes = (s) => {
          const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '=='.slice(0, (4 - (s.length % 4)) % 4));
          const out = new Uint8Array(b.length);
          for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
          return out;
        };
        const ok = await crypto.subtle.verify('HMAC', key, b64ToBytes(sigB64), new TextEncoder().encode(data));
        if (!ok) return null;
        const claims = JSON.parse(new TextDecoder().decode(b64ToBytes(payloadB64)));
        if (!claims || (claims.exp && Math.floor(Date.now() / 1000) > Number(claims.exp))) return null;
        return claims;
      } catch {
        return null;
      }
    };

    if (url.pathname === '/__html/publish') {
      if (request.method === 'OPTIONS') {
        return jsonResponse({ ok: true });
      }
      if (request.method !== 'POST') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
      }
      if (!env.HTML_PAGES) {
        return jsonResponse({ ok: false, error: 'HTML_PAGES binding missing' }, 500);
      }
      if (!env.HTML_PUBLISH_SECRET) {
        return jsonResponse({ ok: false, error: 'HTML_PUBLISH_SECRET not configured' }, 500);
      }

      let payload = null;
      try {
        payload = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400);
      }

      const claims = await verifyPublishToken(request.headers.get('X-Publish-Token'), env.HTML_PUBLISH_SECRET);
      if (!claims) {
        return jsonResponse({ ok: false, error: 'Invalid or missing publish token' }, 401);
      }
      const claimHost = String(claims.hostname || '').trim().toLowerCase();
      const bodyHost = String(payload?.hostname || '').trim().toLowerCase();
      if (!claimHost || claimHost !== bodyHost) {
        return jsonResponse({ ok: false, error: 'Publish token is not scoped to this hostname' }, 403);
      }

      const hostname = String(payload?.hostname || '').trim().toLowerCase();
      const rawPath = String(payload?.path || '').trim();
      const pagePath = (() => {
        if (!rawPath || rawPath === '/') return '';
        const c = ('/' + rawPath.split(/[?#]/)[0].replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/')).toLowerCase();
        return c !== '/' && !c.includes('..') && /^\/[a-z0-9/_-]+$/.test(c) ? c : '';
      })();
      const html = String(payload?.html || '');
      const overwrite = Boolean(payload?.overwrite);
      if (!hostname || !html) {
        return jsonResponse({ ok: false, error: 'hostname and html are required' }, 400);
      }
      if (rawPath && rawPath !== '/' && !pagePath) {
        return jsonResponse({ ok: false, error: 'Invalid path (use letters, digits, hyphens, underscores, slashes)' }, 400);
      }

      const key = pagePath ? `html:${hostname}${pagePath}` : `html:${hostname}`;
      const existing = await env.HTML_PAGES.get(key);
      if (existing && !overwrite) {
        return jsonResponse(
          { ok: false, error: 'Content already exists', exists: true, hostname, path: pagePath || '/' },
          409,
        );
      }

      // Get graphId/nodeId from payload, or extract from HTML content as fallback
      let graphId = String(payload?.graphId || '');
      let nodeId = String(payload?.nodeId || '');
      if (!graphId) {
        const graphMatch = html.match(/const\s+GRAPH_ID\s*=\s*['"]([^'"]+)['"]/);
        if (graphMatch) graphId = graphMatch[1];
      }
      if (!nodeId) {
        const nodeMatch = html.match(/const\s+NODE_ID\s*=\s*['"]([^'"]+)['"]/);
        if (nodeMatch) nodeId = nodeMatch[1];
      }
      await env.HTML_PAGES.put(key, html, {
        metadata: { graphId, nodeId, path: pagePath || '/', publishedAt: new Date().toISOString(), publishedBy: claims.uid || null }
      });
      return jsonResponse({ ok: true, hostname, path: pagePath || '/' });
    }

    if (url.pathname === '/__html/check') {
      if (request.method === 'OPTIONS') {
        return jsonResponse({ ok: true });
      }
      if (request.method !== 'GET') {
        return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
      }
      if (!env.HTML_PAGES) {
        return jsonResponse({ ok: false, error: 'HTML_PAGES binding missing' }, 500);
      }

      const hostname = String(url.searchParams.get('hostname') || '').trim().toLowerCase();
      if (!hostname) {
        return jsonResponse({ ok: false, error: 'hostname is required' }, 400);
      }
      const rawPath = String(url.searchParams.get('path') || '').trim();
      const pagePath = rawPath && rawPath !== '/'
        ? ('/' + rawPath.split(/[?#]/)[0].replace(/^\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/')).toLowerCase()
        : '';
      const key = pagePath && !pagePath.includes('..') && /^\/[a-z0-9/_-]+$/.test(pagePath)
        ? `html:${hostname}${pagePath}`
        : `html:${hostname}`;

      const { value: existing, metadata } = await env.HTML_PAGES.getWithMetadata(key);
      return jsonResponse({ ok: true, hostname, path: pagePath || '/', exists: Boolean(existing), metadata: metadata || null });
    }

    // World-owned SEO publish/unpublish: stores static SEO pages directly in this World's own
    // HTML_PAGES KV under seo:graph:<slug> and seo:map:<graphId>, authenticated by the same
    // HS256 X-Publish-Token (HTML_PUBLISH_SECRET) used by /__html/publish.
    if (url.pathname === '/__seo/publish' || url.pathname === '/__seo/unpublish') {
      if (request.method === 'OPTIONS') return jsonResponse({ ok: true });
      if (request.method !== 'POST') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
      if (!env.HTML_PAGES) return jsonResponse({ ok: false, error: 'HTML_PAGES binding missing' }, 500);
      if (!env.HTML_PUBLISH_SECRET) return jsonResponse({ ok: false, error: 'HTML_PUBLISH_SECRET not configured' }, 500);

      let payload = null;
      try {
        payload = await request.json();
      } catch {
        return jsonResponse({ ok: false, error: 'Invalid JSON body' }, 400);
      }

      const claims = await verifyPublishToken(request.headers.get('X-Publish-Token'), env.HTML_PUBLISH_SECRET);
      if (!claims) return jsonResponse({ ok: false, error: 'Invalid or missing publish token' }, 401);
      const claimHost = String(claims.hostname || '').trim().toLowerCase();
      const bodyHost = String(payload?.hostname || url.hostname || '').trim().toLowerCase();
      if (!claimHost || claimHost !== bodyHost || !bodyHost.startsWith('seo.')) {
        return jsonResponse({ ok: false, error: 'Publish token is not scoped to this seo.<world> hostname' }, 403);
      }

      const worldDomain = bodyHost.slice('seo.'.length);
      const slug = String(payload?.slug || '').trim().toLowerCase();
      const graphId = String(payload?.graphId || '').trim();

      if (url.pathname === '/__seo/unpublish') {
        const targetSlug = slug || (graphId ? await env.HTML_PAGES.get(`seo:map:${graphId}`) : '');
        if (!targetSlug) return jsonResponse({ ok: false, error: 'slug or graphId is required' }, 400);
        await env.HTML_PAGES.delete(`seo:graph:${targetSlug}`);
        if (graphId) await env.HTML_PAGES.delete(`seo:map:${graphId}`);
        return jsonResponse({ ok: true, hostname: bodyHost, slug: targetSlug, unpublished: true });
      }

      const html = String(payload?.html || '');
      if (!slug || !/^[a-z0-9-]+$/.test(slug) || !graphId || !html) {
        return jsonResponse({ ok: false, error: 'Valid slug, graphId, and html are required' }, 400);
      }

      const previousSlug = await env.HTML_PAGES.get(`seo:map:${graphId}`);
      if (previousSlug && previousSlug !== slug) {
        await env.HTML_PAGES.put(
          `seo:graph:${previousSlug}`,
          JSON.stringify({ graphId, redirectTo: slug, movedAt: new Date().toISOString() }),
          { metadata: { graphId, redirect: true } },
        );
      }

      const canonicalUrl = String(payload?.canonicalUrl || `https://${bodyHost}/graph/${slug}`);
      const viewUrl = String(payload?.viewUrl || `https://editor.${worldDomain}/view?graphId=${encodeURIComponent(graphId)}`);
      const record = {
        graphId,
        slug,
        title: String(payload?.title || 'Untitled Graph'),
        description: String(payload?.description || ''),
        ogImage: String(payload?.ogImage || ''),
        keywords: String(payload?.keywords || ''),
        html,
        host: bodyHost,
        world: worldDomain,
        canonicalUrl,
        viewUrl,
        createdAt: new Date().toISOString(),
        publishedBy: claims.uid || null,
      };
      await env.HTML_PAGES.put(`seo:graph:${slug}`, JSON.stringify(record), {
        metadata: { graphId, slug, title: record.title, updatedAt: record.createdAt },
      });
      await env.HTML_PAGES.put(`seo:map:${graphId}`, slug);
      return jsonResponse({ ok: true, hostname: bodyHost, slug, url: canonicalUrl, store: 'world-kv' });
    }

    // Reading the icon without downloading and parsing the whole page: the caller asks this
    // worker, which already holds the published HTML, and gets back JSON. Must sit ABOVE
    // maybeServeHtmlPage below, which answers every other path with the page itself.
    if (url.pathname === '/__favicon') {
      if (request.method === 'OPTIONS') return jsonResponse({ ok: true });
      if (request.method !== 'GET') return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
      if (!env.HTML_PAGES) return jsonResponse({ ok: false, error: 'HTML_PAGES binding missing' }, 500);

      const host = String(url.searchParams.get('hostname') || url.hostname).trim().toLowerCase();
      if (!/^[a-z0-9.-]{1,253}$/.test(host)) {
        return jsonResponse({ ok: false, error: 'Invalid hostname' }, 400);
      }

      let page = null;
      for (const key of htmlKeysFor(host)) {
        page = await env.HTML_PAGES.get(key);
        if (page) break;
      }
      if (!page) {
        return jsonResponse({ ok: false, error: 'No published page for this hostname', hostname: host }, 404);
      }

      const icons = await extractIcons(page, host);
      const best = pickBestIcon(icons);
      return jsonResponse({
        ok: true,
        hostname: host,
        favicon: best ? best.href : null,
        icons: icons.map(({ px, ...rest }) => rest),
      });
    }

    // World-owned SEO serving on seo.<domain>: reads directly from this World's own HTML_PAGES KV
    // (seo:graph:<slug>) with zero proxying through vegvisr.org.
    if (url.hostname.startsWith('seo.') && env.HTML_PAGES) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_READ_HEADERS });
      }
      const worldDomain = url.hostname.slice('seo.'.length);
      const seoBaseHeaders = { ...CORS_READ_HEADERS, 'X-SEO-Store': 'world-kv' };

      if (url.pathname === '/health') {
        return new Response(
          JSON.stringify({ status: 'ok', service: 'world-seo', host: url.hostname, world: worldDomain, store: 'world-kv' }),
          { status: 200, headers: { ...seoBaseHeaders, 'Content-Type': 'application/json' } },
        );
      }

      if (url.pathname === '/robots.txt') {
        return new Response(
          `User-agent: *\nAllow: /\nSitemap: https://${url.hostname}/sitemap.xml\n`,
          { status: 200, headers: { ...seoBaseHeaders, 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } },
        );
      }

      if (url.pathname === '/sitemap.xml') {
        const listed = await env.HTML_PAGES.list({ prefix: 'seo:graph:' });
        const urls = [];
        for (const k of listed.keys || []) {
          if (k.metadata && k.metadata.redirect) continue;
          const s = k.name.slice('seo:graph:'.length);
          const lastmod = k.metadata && k.metadata.updatedAt ? `<lastmod>${String(k.metadata.updatedAt).slice(0, 10)}</lastmod>` : '';
          urls.push(`  <url><loc>https://${url.hostname}/graph/${s}</loc>${lastmod}</url>`);
        }
        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
        return new Response(xml, {
          status: 200,
          headers: { ...seoBaseHeaders, 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
        });
      }

      if (url.pathname.startsWith('/graph/')) {
        const pathToken = url.pathname.slice('/graph/'.length).replace(/^\/+|\/+$/g, '');
        const isRawRoute = pathToken.endsWith('/raw');
        const slug = isRawRoute ? pathToken.slice(0, -4).replace(/\/+$/g, '') : pathToken;
        if (!slug) {
          return new Response('Not Found', { status: 404, headers: { ...seoBaseHeaders, 'Content-Type': 'text/plain; charset=utf-8' } });
        }
        const raw = await env.HTML_PAGES.get(`seo:graph:${slug}`);
        if (!raw) {
          return new Response('Page not found', { status: 404, headers: { ...seoBaseHeaders, 'Content-Type': 'text/plain; charset=utf-8' } });
        }
        let pageData = null;
        try {
          pageData = JSON.parse(raw);
        } catch {
          return new Response('Invalid SEO record', { status: 500, headers: seoBaseHeaders });
        }
        const wantsJson = (url.searchParams.get('format') || '').toLowerCase() === 'json';
        if (pageData.redirectToUrl && !wantsJson) {
          return new Response(null, { status: 301, headers: { ...seoBaseHeaders, Location: `${pageData.redirectToUrl}${isRawRoute ? '/raw' : ''}` } });
        }
        if (pageData.redirectTo && pageData.redirectTo !== slug && !wantsJson) {
          return new Response(null, { status: 301, headers: { ...seoBaseHeaders, Location: `https://${url.hostname}/graph/${pageData.redirectTo}${isRawRoute ? '/raw' : ''}` } });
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
            { status: 200, headers: { ...seoBaseHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600' } },
          );
        }

        const ua = (request.headers.get('User-Agent') || '').toLowerCase();
        const isCrawler = /googlebot|bingbot|slurp|duckduckbot|baiduspider|yandexbot|facebookexternalhit|twitterbot|linkedinbot|whatsapp|slackbot|discordbot|telegrambot|applebot|chatgpt-user|gptbot|claudebot|anthropic-ai|perplexitybot|oai-searchbot|meta-externalagent|crawl|spider|bot\b/.test(ua);
        const forceStatic = ['1', 'true', 'yes'].includes((url.searchParams.get('static') || '').toLowerCase());

        if (isCrawler || forceStatic || isRawRoute) {
          return new Response(pageData.html || '', {
            status: 200,
            headers: {
              ...seoBaseHeaders,
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': isRawRoute ? 'no-store' : 'public, max-age=3600',
            },
          });
        }

        const targetView = pageData.viewUrl || `https://editor.${worldDomain}/view?graphId=${encodeURIComponent(pageData.graphId)}`;
        return new Response(null, { status: 302, headers: { ...seoBaseHeaders, Location: targetView } });
      }

      return new Response('Not Found', { status: 404, headers: { ...seoBaseHeaders, 'Content-Type': 'text/plain; charset=utf-8' } });
    }

    const maybeServeHtmlPage = async () => {
      if (url.pathname === '/branding.json') return null;
      if (!env.HTML_PAGES) return null;

      const cleanReqPath = (() => {
        const p = url.pathname.replace(/\/+$/, '').replace(/\/{2,}/g, '/').toLowerCase();
        return p && p !== '/' && !p.includes('..') && /^\/[a-z0-9/_-]+$/.test(p) ? p : '';
      })();
      const baseKeys = htmlKeysFor(url.hostname);
      const keysToTry = cleanReqPath ? [...baseKeys.map((k) => `${k}${cleanReqPath}`), ...baseKeys] : baseKeys;

      for (const key of keysToTry) {
        const html = await env.HTML_PAGES.get(key);
        if (html) {
          if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: CORS_READ_HEADERS });
          }
          const isUuidPath = Boolean(cleanReqPath) && key.endsWith(cleanReqPath) && /^\/p\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanReqPath);
          return new Response(injectContactFormScript(html), {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-cache',
              ...(isUuidPath ? { 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' } : {}),
              ...CORS_READ_HEADERS
            }
          });
        }
      }

      return null;
    };

    const htmlResponse = await maybeServeHtmlPage();
    if (htmlResponse) {
      return htmlResponse;
    }

    const buildBrandingResponse = async () => {
      const cache = caches.default;
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      const cached = await cache.match(cacheKey);
      if (cached) return cached;

      const defaults = {
        brand: {
          name: 'Vegvisr',
          logoUrl: '',
          slogan: 'Vegvisr Connect - Early Access'
        },
        meta: {
          title: '',
          faviconUrl: '',
          description: '',
          ogImageUrl: ''
        },
        theme: {
          background: {
            base: '#0b1020',
            radialTop: 'rgba(59,130,246,0.35)',
            radialBottom: 'rgba(139,92,246,0.35)'
          },
          text: {
            primary: '#e5e7eb',
            muted: 'rgba(229,231,235,0.7)',
            headlineGradient: ['#3b82f6', '#8b5cf6']
          },
          card: {
            bg: 'rgba(255,255,255,0.12)',
            border: 'rgba(255,255,255,0.2)'
          },
          button: {
            bgGradient: ['#3b82f6', '#8b5cf6'],
            text: '#ffffff'
          }
        },
        copy: {
          badge: 'Vegvisr Connect - Early Access',
          headline: 'Find your learning path with Vegvisr',
          subheadline: 'Answer a few questions so we can tailor your onboarding experience.',
          emailLabel: 'Enter your email to get a magic link',
          emailPlaceholder: 'Enter your email address',
          cta: 'Send magic link'
        },
        language: {
          default: 'en'
        },
        layout: {
          showLanguageToggle: true
        }
      };

      let config = null;
      if (env.BRAND_CONFIG) {
        const keys = [`brand:${url.hostname}`];
        if (url.hostname.startsWith('www.')) {
          keys.push(`brand:${url.hostname.replace(/^www\./, '')}`);
        }
        // A host without a brand of its own wears the World's brand: brand:<parent domain>, written by
        // publish_world_brand from the World's brand graph (2026-10-27). dashboard.sodesign.no ->
        // brand:sodesign.no. Never shorter than two labels, so no host falls back to a TLD.
        const labels = url.hostname.split('.');
        for (let i = 1; i <= labels.length - 2; i++) keys.push(`brand:${labels.slice(i).join('.')}`);
        for (const key of keys) {
          const raw = await env.BRAND_CONFIG.get(key);
          if (raw) {
            try {
              config = JSON.parse(raw);
              break;
            } catch {
              // ignore invalid config
            }
          }
        }
      }

      const branding = config?.branding || {};
      const merged = {
        brand: {
          ...defaults.brand,
          ...branding.brand,
          logoUrl: branding?.brand?.logoUrl || config?.logoUrl || defaults.brand.logoUrl,
          slogan: branding?.brand?.slogan || config?.slogan || defaults.brand.slogan,
          name: branding?.brand?.name || defaults.brand.name
        },
        meta: {
          ...defaults.meta,
          ...branding.meta
        },
        theme: {
          ...defaults.theme,
          ...branding.theme,
          background: { ...defaults.theme.background, ...branding?.theme?.background },
          text: { ...defaults.theme.text, ...branding?.theme?.text },
          card: { ...defaults.theme.card, ...branding?.theme?.card },
          button: { ...defaults.theme.button, ...branding?.theme?.button }
        },
        copy: {
          ...defaults.copy,
          ...branding.copy
        },
        language: {
          ...defaults.language,
          ...branding.language
        },
        layout: {
          ...defaults.layout,
          ...branding.layout
        },
        // Pass through translations if provided in branding config
        ...(branding.translations ? { translations: branding.translations } : {})
      };

      const response = new Response(JSON.stringify(merged), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600'
        }
      });
      await cache.put(cacheKey, response.clone());
      return response;
    };

    if (url.pathname === '/branding.json') {
      return buildBrandingResponse();
    }

    if (env.BRAND_CONFIG) {
      const lookupKeys = [`brand:${url.hostname}`];
      if (url.hostname.startsWith('www.')) {
        lookupKeys.push(`brand:${url.hostname.replace(/^www\./, '')}`);
      }

      for (const key of lookupKeys) {
        const configRaw = await env.BRAND_CONFIG.get(key);
        if (configRaw) {
          try {
            const config = JSON.parse(configRaw);
            const candidate = appOrigins[config?.targetApp] || defaultOrigin;
            if (candidate) {
              targetOrigin = candidate;
            }
            break;
          } catch {
            // ignore config parse errors
          }
        }
      }
    }

    if (targetOrigin === defaultOrigin) {
      const hostParts = url.hostname.split('.');
      const subdomain = hostParts[0];
      if (appOrigins[subdomain]) {
        targetOrigin = appOrigins[subdomain];
      }
    }

    // A World that passes through to the vegvisr.org app (DEFAULT_ORIGIN www.vegvisr.org) gets the
    // app's data calls on its OWN host: on a custom domain the viewer turns knowledge.vegvisr.org and
    // api.vegvisr.org URLs into relative paths. www.vegvisr.org answers those paths with the app's
    // HTML, and the viewer fails with "Unexpected token '<'". Route them like the platform
    // brand-worker does (movemetime.com, 2026-11-08).
    if (targetOrigin === defaultOrigin && /(^|\.)vegvisr\.org$/.test(new URL(defaultOrigin).host)) {
      const p = url.pathname;
      if (/^\/(getknowgraph|saveknowgraph|updateknowgraph|deleteknowgraph|saveGraphWithHistory)/.test(p)) {
        targetOrigin = 'https://knowledge.vegvisr.org';
      } else if (/^\/(mystmkrasave|generate-header-image|grok-ask|grok-elaborate|apply-style-template)/.test(p)) {
        targetOrigin = 'https://api.vegvisr.org';
      }
    }

    const targetUrl = new URL(targetOrigin);
    targetUrl.pathname = url.pathname;
    targetUrl.search = url.search;

    const headers = new Headers(request.headers);
    headers.set('x-original-hostname', url.hostname);
    headers.set('host', new URL(targetOrigin).host);

    // No page was found for this hostname, so the request falls through to the origin. For a World
    // that origin defaults to its OWN apex, which this same Worker serves — the subrequest is a loop,
    // Cloudflare rejects it and answers 1016 Origin DNS error, and a hostname with no published page
    // becomes indistinguishable from broken DNS. That ambiguity cost an afternoon on 2026-09-24:
    // DNS, token and Worker were all correct and all three were investigated. Say what is true.
    const originHost = new URL(targetOrigin).host;
    const selfReferential = url.hostname === originHost || url.hostname.endsWith('.' + originHost);
    const noPage = (reason) => new Response(
      `No published page for ${url.hostname}.\n\n${reason}\n`,
      { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } }
    );
    if (selfReferential) {
      return noPage(`Nothing is published at html:${url.hostname}, and this Worker also serves ${originHost}, so there is no origin to fall through to. Publish a page for this hostname — do not change DNS, the token or the Worker.`);
    }

    try {
      return await fetch(targetUrl.toString(), {
        method: request.method,
        headers,
        body: request.body,
        // seo-worker answers a visitor with a redirect to the editor, and an old slug with a 301:
        // those are for the browser to follow, not for this proxy to fetch and serve on seo.<domain>.
        redirect: targetOrigin === appOrigins.seo ? 'manual' : 'follow'
      });
    } catch (error) {
      return noPage(`Nothing is published at html:${url.hostname}, and the origin ${targetOrigin} could not be reached (${error && error.message ? error.message : 'unknown error'}).`);
    }
  }
};
