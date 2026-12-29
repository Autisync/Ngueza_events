#!/usr/bin/env node
// =====================================================================
// The client JS chunks a route loads, read from the production build
// instead of from a rendered page (slice 73). A signed-in route
// redirects a visitor to /entrar, so the HTML check-js-budget.sh reads
// for public routes cannot measure it without a session. The build
// already knows what each route loads:
//
//   - build-manifest.json: the runtime every page loads (rootMainFiles)
//     and the noModule polyfill, which the budget has always counted;
//   - server/app/<route>/page_client-reference-manifest.js: entryJSFiles,
//     the chunks of the route's layouts, page, error and not-found
//     boundaries.
//
// Their union is exactly the list of <script> chunks the rendered HTML
// carries (checked against /, /procurar and the parceiro page when this
// was written; check-js-budget.sh re-checks it on every run).
//
//   node scripts/route-chunks.mjs /conta/projectos/[id]
//   → one chunk path per line, relative to .next/static/chunks/
// =====================================================================
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'

const route = process.argv[2]
if (!route || !route.startsWith('/')) {
  console.error('usage: route-chunks.mjs /route/[param]')
  process.exit(2)
}

const dir = '.next'
const build = JSON.parse(readFileSync(join(dir, 'build-manifest.json'), 'utf8'))
const segment = route === '/' ? '' : route
const file = join(dir, 'server', 'app', segment, 'page_client-reference-manifest.js')
if (!existsSync(file)) {
  console.error(`no client reference manifest for ${route} (${file}): is the route name right, and was it built?`)
  process.exit(1)
}

// The manifest is a script that assigns to globalThis.__RSC_MANIFEST.
// Evaluate it in an empty context rather than require() it into this one.
const sandbox = { globalThis: {} }
sandbox.globalThis = sandbox
vm.runInNewContext(readFileSync(file, 'utf8'), sandbox)
const manifests = Object.values(sandbox.__RSC_MANIFEST ?? {})
if (manifests.length !== 1) {
  console.error(`expected one manifest in ${file}, found ${manifests.length}`)
  process.exit(1)
}

const chunks = new Set([...(build.polyfillFiles ?? []), ...(build.rootMainFiles ?? [])])
for (const list of Object.values(manifests[0].entryJSFiles ?? {})) {
  for (const f of list) chunks.add(f)
}
for (const f of [...chunks].sort()) {
  if (f.endsWith('.js')) console.log(f.replace(/^static\/chunks\//, ''))
}
