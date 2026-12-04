// @vitest-environment jsdom
/* Compare two computer-use runs: the Screens side by side tab opens on the first row where they differ, shows each
   run's own picture with its own marker, one Before/After switch drives both, and coding pairs keep the patch tab. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, miniRuns, MINI } from '../../test/rig-testing'
import { hasScreens, shotsOf } from './ScreenPair'

afterEach(resetRig)
const ID3 = '20260101-000000-a00003', ID2 = '20260101-000000-a00002'
const head = (id) => ({ run_id: id, task_id: 't2', harness_id: 'baseline', 'gen_ai.request.model': 'acme/alpha-1' })
const shot = (before, after, click) => ({ before, after, click, drag_from: null, image: [1920, 1080], target: null, recorded: null, action: click ? 'click' : null, after_later_steps: 0, step_calls: 1 })
function ledger(id, x2) {
  const b = head(id)
  const chat = (seq, step) => ({ ...b, seq, span: 'chat', step, text: '', 'gen_ai.response.finish_reasons': ['tool_calls'], tool_calls: [{ name: 'bash', arguments: {} }] })
  const call = (seq, cmd, native, screen) => ({ ...b, seq, span: 'execute_tool', 'gen_ai.tool.name': 'bash', native_tool: native, args: { command: `${native}: ${cmd}` }, status: 'ok', screen })
  return [
    { ...b, seq: 0, span: 'invoke_agent', status: 'start' },
    chat(1, 0), call(2, 'pyautogui.click(100, 200)', 'computer.left_click', shot(null, 'step0001.png', { x: 100, y: 200 })),
    chat(3, 1), call(4, `pyautogui.click(${x2}, ${x2})`, 'computer.left_click', shot('step0001.png', 'step0002.png', { x: x2, y: x2 })),
    chat(5, 2), call(6, "pyautogui.press('enter')", 'computer.key', shot('step0002.png', 'step0003.png', null)),
    { ...b, seq: 7, span: 'invoke_agent', status: 'end', exit_reason: 'submitted' },
  ]
}
const summaryOf = (id) => miniRuns().find((r) => r.run_id === id)
const data = (a = ledger(ID3, 300), b = ledger(ID2, 500)) => ({
  ...rigFixture(),
  [`/results/${MINI}/runs/${ID3}`]: { summary: summaryOf(ID3), spans: a, patch: '', messages: [], issue: '', replay: [] },
  [`/results/${MINI}/runs/${ID2}`]: { summary: summaryOf(ID2), spans: b, patch: '', messages: [], issue: '', replay: [] },
})
const q = (c, el) => c.querySelector(`[data-el~="${el}"]`)
const side = (c, tag) => q(c, `pair-side-${tag}`)
const pics = (el) => [...el.querySelectorAll('image')].map((i) => i.getAttribute('href').split('/').pop())
const dot = (el) => el.querySelector('.rg-ss-svg:not(.close) .dot')

describe('screens of two computer-use runs, side by side', () => {
  it('opens on the first row that differs, each side with its own picture and marker', () => {
    const { container } = renderRig(`#/rig/cmp:${ID3}:${ID2}`, { data: data() })
    expect(screen.getByRole('tab', { name: 'Screens side by side' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByRole('tab', { name: 'Patch diff' })).toBeNull()
    expect(q(container, 'pair-row').textContent).toBe('Row 2 of 3')
    expect(q(container, 'pair-state').textContent).toBe('different action')
    expect(pics(side(container, 'A'))[0]).toBe('step0001.png')
    expect(dot(side(container, 'A')).getAttribute('cx')).toBe('300')
    expect(dot(side(container, 'B')).getAttribute('cx')).toBe('500')
    expect(side(container, 'A').querySelector('a').getAttribute('href')).toBe(`#/rig/run:${ID3}:s2`)
    expect(side(container, 'A').textContent).toContain('click at (300, 300)')
    const cells = [...container.querySelectorAll('.rg-sp-cell')]
    expect(cells.map((x) => [x.classList.contains('differs'), x.getAttribute('aria-current') === 'true'])).toEqual([[false, false], [true, true], [false, false]])
  })

  it('one switch shows Before or After on both sides, and says once what they are', () => {
    const { container } = renderRig(`#/rig/cmp:${ID3}:${ID2}`, { data: data() })
    expect(side(container, 'A').querySelector('[data-el="step-screen-pick"]')).toBeNull()
    expect(q(container, 'pair-what').textContent).toBe('each screen just before its action ran')
    expect(container.querySelectorAll('[data-el="step-screen-what"]')).toHaveLength(0)
    expect(side(container, 'A').textContent).not.toMatch(/^.*\bScreen\b/)
    act(() => { fireEvent.click(within(q(container, 'pair-pick')).getByRole('button', { name: 'After' })) })
    expect([pics(side(container, 'A'))[0], pics(side(container, 'B'))[0]]).toEqual(['step0002.png', 'step0002.png'])
    expect(q(container, 'pair-what').textContent).toBe('each screen after its action ran')
  })

  it('a side says so when its own picture is not the one asked for', () => {
    const { container } = renderRig(`#/rig/cmp:${ID3}:${ID2}`, { data: data() })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Row 1: same action' })) })
    // the first step has no Before: each side shows its After and says why
    const notes = [...container.querySelectorAll('[data-el="step-screen-what"]')].map((x) => x.textContent)
    expect(notes).toEqual(Array(2).fill('After: the screen after this action ran. No Before picture: the recording did not keep the screen from just before this action.'))
  })

  it('a side\'s own note sits under its picture, so a note on one side does not push only that picture down', () => {
    const { container } = renderRig(`#/rig/cmp:${ID3}:${ID2}`, { data: data() })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Row 1: same action' })) })
    const a = side(container, 'A')
    const pic = a.querySelector('.rg-ss-svg:not(.close)')
    const note = a.querySelector('[data-el="step-screen-what"]')
    expect(pic.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // the head and the picture are the side's two rows, shared with the other side
    expect([...a.children].map((x) => x.className)).toEqual(['rg-sp-head', 'rg-ss'])
  })

  it('moves by row with the buttons, the strip and the keys, and jumps back to the first difference', () => {
    const { container } = renderRig(`#/rig/cmp:${ID3}:${ID2}`, { data: data() })
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Next row' })) })
    expect(q(container, 'pair-row').textContent).toBe('Row 3 of 3')
    expect(q(container, 'pair-state').textContent).toBe('same action')
    expect(side(container, 'B').textContent).toContain("key pyautogui.press('enter')")
    act(() => { fireEvent.click(q(container, 'pair-first')) })
    expect(q(container, 'pair-row').textContent).toBe('Row 2 of 3')
    act(() => { fireEvent.keyDown(q(container, 'screen-pair'), { key: 'k' }) })
    expect(q(container, 'pair-row').textContent).toBe('Row 1 of 3')
    expect(screen.getByRole('button', { name: 'Previous row' }).disabled).toBe(true)
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Row 3: same action' })) })
    expect(q(container, 'pair-row').textContent).toBe('Row 3 of 3')
  })

  it('the Aligned steps tab is still there', () => {
    const { container } = renderRig(`#/rig/cmp:${ID3}:${ID2}`, { data: data() })
    act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Aligned steps' })) })
    expect(q(container, 'screen-pair')).toBeNull()
    expect(q(container, 'divergence').querySelector('tr.sel')).toBeTruthy()
  })

  it('a pair where one run has no screenshots keeps the coding tabs', () => {
    const plain = ledger(ID2, 500).map(({ screen: _s, ...x }) => x)
    const { container } = renderRig(`#/rig/cmp:${ID3}:${ID2}`, { data: data(ledger(ID3, 300), plain) })
    expect(screen.getByRole('tab', { name: 'Patch diff' })).toBeTruthy()
    expect(q(container, 'screen-pair')).toBeNull()
  })
})

describe('helpers', () => {
  it('finds the screens of a step and of a ledger', () => {
    const l = ledger(ID3, 300)
    expect(hasScreens(l)).toBe(true)
    expect(hasScreens(l.map(({ screen: _s, ...x }) => x))).toBe(false)
    expect(hasScreens(null)).toBe(false)
    const bySeq = new Map([[4, l[4]]])
    expect(shotsOf({ tools: [{ seq: 4 }, { seq: 9 }] }, bySeq)).toEqual([l[4]])
    expect(shotsOf(null, bySeq)).toEqual([])
  })
})
