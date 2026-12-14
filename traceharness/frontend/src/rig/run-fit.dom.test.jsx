// @vitest-environment jsdom
/* The run page fits the window: a two-row header (the title with its actions and Learn, then the meta and the
   figures), and while the run is loading or has no ledger nothing hangs below the page. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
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
  it('Run facts opens as a panel whose edge drags it wider, like every list beside a page', () => {
    renderRig(`#/rig/run:${F}`, { data: withRun({ summary: {}, spans: fspans, patch: '', messages: [], issue: '', replay: [] }), storage: { 'rig.split.run-facts': '300' } })
    expect(document.querySelector('[data-el="run-facts-resize"]')).toBeNull()
    act(() => { fireEvent.click(el('run-facts-open')) })
    const edge = document.querySelector('[data-el="run-facts-resize"]')
    expect(edge.getAttribute('aria-label')).toBe('Resize the facts panel')
    act(() => { fireEvent.keyDown(edge, { key: 'ArrowLeft' }) })
    expect(document.querySelector('.rg-cx-cols').style.getPropertyValue('--rig-cx-facts-w')).toBe('316px')
    // the step panel beside the steps has its own edge
    expect(document.querySelector('[data-el="run-step-resize"]').getAttribute('aria-label')).toBe('Resize the step panel')
  })
  it('opens Run facts from a small button, so the figures row stays a line of text high', () => {
    renderRig(`#/rig/run:${F}`, { data: withRun({ summary: {}, spans: fspans, patch: '', messages: [], issue: '', replay: [] }) })
    expect(el('run-facts-open').classList.contains('sm')).toBe(true)
  })
})

describe('a run page with nothing to show yet', () => {
  it('a run without a ledger has no harness block and nothing below the page', () => {
    renderRig(`#/rig/run:${F}`, { data: withRun({ summary: {}, spans: [], patch: '', messages: [], issue: '', replay: [] }) })
    expect(document.querySelector('.rg-run-gate')).toBeTruthy()
    expect(document.querySelector('.rg-run-below')).toBeNull()
  })
  it('a run whose ledger is still loading has none either: the page is drawn, its steps say they are loading', () => {
    renderRig(`#/rig/run:${F}`, { data: tok3Data({}), fetchImpl: () => new Promise(() => {}) })
    expect(document.querySelector('.rg-run .rg-run-gate [data-el="loading-state"]')).toBeTruthy()
    expect(document.querySelector('.rg-run-below')).toBeNull()
  })
})

describe('the steps toolbar', () => {
  it('keeps its info tips beside Find and puts the layers last, so a narrow column wraps only the layers', () => {
    renderRig(`#/rig/run:${F}`, { data: withRun({ summary: {}, spans: fspans, patch: '', messages: [], issue: '', replay: [] }) })
    const bar = el('steps-toolbar')
    const kids = [...bar.children]
    const at = (sel) => kids.findIndex((k) => k.matches(sel) || k.querySelector(sel))
    expect(at('[data-el~="step-find"]')).toBeGreaterThanOrEqual(0)
    expect(at('[data-el~="run-keys-info"]')).toBeGreaterThan(at('[data-el~="step-find"]'))
    expect(at('[data-el~="step-layers"]')).toBe(kids.length - 1)
  })
})
