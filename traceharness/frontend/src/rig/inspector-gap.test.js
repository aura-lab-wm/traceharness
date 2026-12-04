import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* A group title in the inspector is an h3, and `.rig h3{margin:0}` outranks a bare class: the title's gap went to 0
   and the big figure under it (Model × harness › a cell, 28px) ran into it. The gap rule carries the .rig scope. */
const strip = (f) => readFileSync(join(__dirname, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

describe('an inspector group title', () => {
  it('keeps its gap above the content under it', () => {
    expect(strip('rig.css')).toMatch(/\.rig h1,\.rig h2,\.rig h3\{margin:0/)
    const rule = (strip('inspector.css').match(/\.rig \.rg-insp-gt\{([^}]*)\}/) || [])[1] || ''
    expect(rule).toMatch(/margin:0 0 var\(--rig-s2\)/)
  })
})

/* A row's value column is sized to its text first: a long value (a sample of 30 tasks × 3–5–6–…–65 runs) took the
   whole width and was drawn over its own key. The key keeps the width of its longest word; the value wraps. */
describe('an inspector row', () => {
  it('keeps its key readable beside a long value', () => {
    const rule = (strip('inspector.css').match(/\.rg-insp-r\{([^}]*)\}/) || [])[1] || ''
    expect(rule).toMatch(/grid-template-columns:minmax\(min-content,1fr\) auto/)
  })
})
