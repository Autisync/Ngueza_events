import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// The owner runs this script on a Mac, whose bash is 3.2. That version reads
// an apostrophe in a comment of a heredoc inside $( ) as an opening quote and
// refuses the whole script; the bash of Linux and CI does not.
it('the live migration status script has no apostrophe in its SQL comments', () => {
  const script = readFileSync('scripts/live-migration-status.sh', 'utf8')
  const sql = script.split(/<<'SQL'\n/)[1]?.split(/\nSQL\n/)[0]
  expect(sql).toContain("('0084'")
  expect(sql!.split('\n').filter((l) => /--.*'/.test(l))).toEqual([])
})
