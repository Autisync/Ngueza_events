#!/usr/bin/env node
// =====================================================================
// The browser suite's result as Markdown, for the CI job summary (slice
// 73, decision 12): how many passed and failed, and which tests passed
// only on their retry. A flaky test is fixed, or given an issue, before
// the next slice relies on it; this makes it visible instead of quietly
// green. Reads Playwright's JSON report.
//
//   node scripts/e2e-summary.mjs [playwright-report/results.json]
// =====================================================================
import { existsSync, readFileSync } from 'node:fs'

const file = process.argv[2] ?? 'playwright-report/results.json'
if (!existsSync(file)) {
  console.log('### Browser suite\n\nNo report: the suite did not run (see the step log).')
  process.exit(0)
}
const report = JSON.parse(readFileSync(file, 'utf8'))
const { expected = 0, unexpected = 0, flaky = 0, skipped = 0 } = report.stats ?? {}

const flakyTests = []
const visit = (suite, trail) => {
  for (const spec of suite.specs ?? []) {
    for (const t of spec.tests ?? []) {
      if (t.status === 'flaky') flakyTests.push(`${t.projectName} › ${[...trail, spec.title].join(' › ')}`)
    }
  }
  for (const s of suite.suites ?? []) visit(s, s.title ? [...trail, s.title] : trail)
}
for (const s of report.suites ?? []) visit(s, [])

const lines = [
  '### Browser suite',
  '',
  `${expected} passed · ${unexpected} failed · ${flaky} flaky · ${skipped} skipped · ${Math.round((report.stats?.duration ?? 0) / 1000)} s`,
]
if (flakyTests.length) {
  lines.push('', '**Flaky (passed only on retry):**', '', ...flakyTests.map((t) => `- ${t}`))
}
console.log(lines.join('\n'))
