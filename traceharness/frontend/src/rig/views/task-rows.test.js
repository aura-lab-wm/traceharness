import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* The Tasks list's rows (.rg-an-trow) under 1200 px of document need 128 + 284 + 116 + 80 + 60 px of columns, four
   12 px gaps and 32 px of padding: 748 px, inside a document that keeps 50 px of its own. A 768 px window (682 px of
   document) scrolled the page sideways by 75 px; the rows stack before that. */
const css = readFileSync(join(__dirname, 'analysis.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

describe('task rows never push the page sideways', () => {
  it('they stack at 800 px of document or less', () => {
    const m = css.match(/@container \(max-width:(\d+)px\)\{\s*\.rg-an-trow\{grid-template-columns:minmax\(0,1fr\) auto/)
    expect(m).toBeTruthy()
    expect(Number(m[1])).toBeGreaterThanOrEqual(748 + 50)
  })
})
