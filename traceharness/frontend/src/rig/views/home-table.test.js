import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* The Datasets table in a narrow pane: the fixed columns must leave the name column room, or the names run under the
   kind tags (a 390 px phone drew "Harness study v04" under "Recorded"). */
const css = readFileSync(join(__dirname, 'home.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const block = (q) => { const i = css.indexOf(`@container (max-width:${q}px){`); return i < 0 ? '' : css.slice(i, css.indexOf('\n}', i)) }

describe('the Datasets table keeps its name column', () => {
  it('under 900 px of pane the fixed columns leave at least 12rem for the name', () => {
    const b = block(900)
    const min = Number((b.match(/\.rg-home-tbl\{min-width:(\d+)px\}/) || [])[1])
    const fixed = [...b.matchAll(/\.rg-home-c-[a-z]+\{width:(\d+)px\}/g)].reduce((s, m) => s + Number(m[1]), 0)
    expect(fixed).toBeGreaterThan(500)
    expect(min - fixed).toBeGreaterThanOrEqual(192)
  })
})
