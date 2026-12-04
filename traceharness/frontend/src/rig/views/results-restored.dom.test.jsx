// @vitest-environment jsdom
/* Two things the old Overview showed and the Results pages must keep: the count of runs whose visible and hidden
   grades disagree (Judge), and one harness with every model as a table (Model × harness). */
import { afterEach, describe, expect, it } from 'vitest'
import { renderRig, resetRig, rigFixture, MINI } from '../../../test/rig-testing'

afterEach(resetRig)

const el = (c, id) => c.querySelector(`[data-el~="${id}"]`)
/** mini, with alpha-1/baseline's failed run passing the visible tests and one beta-2 run without a visible grade */
function data() {
  const f = rigFixture()
  const runs = f[`/results/${MINI}/runs`].map((r, i) => (i === 3 ? { ...r, visible_pass: true } : i === 8 ? { ...r, visible_pass: null } : r))
  f[`/results/${MINI}/runs`] = runs
  return f
}

describe('Results › Judge · visible against hidden', () => {
  it('counts the runs of the cell whose visible and hidden grades disagree, out of runs with both', () => {
    const { container } = renderRig(`#/rig/an:${MINI}:judge:alpha-1:baseline`, { data: data() })
    const s = el(container, 'visible-hidden-disagreements')
    expect(s, 'the visible ≠ hidden count').toBeTruthy()
    expect(s.textContent).toContain('Visible ≠ hidden')
    expect(s.querySelector('[data-fact="vis-hid"]').textContent).toBe('1')
    expect(s.textContent).toContain('/ 4 runs with both grades')
    expect(s.textContent).toContain('1 passed the visible tests and not the hidden ones')
    expect(s.textContent).toMatch(/alpha-1 under baseline/)
  })
  it('a run without one of the two grades is left out and said', () => {
    const { container } = renderRig(`#/rig/an:${MINI}:judge:beta-2:baseline`, { data: data() })
    const s = el(container, 'visible-hidden-disagreements')
    // beta-2/baseline: run 8 has no visible grade, run 9 no hidden one; run 10 passes visible only, run 11 agrees
    expect(s.querySelector('[data-fact="vis-hid"]').textContent).toBe('1')
    expect(s.textContent).toContain('/ 2 runs with both grades')
    expect(s.textContent).toContain('2 runs lack one of the two grades')
  })
})

describe('Results › Model × harness · one harness, every model', () => {
  it('draws the table: success, known · unknown, mean tokens with coverage, tasks; one row per model', () => {
    const { container } = renderRig(`#/rig/an:${MINI}:family:alpha-1:baseline`, { data: data() })
    const t = el(container, 'model-performance-table')
    expect(t, 'the model table').toBeTruthy()
    expect(t.querySelector('h2, h3').textContent).toContain('baseline')
    const rows = [...t.querySelectorAll('tbody tr')]
    expect(rows.map((r) => r.querySelector('td').textContent)).toEqual([expect.stringContaining('alpha-1'), expect.stringContaining('beta-2')])
    const cells = (r) => [...r.querySelectorAll('td')].map((td) => td.textContent)
    const a = cells(rows[0]), b = cells(rows[1])
    expect(a[1]).toContain('75.0%')
    expect(a[2]).toBe('3 / 4 · 0')
    expect(a[3]).toContain('1,110')                      // the run without token counts is left out
    expect(a[3]).toContain('3 of 4 runs')
    expect(a[4]).toBe('2 tasks')
    expect(b[1]).toContain('33.3%')
    expect(b[2]).toBe('1 / 3 · 1')
    expect(b[3]).toContain('1,195')
    // the model in focus says so
    expect(rows[0].className).toContain('sel')
    expect(rows[0].textContent).toContain('in focus')
  })
  it('fits a phone: no sideways scroll, the two extra columns step out on a narrow box', () => {
    const { container } = renderRig(`#/rig/an:${MINI}:family:alpha-1:baseline`, { data: data() })
    const t = el(container, 'model-performance-table')
    expect(t.querySelector('.rg-tscroll').className).not.toContain('rg-sticky-col')
    expect([...t.querySelectorAll('thead th')].filter((th) => th.className.includes('rg-cq-hide-sm')).map((th) => th.textContent)).toEqual(['known · unknown', 'tasks'])
  })
  it('follows the harness in focus', () => {
    const { container } = renderRig(`#/rig/an:${MINI}:family:alpha-1:terse`, { data: data() })
    const t = el(container, 'model-performance-table')
    expect(t.querySelector('h2, h3').textContent).toContain('terse')
    expect([...t.querySelectorAll('tbody tr')][0].querySelectorAll('td')[1].textContent).toContain('100.0%')
  })
})
