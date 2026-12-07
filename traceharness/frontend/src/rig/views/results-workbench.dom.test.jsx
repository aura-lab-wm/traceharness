// @vitest-environment jsdom
/* Outcomes and Judge & integrity: the long per-task list or table shows 40 tasks at a time with a pager, the
   Outcomes figures sit beside the list, and the condition cards share their rows evenly. Every value here is invented. */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../../test/rig-testing'
import { cardsPerRow } from './analysis'

afterEach(resetRig)
const el = (c, name) => c.querySelector(`[data-el~="${name}"]`)
const ids = (n) => Array.from({ length: n }, (_, i) => `t${String(i + 1).padStart(2, '0')}`)

/** the mini fixture with `n` tasks under alpha-1 / baseline, one passing run each */
function manyTasks(n) {
  const data = rigFixture()
  const base = data[`/results/${MINI}/runs`]
  const extra = ids(n).map((t, i) => ({ ...base[0], run_id: `20260101-000000-${(0xb00000 + i).toString(16)}`, task_id: t, repeat_index: 0 }))
  data[`/results/${MINI}/runs`] = [...base, ...extra]
  data[`/results/${MINI}/integrity?harness=baseline`] = { harness: 'baseline', leakage: ids(n).map((t) => ({ task: t, probe: 'none', pass1: 1, patch_issue_similarity: 0.01 })) }
  return data
}

describe('Outcomes', () => {
  it('puts the per-task list on the left and the figures, how they are counted and the retries ladder beside it', () => {
    const { container } = renderRig(`#/rig/an:${MINI}:outcomes:alpha-1:baseline`, { data: rigFixture() })
    const wb = el(container, 'outcomes-workbench')
    expect(wb.querySelector('.rg-an-wbm [data-el~="per-task-repeats"]')).toBeTruthy()
    const rail = el(container, 'outcomes-rail')
    expect([...rail.children].map((n) => n.dataset.el.split(' ')[0])).toEqual(['outcomes-figures', 'outcomes-counted', 'passk-ladder'])
    // the key is above the rows it reads
    const sec = el(container, 'per-task-repeats')
    expect(el(sec, 'per-task-legend').compareDocumentPosition(sec.querySelector('.rg-an-trep')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
  it('in one column the figures come before the list again', () => {
    const css = readFileSync(`${process.cwd()}/src/rig/views/analysis.css`, 'utf8')
    expect(css).toMatch(/@container rgdoc \(max-width:1179px\)\{\s*\.rg-an-wb>\.rg-an-rail>:is\(\[data-el~="outcomes-figures"\],\[data-el~="outcomes-counted"\]\)\{order:-1\}/)
  })
  it('shows 40 tasks at a time, with a pager to the rest', () => {
    const { container } = renderRig(`#/rig/an:${MINI}:outcomes:alpha-1:baseline`, { data: manyTasks(45) })
    const sec = el(container, 'per-task-repeats')
    expect(sec.querySelectorAll('.rg-an-trep')).toHaveLength(40)
    expect(el(sec, 'per-task-pages').textContent).toMatch(/^1–40 of 47 tasks/)
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Next 7 →' })) })
    expect(sec.querySelectorAll('.rg-an-trep')).toHaveLength(7)
    expect(el(sec, 'per-task-pages').textContent).toMatch(/^41–47 of 47 tasks/)
  })
})

describe('Judge & integrity', () => {
  it('shows 40 rows of the per-task table at a time', () => {
    const { container } = renderRig(`#/rig/an:${MINI}:judge`, { data: manyTasks(45) })
    const sec = el(container, 'per-task-oracle')
    expect(sec.querySelectorAll('tbody tr')).toHaveLength(40)
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Next 5 →' })) })
    expect(sec.querySelectorAll('tbody tr')).toHaveLength(5)
  })
})

describe('condition cards', () => {
  it('share their rows evenly instead of leaving one card alone on the last row', () => {
    expect(cardsPerRow(1342, 9)).toBe(5)   // eight fit, so two rows: 5 + 4
    expect(cardsPerRow(1342, 8)).toBe(8)
    expect(cardsPerRow(1600, 9)).toBe(9)
    expect(cardsPerRow(400, 9)).toBe(2)    // two fit: five rows of 2, 2, 2, 2, 1
    expect(cardsPerRow(0, 9)).toBe(0)
  })
})
