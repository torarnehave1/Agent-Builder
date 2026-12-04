// seo.<World domain> passes through to seo-worker (2026-12-04): the World's SEO pages are served on
// its own host, canonical there. The proxy must name the host (x-original-hostname) and hand
// seo-worker's redirects (visitor -> editor, old slug -> new) to the browser instead of following them.
//
// Drives the REAL template (templates/brand-proxy.reference.js) with a stubbed fetch.
// Run:  node worker/test-brand-proxy-seo.mjs   (exit 0 = pass, 1 = fail)

import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brand-proxy-seo-'))
const file = path.join(tmp, 'proxy.mjs')
fs.copyFileSync(path.join(dir, 'templates', 'brand-proxy.reference.js'), file)
const proxy = (await import(file)).default

let failures = 0
const check = (name, cond, detail) => {
  if (cond) console.log(`ok    ${name}`)
  else { failures++; console.error(`FAIL  ${name}\n      ${detail}`) }
}

const brand = JSON.stringify({ branding: { brand: { name: 'Enkel endring' } } })
const kv = { get: async (k) => (k === 'brand:enkelendring.no' ? brand : null), put: async () => {}, delete: async () => {} }
let last = null
globalThis.fetch = async (u, init) => {
  last = { url: String(u), init }
  return new Response(null, { status: 302, headers: { Location: 'https://editor.enkelendring.no/view?graphId=g1' } })
}
globalThis.caches = { default: { match: async () => null, put: async () => {} } }

async function hit(url) {
  last = null
  const env = { HTML_PAGES: kv, BRAND_CONFIG: kv, DEFAULT_ORIGIN: 'https://enkelendring.no', HTML_PUBLISH_SECRET: 'x' }
  return proxy.fetch(new Request(url), env, { waitUntil() {} })
}

let res = await hit('https://seo.enkelendring.no/graph/min-side')
check('seo.<domain>/graph goes to seo-worker', last?.url === 'https://seo.vegvisr.org/graph/min-side', `got ${last?.url}`)
check('the World host is named to seo-worker', last?.init?.headers?.get('x-original-hostname') === 'seo.enkelendring.no', `got ${last?.init?.headers?.get('x-original-hostname')}`)
check('seo-worker redirects are not followed by the proxy', last?.init?.redirect === 'manual', `got ${last?.init?.redirect}`)
check('the redirect reaches the browser', res.status === 302 && res.headers.get('Location') === 'https://editor.enkelendring.no/view?graphId=g1', `got ${res.status} ${res.headers.get('Location')}`)

res = await hit('https://seo.enkelendring.no/branding.json')
check('/branding.json on seo.<domain> is answered by the proxy (World brand)', last === null && (await res.json()).brand.name === 'Enkel endring', `fetched ${last?.url}`)

await hit('https://editor.enkelendring.no/view?graphId=g1')
check('other app hosts still follow redirects', last?.url === 'https://editor.vegvisr.org/view?graphId=g1' && last?.init?.redirect === 'follow', `got ${last?.url} ${last?.init?.redirect}`)

fs.rmSync(tmp, { recursive: true, force: true })
process.exit(failures ? 1 : 0)
