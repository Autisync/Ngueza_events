#!/usr/bin/env node
// Slice 43b: NGUEZA speaks as a marketplace for every service.
//
// Fails when user-facing copy says «fornecedor» (the owner's umbrella word
// is «parceiro», plan §7 decision 10) or names the old ngueza.com domain
// (every address is on ngueza.co.ao). Run by CI's "forbidden patterns"
// job and by tests/unit/copy-check.test.ts.
//
//   node scripts/check-copy.mjs            # app/ and lib/*.ts
//   node scripts/check-copy.mjs FILE|DIR…  # just these
//
// It also fails when copy says a service is «verificado»: NGUEZA verifies
// who the parceiro is, not the quality of the service (/ajuda#verificado),
// so the claim is «parceiros verificados».
//
// What is not copy, and so allowed:
//   - comments (code and comments are in English anyway): a whole comment
//     line, a doc-comment line starting with `*`, and a `/* … */`,
//     `{/* … */}` or trailing `// …` span. Only the span is skipped, so
//     copy after `{/* note */}` on the same line is still checked;
//   - a URL path: /fornecedor/<slug>, /admin/fornecedores, /condicoes-fornecedores.
//     Routes keep their names: renaming one needs redirects (slice 43b spec);
//   - an identifier: ReservasFornecedor, function Fornecedores, the admin
//     sidebar's active="fornecedores", a query value such as ?tipo=fornecedor;
//   - the stored key itself, quoted and lower case: 'fornecedor' is the
//     support topic (support_requests.topic, ?assunto=) and the report
//     target's ?tipo= value, so code like appealLines('fornecedor') names a
//     key. Any other wording around it on the line is still checked;
//   - «Condições para Fornecedores», the title of a legal document whose
//     text is the lawyer's to change;
//   - a line marked `copy-allow: <why>` in a comment, or the line after
//     one marked `copy-allow-next-line: <why>`. Keys stored in the database
//     or used in URLs (a support topic, a report target) and legal wording
//     carry this mark.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = process.cwd()

const RULES = [
  {
    name: 'fornecedor',
    word: /fornecedor/i,
    message: 'write «parceiro», not «fornecedor», in user-facing copy',
    allowed: [
      /\/[\w-]*fornecedor[\w-]*/gi,
      /[A-Za-z_]Fornecedor\w*/g,
      /\bfunction Fornecedor\w*/g,
      /\bactive="fornecedores"/g,
      /[?&][\w-]+=fornecedor\b/g,
      /'fornecedor'/g,
      /Condições para Fornecedores/gi,
    ],
  },
  {
    name: 'verified-service',
    word: /servi[çc]os?\s+verificad/i,
    message: 'NGUEZA verifies the parceiro, not the service: write «parceiros verificados»',
    allowed: [],
  },
  {
    name: 'domain',
    word: /\bngueza\.com\b/i,
    message: 'every NGUEZA address is on ngueza.co.ao, not ngueza.com',
    allowed: [],
  },
]

/**
 * The line without its comments: '' for a comment line, otherwise the line
 * with every same-line `{/* … *\/}` and `/* … *\/` span and any trailing
 * `// …` removed. A `//` inside a URL (`https://`) is not preceded by
 * whitespace, so it stays.
 */
export function stripComments(line) {
  const s = line.replace(/\{\s*\/\*.*?\*\/\s*\}/g, '').replace(/\/\*.*?\*\//g, '')
  if (/^\s*(\/\/|\/\*|\*)/.test(s)) return ''
  return s.replace(/(^|\s)\/\/.*$/, '$1')
}

function sources(paths) {
  const out = []
  const walk = (p) => {
    const st = statSync(p)
    if (st.isDirectory()) {
      for (const name of readdirSync(p).sort()) walk(join(p, name))
    } else if (/\.(ts|tsx)$/.test(p)) {
      out.push(p)
    }
  }
  for (const p of paths) walk(p)
  return out
}

function defaultPaths() {
  const lib = readdirSync(join(ROOT, 'lib'))
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => join(ROOT, 'lib', f))
  return [join(ROOT, 'app'), ...lib, join(ROOT, '.env.example')]
}

/** Every line that breaks a rule, as `file:line: text — message`. */
export function check(paths) {
  const problems = []
  const files = paths.flatMap((p) => (p.endsWith('.env.example') ? [p] : sources([p])))
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((raw, i) => {
      if (raw.includes('copy-allow:')) return
      if (i > 0 && lines[i - 1].includes('copy-allow-next-line:')) return
      const line = stripComments(raw)
      for (const rule of RULES) {
        if (!rule.word.test(line)) continue
        const rest = rule.allowed.reduce((s, re) => s.replace(re, ''), line)
        if (rule.word.test(rest)) {
          problems.push(`${relative(ROOT, file)}:${i + 1}: ${raw.trim()}  — ${rule.message}`)
        }
      }
    })
  }
  return problems
}

const args = process.argv.slice(2)
const problems = check(args.length ? args.map((a) => resolve(ROOT, a)) : defaultPaths())
if (problems.length) {
  for (const p of problems) console.error(p)
  console.error(`\n${problems.length} line(s) of user-facing copy to fix (scripts/check-copy.mjs explains what is allowed).`)
  process.exit(1)
}
console.log('copy: «parceiro» and ngueza.co.ao throughout')
