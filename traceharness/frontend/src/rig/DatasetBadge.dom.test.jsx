// @vitest-environment jsdom
/* The dataset badge: a two-part ink tag, the folder id on paper and the kind in ink with its icon. Every name here
   is invented. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatasetBadge } from './DatasetBadge'
import { KINDS } from './datasetInfo'

afterEach(() => cleanup())
const css = readFileSync(join(__dirname, 'rig.css'), 'utf8')
const body = (sel) => (css.match(new RegExp(sel.replace(/[.[\]()"=*]/g, '\\$&') + '\\{([^}]*)\\}')) || [])[1] || ''

describe('DatasetBadge', () => {
  it('reads as the folder id, then the kind in its short word, with the kind icon', () => {
    const { container } = render(<DatasetBadge dir="fx_study" kind="imported" el="fx-badge" />)
    const b = container.querySelector('[data-el="fx-badge"]')
    expect(b.className).toContain('rg-dsb')
    expect(b.getAttribute('data-kind')).toBe('imported')
    expect(b.querySelector('.rg-dsb-id').textContent).toBe('fx_study')
    expect(b.querySelector('.rg-dsb-how').textContent).toBe('Imported')
    expect(b.querySelector('.rg-dsb-how .rg-kdot.rg-kdot-imp')).toBeTruthy()
    // a screen reader hears the two parts apart
    expect(b.textContent).toBe('fx_study · Imported')
  })
  it('an unknown kind reads as recorded; the long word when asked', () => {
    const { container } = render(<DatasetBadge dir="fx_other" kind="nope" long />)
    expect(container.querySelector('.rg-dsb-how').textContent).toBe(KINDS.recorded.label)
  })
  it('is drawn as an ink tag: a 1.5 px ink edge, the id in the id face on paper, the kind in paper on ink', () => {
    expect(body('.rg-dsb')).toMatch(/border:1\.5px solid var\(--rig-text\)/)
    expect(body('.rg-dsb-id')).toMatch(/font:var\(--rig-fw-semi\) [^;]*var\(--rig-mono\)/)
    expect(body('.rg-dsb-id')).toContain('background:var(--rig-panel)')
    expect(body('.rg-dsb-how')).toContain('background:var(--rig-text)')
    expect(body('.rg-dsb-how')).toContain('color:var(--rig-panel)')
  })
  it('each kind has an icon of its own, painted in the text colour through a mask', () => {
    const icons = Object.values(KINDS).map((k) => (css.match(new RegExp(`\\.rg-kdot-${k.dot}\\{--rig-kicon:(url\\([^)]*\\))\\}`)) || [])[1])
    for (const [i, u] of icons.entries()) expect(u, Object.keys(KINDS)[i]).toBeTruthy()
    expect(new Set(icons).size).toBe(icons.length)
    expect(body('.rg-kdot')).toContain('background:currentColor')
    expect(body('.rg-kdot')).toMatch(/(^|;)mask:var\(--rig-kicon\) center\/contain no-repeat/)
  })
})
