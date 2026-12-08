// @vitest-environment jsdom
/* The run page fits the window: a two-row header (the title with its actions and Learn, then the meta and the
   figures), and while the run is loading or has no ledger nothing hangs below the page. */
import { afterEach, describe, expect, it } from 'vitest'
import { renderRig, resetRig } from '../../test/rig-testing'
import { tok3Data, rid, TOK } from '../../test/token-fixture'

afterEach(resetRig)
const el = (id, root = document) => root.querySelector(`[data-el~="${id}"]`)
const T4 = 'proj__proj-104', F = rid(T4, 0)
const fb = { run_id: F, task_id: T4 }
const fspans = [{ ...fb, seq: 0, span: 'invoke_agent', status: 'start', harness: { id: 'agentic' } },
  { ...fb, seq: 1, span: 'chat', tool_calls: [{ name: 'read_file' }] }, { ...fb, seq: 2, span: 'execute_tool', 'gen_ai.tool.name': 'read_file', args: { path: 'a.py' }, status: 'ok' },
  { ...fb, seq: 3, span: 'grade', hidden: false }, { ...fb, seq: 4, span: 'invoke_agent', status: 'end', exit_reason: 'submitted' }]
const withRun = (detail) => tok3Data({ [`/results/${TOK}/runs/${F}`]: detail })

describe('the run page header', () => {
  it('is two rows: the title with its actions and Learn, then the meta, the figures and Run facts', () => {
    renderRig(`#/rig/run:${F}`, { data: withRun({ summary: {}, spans: fspans, patch: '', messages: [], issue: '', replay: [] }) })
    const head = el('run-heading')
    const acts = el('run-actions', head)
    expect(head.querySelector('.rg-run-top').contains(head.querySelector('h1'))).toBe(true)
    expect(acts.contains(el('page-learn', head))).toBe(true)
    const sub = el('run-sub', head)
    for (const k of ['run-meta', 'run-numbers', 'run-facts-open']) expect(sub.contains(el(k, head)), k).toBe(true)
  })
})

describe('a run page with nothing to show yet', () => {
  it('a run without a ledger has no harness block and nothing below the page', () => {
    renderRig(`#/rig/run:${F}`, { data: withRun({ summary: {}, spans: [], patch: '', messages: [], issue: '', replay: [] }) })
    expect(document.querySelector('.rg-run-gate')).toBeTruthy()
    expect(document.querySelector('.rg-run-below')).toBeNull()
  })
  it('a run whose ledger is still loading has none either', () => {
    renderRig(`#/rig/run:${F}`, { data: tok3Data({}), fetchImpl: () => new Promise(() => {}) })
    expect(document.querySelector('.rg-run-below')).toBeNull()
  })
})
