// @vitest-environment jsdom
/* Layout faults found at 390–1440: a More menu opening off the screen with an item cut, a pairwise-contrasts box with
   its own scrollbar, the Against-the-baseline matrix and the Which benchmark? table scrolling sideways, tab strips
   cutting their labels, the Runs list scrolling sideways at 1024. jsdom draws no layout: positions are stubbed where
   the code measures, and the stylesheet is read where the fix is CSS. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, fireEvent, render, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { Menu } from './primitives'
import { deltaLayout } from './views/analysis.jsx'

const css = (f) => readFileSync(join(__dirname, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (text, sel) => (text.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}')) || [])[1] || ''
afterEach(() => { vi.restoreAllMocks(); resetRig() })

describe('a menu stays on the screen', () => {
  function openAt(left, width, vw = 390) {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(vw)
    const real = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      if (this.classList && this.classList.contains('rg-menu-list')) {
        // the shift the menu applies moves it as a browser would
        const m = /translateX\((-?\d+(?:\.\d+)?)px\)/.exec(this.style.transform || '')
        const l = left + (m ? Number(m[1]) : 0)
        return { left: l, right: l + width, top: 40, bottom: 200, width, height: 160, x: l, y: 40 }
      }
      return real.call(this)
    })
    const out = render(<Menu label="More" items={[{ label: 'Every model under every harness: Results › Model × harness', onClick: () => {} }, { label: 'All nine questions as a page', onClick: () => {} }]} />)
    act(() => { fireEvent.click(within(out.container).getByRole('button', { name: /More/ })) })
    return out.container.querySelector('.rg-menu-list')
  }
  it('a list that would open past the left edge moves right, inside the margin', () => {
    const l = openAt(-233, 320)
    expect(l.style.transform).toBe('translateX(241px)')
  })
  it('one past the right edge moves left', () => {
    const l = openAt(200, 320)
    expect(l.style.transform).toBe('translateX(-138px)')
  })
  it('one that fits stays where it opened', () => {
    const l = openAt(40, 300)
    expect(l.style.transform || 'none').toBe('none')
  })
  it('a long item wraps instead of being cut', () => {
    expect(rule(css('primitives.css'), '.rig .rg-menu-it')).toMatch(/white-space:normal/)
  })
})

describe('Pairwise contrasts', () => {
  it('has no box of its own to scroll: every row is on the page, and it can fold to the first rows', async () => {
    const f = rigFixture()
    const exp = f[`/results/${MINI}/experiment`]
    const many = Array.from({ length: 30 }, (_, i) => ({ a: 'acme/alpha-1', from: 'baseline', to: `h${i}`, delta: i / 100, ci95: [-0.1, 0.2], tasks: 2, covers_zero: true }))
    f[`/results/${MINI}/experiment`] = { ...exp, contrasts: many }
    const { container } = renderRig(`#/rig/an:${MINI}:fit`, { data: f })
    const sec = container.querySelector('[data-el~="pairwise-contrasts"]')
    expect(sec, 'the contrasts section').toBeTruthy()
    const scroller = sec.querySelector('.rg-tscroll')
    expect(scroller.getAttribute('style') || '').not.toMatch(/--rig-max-h/)
    expect(sec.querySelectorAll('tbody tr').length).toBe(30)
    act(() => { fireEvent.click(within(sec).getByRole('button', { name: 'Show the first 20' })) })
    expect(sec.querySelectorAll('tbody tr').length).toBe(20)
    act(() => { fireEvent.click(within(sec).getByRole('button', { name: 'Show all 30 contrasts' })) })
    expect(sec.querySelectorAll('tbody tr').length).toBe(30)
  })
})

describe('Against the baseline', () => {
  it('lays the matrix out as cards when its columns do not fit, so nothing scrolls sideways', () => {
    // 9 harness columns of 156 px and a 180 px model column need 1,584 px: in 1,162 px the matrix is cards
    expect(deltaLayout(1162, 9)).toBe('cards')
    expect(deltaLayout(1600, 9)).toBe('table')
    expect(deltaLayout(390, 2)).toBe('cards')
    expect(deltaLayout(900, 2)).toBe('table')
  })
})

describe('Variance and holds · the condition grid', () => {
  it('is one card per model, every interval printed, when its columns do not fit; a table when they do', () => {
    const f = rigFixture()
    const M1 = 'acme/alpha-1', M2 = 'acme/beta-2'
    f[`/results/${MINI}/experiment`] = { ...f[`/results/${MINI}/experiment`], a_levels: [M1, M2], b_levels: ['baseline', 'terse'],
      cells: [{ a: M1, b: 'baseline', n: 4, pass1: 0.75, ci95: [0.5, 1] }, { a: M1, b: 'terse', n: 4, pass1: 1, ci95: [1, 1] },
        { a: M2, b: 'baseline', n: 3, pass1: 1 / 3, ci95: [0, 0.5] }, { a: M2, b: 'terse', n: 4, pass1: 0.75, ci95: [0.5, 1] }] }
    const at = (width) => vi.stubGlobal('ResizeObserver', class { constructor(cb) { this.cb = cb } observe() { this.cb([{ contentRect: { width, height: 300 } }]) } disconnect() {} })
    at(400)
    const narrow = renderRig(`#/rig/an:${MINI}:fit`, { data: f })
    const g = narrow.container.querySelector('[data-el~="cell-grid-ci"]')
    const cards = g.querySelector('[data-el="cell-grid-cards"]')
    expect(cards, 'cards in a narrow box').toBeTruthy()
    expect(g.querySelector('table')).toBeNull()
    expect(cards.querySelectorAll('.rg-an-dcard')).toHaveLength(2)
    expect(cards.textContent).toContain('33.3%[0, 50] · n=3')
    resetRig()
    at(900)
    const wide = renderRig(`#/rig/an:${MINI}:fit`, { data: f })
    expect(wide.container.querySelector('[data-el~="cell-grid-ci"] table.rg-an-gmx')).toBeTruthy()
  })
})

describe('Which benchmark?', () => {
  it('the table of every dataset considered wraps its rules instead of growing past the page', () => {
    const src = readFileSync(join(__dirname, 'views', 'recommend.jsx'), 'utf8')
    expect(src).toMatch(/<TableScroll label="Every dataset considered" stickyCol=\{false\}>/)
  })
})

describe('tab strips', () => {
  it('wrap their tabs on a narrow screen instead of cutting a label', () => {
    const r = rule(css('primitives.css'), '.rg-tabs')
    expect(r).toMatch(/flex-wrap:wrap/)
    expect(r).not.toMatch(/min-width:max-content/)
  })
})

describe('the Runs list', () => {
  it('drops its two narrow-screen columns while its box is under 960 px wide', () => {
    const t = css(join('views', 'trajectory.css'))
    expect(t).toMatch(/@container \(max-width:960px\)\{\.rg-traj-field \.rg-cq-hide-md\{display:none!important\}\.rg-traj-field \.rg-cq-show-md\{display:block!important\}\}/)
  })
})

describe('a next step named after a dataset', () => {
  it('wraps inside the page, and its name only after "_" or "-"', () => {
    expect(rule(css('rig.css'), '.rig .rg-next>.rg-btn')).toMatch(/max-width:100%;white-space:normal/)
    const src = readFileSync(join(__dirname, 'HuggingFaceSource.jsx'), 'utf8') + readFileSync(join(__dirname, 'views', 'workspace.jsx'), 'utf8')
    expect(src).not.toMatch(/label: `Use \$\{[^}]+\} in a workspace`/)
    expect(src.match(/<DatasetId dir=/g).length).toBeGreaterThanOrEqual(4)
  })
})
