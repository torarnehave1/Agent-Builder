// Mechanical guard: a test that makes a temp folder removes it (2026-12-06).
//
// Most tests here copy every worker .js file into os.tmpdir() to import the real executors. 23 of
// them never removed the copy; after a few hundred runs 500 folders (~1.5 GB) sat on a system disk
// that then ran full, and nothing on the machine could run. A rule in a document did not prevent
// that, so this test does: every test file must hold at least one fs.rmSync for each
// fs.mkdtempSync it calls.
//
// The safe shape, right after the folder is made — it runs on pass, on failure and on process.exit:
//   process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
//
// Run:  node worker/test-temp-cleanup.mjs   (exit 0 = pass, 1 = fail)

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const self = path.basename(fileURLToPath(import.meta.url))
let failed = 0
let seen = 0
for (const f of fs.readdirSync(dir).filter((n) => /\.mjs$/.test(n) && n !== self).sort()) {
  const src = fs.readFileSync(path.join(dir, f), 'utf8')
  const made = (src.match(/\bmkdtemp(?:Sync)?\s*\(/g) || []).length
  if (!made) continue
  seen += 1
  const removed = (src.match(/\brm(?:Sync)?\s*\(\s*\w+\s*,\s*\{[^}]*recursive:\s*true/g) || []).length
  if (removed < made) {
    failed += 1
    console.log(`FAIL  ${f} makes ${made} temp folder(s) and removes ${removed}`)
  }
}
console.log(failed
  ? `\n${failed} test file(s) leave a temp folder behind. Add: process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))`
  : `PASS  all ${seen} test files that make a temp folder remove it`)
process.exit(failed ? 1 : 0)
