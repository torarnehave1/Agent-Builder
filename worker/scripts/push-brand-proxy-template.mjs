#!/usr/bin/env node
// Validated uploader for WORLD_TEMPLATES KV key `template:brand-proxy`.
// Always uploads worker/templates/brand-proxy.reference.js after verifying syntax
// and required World-proxy markers so the platform brand-worker can never overwrite it.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const workerDir = resolve(__dirname, '..')
const templatePath = resolve(workerDir, 'templates/brand-proxy.reference.js')
const REQUIRED_MARKERS = [
  'BRAND_CONFIG',
  '/branding.json',
  'appOrigins',
  '/__html/publish',
  '/__html/check',
  '/__seo/publish',
  'DEFAULT_ORIGIN',
]

const dryRun = process.argv.includes('--dry-run')
const src = readFileSync(templatePath, 'utf8')
const missing = REQUIRED_MARKERS.filter((m) => !src.includes(m))
if (missing.length) {
  console.error(`ABORT: ${templatePath} is missing required World-proxy markers: ${missing.join(', ')}`)
  process.exit(1)
}

execFileSync(process.execPath, ['--check', templatePath], { stdio: 'inherit' })
console.log(`Validated ${templatePath} (${src.length} bytes, all ${REQUIRED_MARKERS.length} World-proxy markers present).`)

if (dryRun) {
  console.log('--dry-run: skipping Cloudflare KV upload.')
  process.exit(0)
}

execFileSync(
  'npx',
  ['wrangler', 'kv', 'key', 'put', 'template:brand-proxy', '--binding', 'WORLD_TEMPLATES', '--remote', '--path', templatePath],
  { cwd: workerDir, stdio: 'inherit' },
)
