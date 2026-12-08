// No words the console shows name the left list or the Datasets page that are gone: the top bar and New workspace
// › Load existing data took their places. Comments may still say what was there.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = __dirname
const files = (dir) => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? files(p) : /\.(jsx?|json)$/.test(n) && !n.includes('.test.') && !n.endsWith('lessons.json') ? [p] : []
})
/** The code without its comments: what can reach the screen. */
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

const GONE = [
  [/stays in Datasets/, 'Runner jobs: runs stay in a dataset, under New workspace'],
  [/Open in Datasets|in Datasets'/, 'a run job opens its dataset'],
  [/Seven short steps show where the datasets/, 'the tour offer'],
  [/\b[Tt]he page list\b/, 'the left list is the top bar now'],
  [/[Tt]he left list|[Ii]n the left list/, 'the left list is the top bar now'],
  [/Add data on Datasets/, 'the glossary'],
  [/strip under its tab/, 'a workspace\'s pages are in the sidebar now'],
  [/1-minute tour/, 'the tour takes about two minutes'],
]

describe('old words', () => {
  it('no shown text names the left list or the Datasets page', () => {
    const bad = []
    for (const f of files(ROOT)) {
      const src = code(readFileSync(f, 'utf8'))
      for (const [re, why] of GONE) if (re.test(src)) bad.push(`${f.slice(ROOT.length + 1)}: ${re} (${why})`)
    }
    expect(bad).toEqual([])
  })
})
