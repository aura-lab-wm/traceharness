// @vitest-environment jsdom
/* Run console: rows from tool calls, risk from the replay, interventions recorded vs replayed. */
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, miniRuns, MINI } from '../../../test/rig-testing'
import { consoleModel, interventions, testResult, RunConsole, screenRow, stepHead } from './console'

afterEach(resetRig)
const ID = '20260101-000000-a00002'
const base = { run_id: ID, task_id: 't2', harness_id: 'baseline', 'gen_ai.request.model': 'acme/alpha-1' }
const chat = (seq, step, calls) => ({ ...base, seq, span: 'chat', step, text: '', 'gen_ai.response.finish_reasons': ['tool_calls'], tool_calls: calls.map((name) => ({ name, arguments: {} })) })
const tool = (seq, name, args, extra = {}) => ({ ...base, seq, span: 'execute_tool', 'gen_ai.tool.name': name, args, status: 'ok', ...extra })
const spans = [
  { ...base, seq: 0, span: 'invoke_agent', status: 'start', harness: { sentinel: { enabled: true, threshold: 0.5 } } },
  chat(1, 0, ['read_file']), tool(2, 'read_file', { path: 'src/a.py' }, { result_preview: 'x' }),
  chat(3, 1, ['edit_file']), { ...base, seq: 4, span: 'edit', path: 'src/a.py', lines_added: 3, lines_removed: 1, tool: 'edit_file' }, tool(5, 'edit_file', { path: 'src/a.py' }),
  chat(6, 2, ['run_tests']), tool(7, 'run_tests', {}, { result_preview: 'exit=1\nFAILED (failures=2)', tests_passed: false }),
  chat(8, 3, ['submit']), tool(9, 'submit', {}, { result_preview: 'submitted' }),
]
const replay = [0.4, 0.3, 0.7, 0.55].map((risk, i) => ({ step: i, risk, patterns: i >= 2 ? ['submit_without_verify'] : [], explain: [], pending: [], recorded: null }))
const data = (r = replay) => ({
  ...rigFixture(),
  '/sentinel': { active: 'm', default_config: { threshold: 0.6 }, patterns: { submit_without_verify: { severity: 'high', nudge: 'Run the tests before you submit.' } }, models: [] },
  [`/results/${MINI}/runs/${ID}`]: { summary: miniRuns().find((x) => x.run_id === ID), spans, replay: r, patch: '', messages: [], issue: '' },
})

// a computer-use run: the importer put a `screen` on each call
const SCR = { before: 'step0001.png', after: 'step0002.png', click: { x: 960.4, y: 600 }, drag_from: null, image: [1920, 1080], target: null, recorded: null, action: 'scroll', after_later_steps: 0, step_calls: 1 }
const shotSpans = [
  { ...base, seq: 0, span: 'invoke_agent', status: 'start' },
  chat(1, 0, ['bash']), tool(2, 'bash', { command: 'computer.scroll: pyautogui.scroll(-5, 960, 600)\n' }, { native_tool: 'computer.scroll', screen: SCR }),
  chat(3, 1, ['bash']), tool(4, 'bash', { command: 'computer.key: pyautogui.press("enter")\n' }, { native_tool: 'computer.key', screen: { ...SCR, click: null, action: null, before: 'step0002.png', after: 'step0003.png' } }),
]

describe('computer-use rows', () => {
  it('name the action and its target, not the shell line they were imported under', () => {
    expect(screenRow(shotSpans[2])).toEqual({ name: 'scroll', arg: 'at (960, 600)' })
    expect(screenRow(shotSpans[4])).toEqual({ name: 'key', arg: 'pyautogui.press("enter")' })
    expect(screenRow({ ...shotSpans[4], native_tool: 'write_desktop', args: { command: 'write_desktop: {"content": "hi"}' } })).toEqual({ name: 'write', arg: '{"content": "hi"}' })
    expect(screenRow({ ...shotSpans[2], native_tool: 'click_desktop', screen: { ...SCR, action: 'click', target: 'OK button' } })).toEqual({ name: 'click', arg: 'OK button' })
    expect(screenRow({ ...shotSpans[2], native_tool: 'shell', args: { command: 'ls -la' }, screen: { ...SCR, click: null, action: null } })).toEqual({ name: 'shell', arg: 'ls -la' })
    expect(screenRow(spans[2])).toBeNull()
    expect(screenRow({ ...spans[2], screen: 'x' })).toBeNull()
    const m = consoleModel(shotSpans, [], null)
    expect(m.rows.map((r) => [r.name, r.arg])).toEqual([['scroll', 'at (960, 600)'], ['key', 'pyautogui.press("enter")']])
  })

  it('read the same way in the step list', () => {
    const one = { tools: [shotSpans[2]], calls: [], n: 1 }
    expect(stepHead(one)).toEqual({ label: 'scroll at (960, 600)', head: 'scroll', rest: 'at (960, 600)' })
    expect(stepHead({ ...one, tools: [shotSpans[2], shotSpans[4]] }).rest).toBe('at (960, 600) (+1 more)')
    expect(stepHead({ tools: [spans[2]], calls: [], n: 1 }).head).toBe('read_file')
  })

  it('give the picture the wider column, read the action, then the reply, then the picture, and fetch the next step\'s pictures', () => {
    const made = []
    const Real = globalThis.Image
    globalThis.Image = class { constructor() { made.push(this) } }
    try {
      const said = shotSpans.map((x) => (x.seq === 1 ? { ...x, text: 'Scroll down to the form.' } : x))
      const d = { ...data(), [`/results/${MINI}/runs/${ID}`]: { summary: miniRuns().find((x) => x.run_id === ID), spans: said, replay: [], patch: '', messages: [], issue: '' } }
      const { container } = renderRig('#/rig/run:a00002:s1', { data: d })
      expect(container.querySelector('[data-el="run-console"]').classList.contains('rg-cx-screens')).toBe(true)
      const panel = container.querySelector('[data-el="step-detail"]')
      const at = (k) => panel.querySelector(`[data-el="${k}"]`)
      const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
      expect(before(at('tool-call'), at('step-reply'))).toBe(true)
      expect(before(at('step-reply'), at('step-screen'))).toBe(true)
      expect(made.map((i) => i.src).some((u) => u.endsWith('/screens/step0003.png'))).toBe(true)
    } finally { globalThis.Image = Real }
  })

  it('leave Sentinel\'s coding-run risk and nudges off a computer-use run', () => {
    const r = [{ step: 0, risk: 0.9, patterns: ['submit_without_verify'], explain: [], pending: [], recorded: null }, { step: 1, risk: 0.8, patterns: [], explain: [], pending: [], recorded: null }]
    const d = { ...data(), [`/results/${MINI}/runs/${ID}`]: { summary: miniRuns().find((x) => x.run_id === ID), spans: shotSpans, replay: r, patch: '', messages: [], issue: '' } }
    const { container } = renderRig('#/rig/run:a00002:s1', { data: d })
    expect(container.querySelectorAll('.rg-cx-rk')).toHaveLength(0)
    expect(container.textContent).not.toMatch(/Run the tests before you submit/)
  })

  it('leave a coding run as it was', () => {
    const { container } = renderRig('#/rig/run:a00002', { data: data() })
    expect(container.querySelector('[data-el="run-console"]').classList.contains('rg-cx-screens')).toBe(false)
    expect(container.querySelectorAll('.rg-cx-rk').length).toBeGreaterThan(0)
  })
})

describe('console model (pure)', () => {
  it('one row per tool call, with arg, edit delta, test chip and the risk of its reply', () => {
    const m = consoleModel(spans, replay, false)
    expect(m.rows.map((r) => [r.n, r.letter, r.name, r.arg])).toEqual([[1, 'R', 'read_file', 'src/a.py'], [2, 'E', 'edit_file', 'src/a.py +3 −1'], [3, 'T', 'run_tests', ''], [4, 'S', 'submit', '']])
    expect(m.rows[2].chip).toEqual({ tone: 'bad', text: '2 failed' })
    expect(m.rows[3].chip).toEqual({ tone: 'bad', text: 'Fail' })
    expect(m.rows.map((r) => r.risk)).toEqual([0.4, 0.3, 0.7, 0.55])
  })
  it('parses test output, never guesses', () => {
    expect(testResult({ result_preview: 'Ran 5 tests in 0.1s\n\nOK' })).toEqual({ tone: 'ok', text: '5 passed' })
    expect(testResult({ result_preview: '3 failed, 2 passed' })).toEqual({ tone: 'bad', text: '3 failed' })
    expect(testResult({ result_preview: 'hm' })).toBeNull()
  })
  it('replayed interventions fire when a detector first appears; a recorded verdict wins', () => {
    const m = consoleModel(spans, replay, null)
    const iv = interventions(m, { submit_without_verify: { severity: 'high', nudge: 'N' } })
    expect(iv).toHaveLength(1)
    expect(iv[0]).toMatchObject({ verdict: 'flag', id: 'submit_without_verify', source: 'replayed', text: 'N', sev: 'high', after: 7 })
    const rec = replay.map((r, i) => (i === 1 ? { ...r, recorded: { risk: 0.9, patterns: ['repeat_loop'], action: 'nudge', text: 'stop' } } : r))
    const m2 = consoleModel(spans, rec, null)
    expect(m2.rows[1].risk).toBe(0.9)
    expect(interventions(m2, {}).find((v) => v.source === 'recorded')).toMatchObject({ verdict: 'nudge', id: 'repeat_loop', text: 'stop' })
  })
  it('a replayed detector that drops out and fires again is flagged once', () => {
    const flicker = [['repeat_loop'], [], ['repeat_loop'], ['repeat_loop']].map((patterns, i) => ({ step: i, risk: 0.5, patterns, explain: [], pending: [], recorded: null }))
    const iv = interventions(consoleModel(spans, flicker, null), {})
    expect(iv.map((v) => [v.id, v.k])).toEqual([['repeat_loop', 0]])
  })
})

describe('run console catalogue', () => {
  it('names, severity and nudge of a plugin detector come from /sentinel/plugins', () => {
    const plug = replay.map((r, i) => ({ ...r, patterns: i >= 1 ? ['unverified_edit_streak'] : [] }))
    const { container } = renderRig('#/rig/run:a00002', { data: data(plug) })
    const card = container.querySelector('[data-el="intervention"]')
    expect(card.textContent).toContain('unverified_edit_streak')
    expect(card.textContent).toContain('high')
    expect(card.textContent).toContain('Run the tests now and read the failure before editing again.')
  })
})

describe('run console', () => {
  it('shows step rows, risk at the playhead, the replayed intervention, detectors and counts; a row or an arrow moves the playhead and the link', () => {
    const { container } = renderRig('#/rig/run:a00002', { data: data() })
    const con = () => container.querySelector('[data-el="run-console"]')   // a step change remounts the page
    expect(con().querySelectorAll('.rg-cx-st')).toHaveLength(4)
    expect(con().textContent).toContain('Scored on replay. Sentinel was on in this harness')
    expect(con().textContent).toContain('Threshold 0.50')            // the run's own harness config wins
    expect(con().querySelector('[data-el="console-step"]').textContent).toBe('step 1 / 4')
    expect(con().querySelector('[data-el="console-risk"] b').textContent).toBe('0.400')
    const iv = con().querySelector('[data-el="intervention"]')
    expect(iv.textContent).toContain('flag · submit_without_verify')
    expect(iv.textContent).toContain('Run the tests before you submit.')
    expect(iv.textContent.toLowerCase()).toContain('replayed')
    expect(con().querySelector('.rg-cx-dets li.fired').textContent).toContain('step 3')
    expect(con().querySelector('.rg-cx-st[data-n="3"]').textContent).toContain('2 failed')   // the step's outcome badge
    act(() => { fireEvent.click(con().querySelector('.rg-cx-st[data-n="4"] .rg-cx-rowb')) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s4`)
    expect(con().querySelector('[data-el="console-step"]').textContent).toBe('step 4 / 4')
    expect(con().querySelector('[data-el="console-risk"] b').textContent).toBe('0.550')
    expect(con().querySelector('[data-el="console-risk"]').textContent).toContain('−0.150 from step 3')
    act(() => { fireEvent.keyDown(con().querySelector('.rg-cx-st.cur .rg-cx-rowb'), { key: 'ArrowUp' }) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s3`)
    expect(con().querySelector('[data-el="console-step"]').textContent).toBe('step 3 / 4')
    expect(document.activeElement).toBe(con().querySelector('.rg-cx-st.cur .rg-cx-rowb'))   // the keyboard stays in the list
    act(() => { fireEvent.keyDown(document.activeElement, { key: 'j' }) })                    // j on a focused row works too
    expect(location.hash).toBe(`#/rig/run:${ID}:s4`)
    expect(document.activeElement).toBe(con().querySelector('.rg-cx-st.cur .rg-cx-rowb'))
    expect(within(con()).getAllByRole('listitem').length).toBeGreaterThan(4)
  })
  it('j and k, and the arrow keys, move the playhead from anywhere on the focused run page, but not while typing', () => {
    const { container } = renderRig('#/rig/run:a00002', { data: data() })
    act(() => { fireEvent.keyDown(document.body, { key: 'j' }) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s2`)
    act(() => { fireEvent.keyDown(document.body, { key: 'j' }) })
    act(() => { fireEvent.keyDown(document.body, { key: 'k' }) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s2`)
    act(() => { fireEvent.keyDown(document.body, { key: 'ArrowDown' }) })                     // the list need not have focus
    expect(location.hash).toBe(`#/rig/run:${ID}:s3`)
    act(() => { fireEvent.keyDown(document.body, { key: 'ArrowUp' }) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s2`)
    const field = document.createElement('input')
    container.querySelector('#rig-doc-main').appendChild(field)
    act(() => { fireEvent.keyDown(field, { key: 'j' }) })
    act(() => { fireEvent.keyDown(field, { key: 'ArrowDown' }) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s2`)
    field.remove()
    act(() => { fireEvent.keyDown(document.body, { key: 'j', altKey: true }) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s2`)
    act(() => { fireEvent.keyDown(container.querySelector('[data-el="step-detail"]'), { key: 'ArrowDown' }) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s2`)                                         // arrows inside the step detail scroll it
    expect(container.querySelector('[data-el="run-keys"]').textContent).toContain('next / previous step')
  })
  it('without a replay there is no invented curve', () => {
    const { container } = renderRig('#/rig/run:a00002', { data: data([]) })
    const con = container.querySelector('[data-el="run-console"]')
    expect(con.querySelector('.rg-cx-spark')).toBeNull()
    expect(con.textContent).toContain('no risk curve to draw')
  })
  it('Replay run starts the playhead at step 1 and announces risk politely', () => {
    const { container } = renderRig('#/rig/run:a00002', { data: data() })
    const con = container.querySelector('[data-el="run-console"]')
    act(() => { fireEvent.click(con.querySelector('[data-el="console-replay"]')) })
    expect(con.querySelector('[data-el="console-step"]').textContent).toBe('step 1 / 4')
    expect(con.querySelector('[data-el="console-risk"]').getAttribute('aria-live')).toBe('polite')
    expect(con.querySelectorAll('.rg-cx-st.future')).toHaveLength(3)
  })
})

/* A step row is a real link to the step's address (run:<id>:s<n>): it can be copied or opened in a new
   tab, and a plain click selects the step. */
describe('run console: step rows are links', () => {
  it('each row links to its step; a plain click selects it, a modified click is left to the browser', () => {
    const { container } = renderRig('#/rig/run:a00002', { data: data() })
    const row = (n) => container.querySelector(`[data-el="run-console"] .rg-cx-st[data-n="${n}"] .rg-cx-rowb`)
    expect(row(2).tagName).toBe('A')
    expect(row(2).getAttribute('href')).toBe(`#/rig/run:${ID}:s2`)
    const start = location.hash
    const shift = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, shiftKey: true })
    act(() => { row(3).dispatchEvent(shift) })
    expect(shift.defaultPrevented).toBe(false)
    expect(location.hash).toBe(start)
    act(() => { fireEvent.click(row(2)) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s2`)
    act(() => { fireEvent.keyDown(row(2), { key: ' ' }) })
    expect(location.hash).toBe(`#/rig/run:${ID}:s2`)
  })
})

describe('console model: edit pairing, placeholders, test chips', () => {
  const edit = (seq, extra = {}) => ({ ...base, seq, span: 'edit', path: 'src/a.py', lines_added: 3, lines_removed: 1, tool: 'edit_file', ...extra })
  it('pairs an edit that comes AFTER its tool row (captured ledgers) and never carries one onto a later row', () => {
    const sp = [chat(1, 0, ['edit_file']), tool(2, 'edit_file', { path: 'src/a.py' }), edit(3),
      chat(4, 1, ['edit_file']), tool(5, 'edit_file', { path: 'src/b.py' }),
      chat(6, 2, ['edit_file']), edit(7, { path: 'src/c.py' }), chat(8, 3, ['edit_file']), tool(9, 'edit_file', { path: 'src/c.py' })]
    const m = consoleModel(sp, [], null)
    expect(m.rows.map((r) => r.arg)).toEqual(['src/a.py +3 −1', 'src/b.py', 'edit_file', 'src/c.py'])
    expect(m.rows[1].edit).toBeNull()
    expect(m.rows[3].edit).toBeNull()                     // the stale edit from another reply is not attached
  })
  it('omits the delta when the edit span has no counts', () => {
    const sp = [chat(1, 0, ['edit_file']), edit(2, { line_counts_known: false, lines_added: 0, lines_removed: 0 }), tool(3, 'edit_file', { path: 'src/a.py' }),
      chat(4, 1, ['edit_file']), edit(5, { lines_added: undefined, lines_removed: undefined }), tool(6, 'edit_file', { path: 'src/a.py' })]
    expect(consoleModel(sp, [], null).rows.map((r) => r.arg)).toEqual(['src/a.py', 'src/a.py'])
  })
  it('omits the 0/0 placeholder the nebius importer writes for every SWE-agent edit', () => {
    const sp = [chat(1, 0, ['edit_file']), tool(2, 'edit_file', { path: 'memset.py' }), edit(3, { path: 'memset.py', lines_added: 0, lines_removed: 0 })]
    expect(consoleModel(sp, [], null).rows.map((r) => r.arg)).toEqual(['memset.py'])
  })
  it('"0 failed, 5 passed" is a pass', () => {
    expect(testResult({ result_preview: '0 failed, 5 passed' })).toEqual({ tone: 'ok', text: '5 passed' })
  })
  it('a reply whose tool call produced no execute_tool span keeps a placeholder row and its risk', () => {
    const sp = [chat(1, 0, ['read_file']), tool(2, 'read_file', { path: 'a' }), chat(3, 1, ['run_tests'])]
    const rp = [0.2, 0.8].map((risk, i) => ({ step: i, risk, patterns: i ? ['repeat_loop'] : [], recorded: null }))
    const m = consoleModel(sp, rp, null)
    expect(m.rows.map((r) => [r.name, r.rIdx, r.risk])).toEqual([['read_file', 0, 0.2], ['no result recorded', 1, 0.8]])
    expect(interventions(m, {})).toHaveLength(1)
  })
})

describe('run console: playhead and keys', () => {
  const run = { id: ID, task: 't2', model: 'acme/alpha-1', exit: 'done' }
  let setExt
  const Harness = () => {
    const [sel, setSel] = useState(null)
    setExt = setSel
    return <RunConsole run={run} spans={spans} replay={replay} sel={sel} onSel={setSel} verdictOf={false} />
  }
  const mount = () => renderRig('#/rig/', { data: data(), Root: Harness }).container.querySelector('[data-el="run-console"]')
  const stepText = (con) => con.querySelector('[data-el="console-step"]').textContent

  it('a finished replay hands the playhead back, and an outside selection still moves it', () => {
    vi.useFakeTimers()
    try {
      const con = mount()
      act(() => { fireEvent.click(con.querySelector('[data-el="console-replay"]')) })
      for (let i = 0; i < 6; i++) act(() => { vi.advanceTimersByTime(750) })
      expect(stepText(con)).toBe('step 4 / 4')
      expect(con.querySelector('[data-el="console-replay"]').textContent).toBe('Replay run')   // not replaying, not locked
      act(() => { setExt(2) })
      expect(stepText(con)).toBe('step 1 / 4')
    } finally { vi.useRealTimers() }
  })
  it('while replaying the button stops the replay, and the playhead stays where it stopped', () => {
    vi.useFakeTimers()
    try {
      const con = mount()
      const btn = () => con.querySelector('[data-el="console-replay"]')
      act(() => { fireEvent.click(btn()) })
      expect(btn().textContent).toBe('Stop replay')
      expect(con.querySelector('[data-el="console-replaying"]').textContent).toBe('Replaying…')
      act(() => { vi.advanceTimersByTime(750) })
      expect(stepText(con)).toBe('step 2 / 4')
      act(() => { fireEvent.click(btn()) })
      expect(btn().textContent).toBe('Replay run')
      expect(con.querySelector('[data-el="console-replaying"]')).toBeNull()
      expect(con.querySelectorAll('.rg-cx-st.future')).toHaveLength(0)
      for (let i = 0; i < 4; i++) act(() => { vi.advanceTimersByTime(750) })
      expect(stepText(con)).toBe('step 2 / 4')
      expect(con.querySelector('[data-el="console-replayed"]').textContent).toBe('Replay stopped at step 2')
    } finally { vi.useRealTimers() }
  })
  it('a replay that ends where it began still says it ran: "Replay finished at step 4"', () => {
    vi.useFakeTimers()
    try {
      const con = mount()
      act(() => { setExt(9) })                                         // the playhead on the last step, as a link to it opens
      expect(stepText(con)).toBe('step 4 / 4')
      act(() => { fireEvent.click(con.querySelector('[data-el="console-replay"]')) })
      for (let i = 0; i < 6; i++) act(() => { vi.advanceTimersByTime(750) })
      expect(stepText(con)).toBe('step 4 / 4')
      expect(con.querySelector('[data-el="console-replayed"]').textContent).toBe('Replay finished at step 4')
      act(() => { setExt(2) })                                         // a selection from elsewhere moves the playhead
      expect(con.querySelector('[data-el="console-replayed"]')).toBeNull()      // gone once the playhead moves on
    } finally { vi.useRealTimers() }
  })
  it('in reduced motion a Step playhead press does not lock the playhead', () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} }))
    const con = mount()
    act(() => { fireEvent.click(con.querySelector('[data-el="console-replay"]')) })
    expect(stepText(con)).toBe('step 2 / 4')                       // from the default step 1, one step on
    act(() => { setExt(5) })
    expect(stepText(con)).toBe('step 2 / 4')
    expect(con.querySelectorAll('.rg-cx-st .rg-cx-rowb[aria-current="step"]')).toHaveLength(1)
  })
  it('arrow keys typed inside the selected step are not intercepted', () => {
    const con = mount()
    act(() => { fireEvent.click(con.querySelector('.rg-cx-st[data-n="1"] .rg-cx-rowb')) })
    const xp = con.querySelector('[data-el="step-detail"]')
    expect(xp).not.toBeNull()
    expect(fireEvent.keyDown(xp, { key: 'ArrowDown' })).toBe(true)   // not default-prevented
    expect(stepText(con)).toBe('step 1 / 4')
  })
  it('files edited counts distinct paths of recorded edits only, not blocked or unpaired edit calls', () => {
    const sp = [chat(1, 0, ['edit_file']), { ...base, seq: 2, span: 'edit', path: 'src/a.py', lines_added: 1, lines_removed: 0 }, tool(3, 'edit_file', { path: 'src/a.py' }),
      chat(4, 1, ['edit_file']), tool(5, 'edit_file', { path: 'src/blocked.py' }, { status: 'blocked' })]
    // the playhead on step 2, so both the recorded edit and the blocked one are behind it
    const { container } = renderRig('#/rig/', { data: data(), Root: () => <RunConsole run={run} spans={sp} replay={[]} sel={4} onSel={() => {}} verdictOf={false} /> })
    const kv = [...container.querySelectorAll('.rg-cx-kv div')].find((d) => d.textContent.startsWith('files edited'))
    expect(kv.querySelector('b').textContent).toBe('1')
  })
  it('follows prefers-reduced-motion changes while mounted', () => {
    let cb, matches = false
    vi.stubGlobal('matchMedia', (q) => ({ get matches() { return matches }, media: q, addEventListener: (_, f) => { cb = f }, removeEventListener() {} }))
    const con = mount()
    expect(con.querySelector('[data-el="console-replay"]').textContent).toBe('Replay run')
    matches = true
    act(() => { cb() })
    expect(con.querySelector('[data-el="console-replay"]').textContent).toBe('Step playhead')
  })
  it('a selection that cites an edit span (evidence "first edit") lands on that edit row, not the row before it', () => {
    // fixture order is native: edit span seq 4, then its edit_file tool row seq 5 (row 2)
    const { container } = renderRig('#/rig/', { data: data(), Root: () => <RunConsole run={run} spans={spans} replay={replay} sel={4} onSel={() => {}} verdictOf={false} /> })
    expect(stepText(container.querySelector('[data-el="run-console"]'))).toBe('step 2 / 4')
  })
  it('shows no risk figure when the step has no risk', () => {
    const { container } = renderRig('#/rig/', { data: data(), Root: () => <RunConsole run={run} spans={spans} replay={replay.map((r, i) => (i === 3 ? { ...r, risk: null } : r))} sel={8} onSel={() => {}} verdictOf={false} /> })
    expect(container.querySelector('[data-el="console-risk"] b').textContent).toBe('—')
  })
  it('a tool call shows its duration and a Pin; an edit event gets its own Pin', () => {
    const timed = spans.map((x) => (x.span === 'execute_tool' ? { ...x, duration_ms: 37 } : x))
    const { container } = renderRig('#/rig/', { data: data(), Root: () => <RunConsole run={{ ...run, wall: 5000 }} spans={timed} replay={replay} sel={3} onSel={() => {}} verdictOf={false} /> })
    const call = container.querySelector('[data-el="tool-call"]')
    expect(call.querySelector('[data-el="tool-duration"]').textContent).toBe('37 ms')
    expect(within(call).getByRole('button', { name: /^Pin a00002 #5 / })).toBeTruthy()
    expect(within(call).getByRole('button', { name: /^Pin a00002 #4 · edit src\/a\.py/ })).toBeTruthy()
  })
})
