// @vitest-environment jsdom
/* views/analysis.jsx — the eight analysis steps and the trajectory explorer on the hand-countable
   `mini` fixture (testing.jsx). Extra endpoints are spread onto rigFixture(), never edited in it. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../../test/rig-testing'
import { workspaceServer, workspaceFetch } from '../../../test/workspace-server'
import { resetWorkspaces } from '../workspaces'
import { views, taskShift, proposeOut } from './analysis.jsx'
import { normRuns, prime } from '../data'

afterEach(() => { resetWorkspaces(); resetRig() })

const M1 = 'acme/alpha-1', M2 = 'acme/beta-2'
function data() {
  const f = rigFixture()
  const metrics = f[`/results/${MINI}/metrics`]
  metrics.cells[0] = {
    ...metrics.cells[0], 'pass^3': 0.5, 'pass@3': 1, pass1_strong: 0.5,
    tasks: { t1: { n: 2, c: 2, pass1: 1, outcomes: [true, true] }, t2: { n: 2, c: 1, pass1: 0.5, outcomes: [true, false] } },
    passk_curve: [{ k: 1, pass_at_k: 0.75, pass_pow_k: 0.75 }, { k: 2, pass_at_k: 1, pass_pow_k: 0.5 }],
  }
  const exp = f[`/results/${MINI}/experiment`]
  f[`/results/${MINI}/experiment`] = {
    ...exp, outcome: 'hidden_pass', a_levels: [M1, M2], b_levels: ['baseline', 'terse'],
    cells: [{ a: M1, b: 'baseline', n: 4, pass1: 0.75, ci95: [0.5, 1] }, { a: M1, b: 'terse', n: 4, pass1: 1, ci95: [1, 1] },
      { a: M2, b: 'baseline', n: 3, pass1: 1 / 3, ci95: [0, 0.5] }, { a: M2, b: 'terse', n: 4, pass1: 0.75, ci95: [0.5, 1] }],
    anova: { n: 15, ss_total: 3.2, dropped: [], table: [
      { term: 'model (A)', SS: 0.64, df: 1, MS: 0.64, F: 4.1, share: 0.2 }, { term: 'harness (B)', SS: 0.16, df: 1, MS: 0.16, F: 1.02, share: 0.05 },
      { term: 'residual (repeats)', SS: 2.4, df: 12, MS: 0.2, F: null, share: 0.75 }] },
  }
  f[`/results/${MINI}/comparisons?baseline=baseline`] = { baseline: 'baseline', comparisons: {
    [M1]: { terse: { n_tasks: 2, mean_diff: 0.25, ci95: [-0.1, 0.5], per_task: { t1: 0, t2: 0.5 } } },
    [M2]: { terse: { n_tasks: 2, mean_diff: 0.5, ci95: [0.25, 0.75], per_task: { t1: 0, t2: 1 } } } } }
  const integ = f[`/results/${MINI}/integrity?harness=baseline`]
  integ.leakage = integ.leakage.map((x) => ({ ...x, pass1_strong: x.task === 't1' ? 0.5 : x.pass1, steps: 5, tokens: 1200 }))
  integ.weak_tests = { per_task: [{ task: 't1', lost: 0.4 }, { task: 't2', lost: 0 }] }
  integ.self_report = [{ harness: 'baseline', overclaim: 0.1 }, { harness: 'terse', overclaim: 0 }]
  f['/judge'] = { status: 'idle', stage: null, error: null, report: null, history: [] }
  f[`/results/${MINI}/report?harness=baseline`] = { ...f[`/results/${MINI}/report?harness=baseline`], markdown: '# Evaluation report card\n' }
  f[`/results/${MINI}/report?harness=baseline&model=${encodeURIComponent(M1)}`] = { markdown: '# Selected model report\n', card: {
    cell: { model: M1, models: [M1], pooled_models: false, harness: { id: 'baseline' }, runs: 4, tasks: ['t1', 't2'] },
    outcome: { pass1: 0.75, ci95: [0.25, 1], pass_at_k: {}, pass_pow_k: {}, pass1_strong: 0.5 },
    integrity: { oracle: { n_eligible: 4, cells: { both_true: 2, both_false: 1, only_a_true: 1, only_b_true: 0 }, rate_a: { rate: 0.75 }, rate_b: { rate: 0.5 }, kappa: 0.5 } }, missing: [],
  } }
  f['/models'] = { models: [{ id: M1, price_in: 0.1, price_out: 0.4 }, { id: 'mock', price_in: null, price_out: null }], observed: { [M1]: { cost_per_run: 0.01, runs: 8 } } }
  return f
}
const el = (c, id) => c.querySelector(`[data-el~="${id}"]`)
const mine = (requests) => requests.filter((r) => /\/(results|outcomes|jobs|judge)/.test(r.url))

describe('an: shell', () => {
  it('every analysis tab shows the Asking line and its question; the page list moves between them', async () => {
    const srv = workspaceServer({ mini: { runs: 16 } })
    const w = srv.add('mini', 'Study')
    const { container } = renderRig(`#/rig/an:mini:fit?w=${w.id}`, { data: data(), fetchImpl: workspaceFetch(srv) })
    await screen.findByRole('navigation', { name: 'Workspace sections' })
    expect(el(container, 'asking-sentence').textContent).toContain('Asking')
    expect(container.querySelector('.rg-ph-sub').textContent).toBe('Which setup passes most, and what does the harness change?')
    expect(container.querySelector('#rig-doc-main [data-el~="analysis-nav"]')).toBeNull()      // no step strip in the page
    // the fit is a tab of the one Model × harness page
    expect(within(el(container, 'grid-tabs')).getByRole('tab', { name: 'Variance and holds' }).getAttribute('aria-selected')).toBe('true')
    const nav = container.querySelector('[data-el="workspace-sections"]')
    expect(within(nav).getByRole('button', { name: 'Model × harness' }).getAttribute('aria-current')).toBe('location')
    act(() => { fireEvent.click(within(nav).getByRole('button', { name: 'Judge & integrity' })) })
    expect(location.hash).toBe(`#/rig/an:mini:judge:alpha-1:baseline?w=${w.id}`)     // replaces the tab in place
  })
  it('an unknown view or dataset is a not-found document, not a crash', () => {
    const a = renderRig('#/rig/an:mini:nope', { data: data() })
    expect(el(a.container, 'not-found').textContent).toContain('not an analysis view')
    resetRig()
    const b = renderRig('#/rig/an:nowhere:family', { data: data() })
    expect(el(b.container, 'not-found')).toBeTruthy()
  })
  it('a condition change in the Asking sentence retargets the analysis tab', () => {
    renderRig('#/rig/an:mini:outcomes', { data: data() })
    fireEvent.click(screen.getByRole('button', { name: 'Change model, harness or oracle' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Change model, harness or oracle' })).getByRole('button', { name: M2 }))
    expect(location.hash).toBe('#/rig/an:mini:outcomes:beta-2:baseline?c=mini:acme/beta-2:baseline')
  })
})

describe('an: family matrix', () => {
  it('counts every family from the runs, keeps unknowns apart, and a cell opens its trajectories', () => {
    const { container, requests } = renderRig('#/rig/an:mini:family', { data: data() })
    const mx = el(container, 'family-matrix')
    const rows = mx.querySelectorAll('tbody tr')
    expect(rows).toHaveLength(2)
    // the shared denominator is said once above the matrix; a cell says "known" only when it has ungraded runs
    expect(el(container, 'family-constants').textContent).toBe('Each cell: 4 runs = 2 tasks × 2 runs')
    expect(rows[0].textContent).not.toContain('known')                   // alpha-1 · baseline: ✓✓ ✓×
    expect(within(rows[0]).getByRole('button', { name: /^alpha-1 under baseline: 75.0%, 3 of 4 known$/ }).dataset.n).toBe('4')
    expect(rows[1].textContent).toContain('1 / 3 known · 1 unknown')     // beta-2 · baseline: ✓? ××
    expect(rows[1].textContent).toContain('33.3%')
    expect(el(container, 'grade-basis').textContent).toContain('hidden oracle')
    expect(el(container, 'repeat-counts-differ')).toBeNull()            // every family has 4 runs
    expect(mx.querySelector('[data-el="shift-chips"]')).toBeNull()      // better / worse live on Comparison and in the inspector
    // a cell selects; the inspector shows its evidence and opens its runs and tasks; the selection is in the link
    act(() => { fireEvent.click(within(rows[1]).getByRole('button', { name: /^beta-2 under terse/ })) })
    expect(location.hash).toBe('#/rig/an:mini:family?sel=cell:acme/beta-2:terse')
    const insp = el(container.ownerDocument, 'inspector')
    expect(insp.textContent).toContain('beta-2 × terse')
    expect(insp.textContent).toContain('3 of 4 pass')
    expect(insp.textContent).toContain('2 tasks × 2 runs')
    expect(el(insp, 'inspector-open-runs').getAttribute('data-spec')).toBe('field:mini:acme/beta-2:terse')
    act(() => { fireEvent.keyDown(window, { key: 'Escape' }) })
    expect(el(container.ownerDocument, 'inspector')).toBeNull()
    expect(location.hash).toBe('#/rig/an:mini:family')
    act(() => { fireEvent.click(within(rows[1]).getByRole('button', { name: /^beta-2 under terse/ })) })
    act(() => { fireEvent.click([...el(container.ownerDocument, 'inspector').querySelectorAll('[data-hint]')].find((x) => /Open the tasks of beta-2 under terse/.test(x.getAttribute('data-hint')))) })
    expect(location.hash).toBe('#/rig/an:mini:family+!tasks:mini:beta-2:terse')
    expect(mine(requests)).toEqual([])
  })
  it('a link with a selection reopens the inspector on it', () => {
    const { container } = renderRig('#/rig/an:mini:family?sel=cell:acme/alpha-1:terse', { data: data() })
    const insp = el(container.ownerDocument, 'inspector')
    expect(insp.getAttribute('data-mode')).toBe('slide-over')
    expect(insp.textContent).toContain('alpha-1 × terse')
    expect(el(container, 'family-matrix').querySelector('[aria-pressed="true"]').dataset.harness).toBe('terse')
  })
  it('the model filter narrows the rows; a cell pin goes to the case file', () => {
    const { container } = renderRig('#/rig/an:mini:family', { data: data() })
    fireEvent.change(screen.getByLabelText('Model filter'), { target: { value: M2 } })
    expect(el(container, 'family-matrix').querySelectorAll('tbody tr')).toHaveLength(1)
    fireEvent.click(within(el(container, 'family-matrix')).getByRole('button', { name: /^beta-2 under baseline/ }))   // the pin is in the inspector
    fireEvent.click(screen.getByRole('button', { name: 'Pin beta-2 · baseline · mini' }))
    expect(JSON.parse(localStorage.getItem('rig.case')).map((x) => x.id)).toContain(`cell:mini:${M2}:baseline`)
    // the pin opens the cell on this page, not the Overview
    expect(JSON.parse(localStorage.getItem('rig.case')).find((x) => x.id === `cell:mini:${M2}:baseline`).spec).toBe('an:mini:family:beta-2:baseline')
  })
})

describe('an: outcomes', () => {
  it('headline, pass^k, flip rate and strengthened delta come from the metrics cell', () => {
    const { container } = renderRig('#/rig/an:mini:outcomes:alpha-1:baseline', { data: data() })
    expect(el(container, 'outcomes-headline').textContent).toContain('75.0')
    expect(el(container, 'outcomes-headline').textContent).toContain('95% CI [50.0%, 100.0%]')
    expect(el(container, 'pass-k').textContent).toContain('50.0%')
    expect(el(container, 'flip-rate').textContent).toContain('1 of 2')
    expect(el(container, 'strengthened-delta').textContent).toContain('−25.0pp')
  })
  it('per-task strips mark failures with their mode and never count an unknown as a failure', () => {
    const a = renderRig('#/rig/an:mini:outcomes:alpha-1:baseline', { data: data() })
    const p = el(a.container, 'per-task-repeats')
    expect(p.textContent).toContain('cut off · no patch')
    expect(p.textContent).toContain('×1')
    expect(p.querySelector('.rg-amb').textContent).toContain('◆')                // t2 carries a probe
    resetRig()
    const b = renderRig('#/rig/an:mini:outcomes:beta-2:baseline', { data: data() })
    const q = el(b.container, 'per-task-repeats')
    expect(q.querySelectorAll('.rg-an-c.u')).toHaveLength(1)
    expect(q.textContent).toContain('1 / 1 · 1?')
    expect(q.textContent).toContain('wrong patch')
    act(() => { fireEvent.click(q.querySelector('.rg-an-c.u')) })
    expect(location.hash).toContain('task:mini:beta-2:baseline:t1:1')
  })
})

describe('an: comparison', () => {
  it('Δ-matrix counts separating contrasts; clicking a cell shows per-task Δ and opens its runs in the split', () => {
    const { container } = renderRig('#/rig/an:mini:delta', { data: data() })
    const d = el(container, 'delta-matrix')
    expect(d.textContent).toContain('1 of 2')
    expect(d.textContent).toContain('◆ separates')
    expect(d.textContent).toContain('○ covers 0')
    act(() => { fireEvent.click(screen.getByRole('button', { name: /beta-2 terse: delta \+50.0pp, separates/ })) })
    // the selected cell is in the address too (one URL state per page)
    expect(location.hash).toBe('#/rig/an:mini:delta:::ch.terse,cm.beta-2|tasks:mini:beta-2:terse?f=1')
    expect(el(container, 'delta-detail').textContent).toContain('+100pp')
    // the variance split is drawn once, on the fit's tab: this tab points there
    expect(el(container, 'variance-decomposition')).toBeNull()
    expect(within(el(container, 'variance-elsewhere')).getByRole('button', { name: 'Variance and holds' })).toBeTruthy()
    resetRig()
    const fit = renderRig('#/rig/an:mini:fit', { data: data() })
    expect(el(fit.container, 'variance-decomposition').textContent).toContain('residual (runs)')
  })
})

describe('better / worse than baseline', () => {
  it('taskShift compares each task with the same model under the base, known grades only', () => {
    const runs = normRuns([
      { run_id: 'a', model: 'm', harness_id: 'base', task_id: 'x', repeat_index: 0, hidden_pass: true },
      { run_id: 'b', model: 'm', harness_id: 'h', task_id: 'x', repeat_index: 0, hidden_pass: false },
      { run_id: 'c', model: 'm', harness_id: 'base', task_id: 'y', repeat_index: 0, hidden_pass: false },
      { run_id: 'd', model: 'm', harness_id: 'h', task_id: 'y', repeat_index: 0, hidden_pass: true },
      { run_id: 'e', model: 'm', harness_id: 'base', task_id: 'z', repeat_index: 0, hidden_pass: true },
      { run_id: 'f', model: 'm', harness_id: 'h', task_id: 'z', repeat_index: 0, hidden_pass: null },
      { run_id: 'g', model: 'other', harness_id: 'base', task_id: 'y', repeat_index: 0, hidden_pass: true },
    ], 'd')
    expect(taskShift(runs, 'm', 'h', 'base', 'hidden')).toEqual({ better: ['y'], worse: ['x'], compared: 2 })
    expect(taskShift(runs, 'm', 'base', 'base', 'hidden')).toEqual({ better: [], worse: [], compared: 0 })
  })
  it('a matrix cell’s inspector counts the tasks that moved against baseline; only a count above zero opens them', () => {
    const { container } = renderRig('#/rig/an:mini:family', { data: data() })
    const mx = el(container, 'family-matrix')
    const insp = () => el(container.ownerDocument, 'inspector')
    act(() => { fireEvent.click(within(mx).getByRole('button', { name: /^alpha-1 under baseline/ })) })
    expect(insp().querySelector('[data-el="shift-chips"]')).toBeNull()               // no chips on the baseline itself
    act(() => { fireEvent.click(within(mx).getByRole('button', { name: /^alpha-1 under terse/ })) })
    const better = within(insp()).getByRole('button', { name: '1 task better' })
    expect(better.getAttribute('data-spec')).toBe('tasks:mini:alpha-1:terse:better:baseline')
    expect(within(insp()).queryByRole('button', { name: /worse/ })).toBeNull()      // a zero is not drawn
    act(() => { fireEvent.click(better) })
    const list = () => [...el(container, 'task-outcome-table').querySelectorAll('.rg-an-trow:not(.th) b')].map((b) => b.textContent)
    expect(list()).toEqual(['t2'])
    expect(el(container, 'shift-filter').textContent).toContain('1 task better than baseline')
    act(() => { fireEvent.click(el(container, 'shift-clear')) })
    expect(container.querySelector('.rg-doc').dataset.spec).toBe('tasks:mini:alpha-1:terse')
    expect(list()).toEqual(['t1', 't2'])
  })
  it('the chips follow the oracle', () => {
    const { container } = renderRig('#/rig/an:mini:family?o=strengthened&sel=cell:acme/alpha-1:terse', { data: data() })
    expect(within(el(container.ownerDocument, 'inspector')).getByRole('button', { name: '2 tasks better' })).toBeTruthy()
  })
  it('the comparison matrix carries the same chips under each paired cell', () => {
    const { container } = renderRig('#/rig/an:mini:delta', { data: data() })
    const d = el(container, 'delta-matrix')
    const chip = within(d).getByRole('button', { name: /1 task better than baseline for beta-2 under terse/ })
    expect(chip.getAttribute('data-spec')).toBe('tasks:mini:beta-2:terse:better:baseline')
    expect(el(container, 'shift-key').textContent).toContain('hidden oracle')
    act(() => { fireEvent.click(chip) })
    expect([...el(container, 'task-outcome-table').querySelectorAll('.rg-an-trow:not(.th) b')].map((b) => b.textContent)).toEqual(['t2'])
  })
})

describe('an: judge & integrity', () => {
  it('oracle 2×2, κ, flags, and the LLM judge waits for a key', () => {
    const { container, requests } = renderRig('#/rig/an:mini:judge', { data: data() })
    const o = el(container, 'oracle-comparison')
    expect(o.textContent).toContain('0.87')
    expect(o.textContent).toContain('−6.7pp')
    expect(within(o).getAllByRole('row')[1].textContent).toContain('101')          // hidden ✓: 10 both, 1 only-hidden
    const flags = el(container, 'integrity-flags').textContent
    expect(flags).toContain('contamination probe')
    expect(flags).toContain('weak hidden tests')
    expect(flags).toContain('over-claiming harness')
    expect(el(container, 'leakage-evidence').textContent).toContain('solution leak')
    const j = el(container, 'llm-judge')
    expect(j.textContent).toContain('not set')
    expect(within(j).queryByRole('button', { name: 'Run the judge' })).toBeNull()        // no dead button without a key
    expect(within(j).getByRole('button', { name: "Set the lab's server key in Settings" })).toBeTruthy()
    expect(requests.filter((r) => r.method !== 'GET')).toEqual([])
  })
})

describe('an: experiment', () => {
  it('ANOVA table, cell grid and contrast filter', () => {
    const { container } = renderRig('#/rig/an:mini:fit', { data: data() })
    expect(el(container, 'two-factor-fit').textContent).toContain('model (A)')
    expect(el(container, 'two-factor-fit').textContent).toContain('30.0pp')
    // every condition with its interval printed, with no hold and no hover
    const g = el(container, 'cell-grid-ci')
    expect(g.textContent).toContain('n=3')
    expect(g.textContent).toContain('75.0%[50, 100] · n=4')
    expect(g.textContent).toContain('33.3%[0, 50] · n=3')
    expect(g.querySelectorAll('tbody td .rg-an-mc')).toHaveLength(4)
    const pc = el(container, 'pairwise-contrasts')
    expect(pc.querySelectorAll('tbody tr')).toHaveLength(2)
    fireEvent.click(within(pc).getByRole('button', { name: 'separating 1' }))
    expect(pc.querySelectorAll('tbody tr')).toHaveLength(1)
  })
})

describe('an: variance and holds · pins', () => {
  it('pins the variance decomposition and the two-factor fit, each on its own button', () => {
    const { container } = renderRig('#/rig/an:mini:fit', { data: data() })
    const v = el(container, 'variance-decomposition')
    const pin = within(v).getByRole('button', { name: 'Pin Variance decomposition · mini' })
    expect(within(v).getByRole('button', { name: 'Pin Two-factor fit · mini' })).toBeTruthy()
    act(() => { fireEvent.click(pin) })
    const kept = JSON.parse(localStorage.getItem('rig.case') || '[]')
    const item = kept.find((x) => x.id === 'figure:mini:variance')
    expect(item, 'the variance pin in the case file').toBeTruthy()
    expect(item.value).toBe('model (A) 20% · harness (B) 5% · residual (runs) 75%')
    expect(item.spec).toBe('an:mini:fit')
    expect(within(v).getByRole('button', { name: 'Unpin Variance decomposition · mini' }).getAttribute('aria-pressed')).toBe('true')
  })
})

describe('an: experiment holds', () => {
  it('a hold draws the condition grid of the runs it keeps, and says what is held', async () => {
    const f = data()
    const X = { ...f[`/results/${MINI}/experiment`], columns: [{ key: 'task_id', levels: [{ value: 't1' }, { value: 't2' }] }] }
    f[`/results/${MINI}/experiment`] = X
    f[`/results/${MINI}/experiment?hold=task_id%3Dt1`] = { ...X, held: [{ key: 'task_id', value: 't1' }], n_before: 15, n_after: 8,
      cells: [{ a: M1, b: 'baseline', n: 2, pass1: 1, ci95: [1, 1] }] }
    const { container } = renderRig('#/rig/an:mini:fit', { data: f })
    expect(el(container, 'cell-grid-ci').textContent).not.toContain('held:')
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Hold task' }), { target: { value: 't1' } }) })
    const g = el(container, 'cell-grid-ci')
    expect(g.textContent).toContain('held: task t1')
    expect(g.textContent).toContain('n=2')
  })
})

describe('an: report card', () => {
  it('requests the selected model and states its exact cohort and paired oracle loss', () => {
    const { container } = renderRig('#/rig/an:mini:report', { data: data() })
    expect(el(container, 'report-cell-label').textContent).toBe('alpha-1 · baseline · 4 runs')
    expect(el(container, 'report-pooled-note')).toBeNull()
    expect(el(container, 'report-claims').textContent).toContain('1 hidden passes are lost (25.0 percentage points)')
    expect(el(container, 'report-claims').textContent).toContain('4 paired runs')
    expect(el(container, 'report-card').textContent).toContain('75.0%')
    expect(screen.getByRole('button', { name: 'Export .md' })).toBeTruthy()
  })
  it('draws the numbers it reports, each with a link to the Results page that draws it in full', () => {
    const { container } = renderRig('#/rig/an:mini:report', { data: data() })
    expect(el(container, 'report-answer').textContent).toBe('Across 2 models and 2 harnesses, the model is what moves this dataset: model levels span 30.0 points against the harness\'s 10.0.')
    // the dataset around the card: one figure per tile, and the page it comes from
    const ctx = container.querySelector('[data-tour="report-context"]')
    const tile = (label) => [...ctx.querySelectorAll('.rg-kpi')].find((k) => k.querySelector('.rg-lbl').textContent === label)
    expect(tile('dataset runs').querySelector('.rg-kpi-v').textContent).toBe('16')
    expect(tile('dataset best condition').querySelector('.rg-kpi-v').textContent).toBe('100.0%')
    expect(tile('dataset model spread').querySelector('.rg-kpi-v').textContent).toBe('30.0pp')
    expect(tile('dataset oracle net Δ').querySelector('.rg-kpi-v').textContent).toBe('−6.7pp')
    expect(tile('dataset boundary events').querySelector('.rg-kpi-v').textContent).toBe('0')
    expect([...ctx.querySelectorAll('[data-spec]')].map((a) => a.getAttribute('data-spec'))).toEqual(
      ['field:mini', 'an:mini:family:alpha-1:baseline', 'an:mini:fit:alpha-1:baseline', 'an:mini:judge:alpha-1:baseline', 'an:mini:judge:alpha-1:baseline'])
    // the claims carry their shares and spreads, and still link the split
    const claims = el(container, 'report-claims')
    expect(claims.textContent).toContain('the model carries 20% of the variance against the harness\'s 5%, and its levels span 30.0pp against 10.0pp')
    expect(claims.textContent).toContain('Claim · II')
    expect(claims.textContent).toContain('interaction term carries 1% of the variance')
    expect(claims.textContent).toContain('t2 is the contamination probe and scores 50.0%')
    expect([...claims.querySelectorAll('[data-spec]')].map((a) => a.getAttribute('data-spec'))).toContain('an:mini:fit:alpha-1:baseline')
    // one model under one harness still draws its ladder, and links Outcomes for the rest
    const lad = el(container, 'report-ladder')
    expect(lad.querySelector('.rg-an-lad').textContent).toContain('pass@1')
    expect(lad.querySelector('.rg-an-lad').textContent).toContain('75.0%')
    expect(lad.textContent).toContain('95% CI [25.0%, 100.0%]')
    expect(lad.querySelector('[data-spec]').getAttribute('data-spec')).toBe('an:mini:outcomes:alpha-1:baseline')
  })
})

describe('an: run setup', () => {
  it('estimates the cell and launches only after an explicit confirm, on POST /jobs', async () => {
    const { container, requests } = renderRig('#/rig/an:mini:setup', { data: data() })
    const s = el(container, 'run-setup')
    expect(el(container, 'run-estimate').textContent).toContain('6 = 1×1×2×3')
    expect(el(container, 'run-estimate').textContent).toContain('≈ $0.06')
    fireEvent.click(within(s).getByRole('button', { name: 'Launch 6 runs' }))
    expect(requests.filter((r) => r.method === 'POST')).toEqual([])              // armed, nothing sent
    await act(async () => { fireEvent.click(within(s).getByRole('button', { name: 'Start 6 runs' })) })
    expect(requests.filter((r) => r.method === 'POST')).toEqual([{ url: '/api/jobs', method: 'POST' }])
    expect(el(container, 'error-state').textContent).toContain('not primed')     // the stub 404 is shown, not swallowed
  })
})

describe('tasks: trajectory explorer', () => {
  it('one row per task with ✓/×/? ribbons, counts and failure modes', () => {
    const { container, requests } = renderRig('#/rig/tasks:mini:beta-2:baseline', { data: data() })
    const t = el(container, 'task-outcome-table')
    const rows = t.querySelectorAll('.rg-an-trow:not(.th)')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('t2')                              // most failures first
    expect(rows[0].textContent).toContain('wrong patch')
    expect(rows[0].textContent).toContain('no patch')
    expect(rows[1].querySelectorAll('.rg-an-c.u')).toHaveLength(1)
    expect(el(container, 'asking-sentence')).toBeTruthy()
    expect(mine(requests)).toEqual([])
  })
  it('quick filters, failure-mode filter, search and sort', () => {
    const { container } = renderRig('#/rig/tasks:mini:alpha-1:baseline', { data: data() })
    const rows = () => [...el(container, 'task-outcome-table').querySelectorAll('.rg-an-trow:not(.th) b')].map((b) => b.textContent)
    expect(rows()).toEqual(['t2', 't1'])
    fireEvent.click(screen.getByRole('button', { name: 'Mixed outcomes 1' }))
    expect(rows()).toEqual(['t2'])
    fireEvent.click(screen.getByRole('button', { name: 'All 2' }))
    fireEvent.change(screen.getByLabelText('Sort tasks'), { target: { value: 'name' } })
    expect(rows()).toEqual(['t1', 't2'])
    fireEvent.change(screen.getByLabelText('Failure mode filter'), { target: { value: 'cutoff_no_patch' } })
    expect(rows()).toEqual(['t2'])
    fireEvent.change(screen.getByLabelText('Failure mode filter'), { target: { value: 'all' } })
    fireEvent.change(screen.getByPlaceholderText('Search tasks'), { target: { value: 'zzz' } })
    expect(screen.getByText('No task matches these filters.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(rows()).toEqual(['t1', 't2'])
  })
  it('ribbons, legend and counts use the run pages\' outcome words: Pass, Fail, Cut off, Ungraded', () => {
    const { container } = renderRig('#/rig/tasks:mini:alpha-1:baseline', { data: data() })
    const t2 = [...el(container, 'task-outcome-table').querySelectorAll('.rg-an-trow:not(.th)')].find((r) => r.querySelector('b').textContent === 't2')
    const cells = [...t2.querySelectorAll('.rg-an-c .sr-only')].map((s) => s.textContent)
    expect(cells).toContain('Run 2 Cut off')
    expect(cells).not.toContain('Run 2 Fail')
    expect(t2.querySelector('.rg-an-c[data-hint^="Run 2 · Cut off ·"]')).toBeTruthy()
    expect(t2.querySelector('.t-cnt').getAttribute('data-hint')).toMatch(/^✓ \d+ Pass · × \d+ Fail · × 1 Cut off · \? \d+ Ungraded$/)
    expect(el(container, 'task-legend').textContent).toMatch(/Pass.*Fail.*Cut off.*Ungraded/)
  })
  it('a task opens its runs in place: one line per run with its outcome, steps and a link to the run; again closes it', () => {
    const { container } = renderRig('#/rig/tasks:mini:alpha-1:baseline', { data: data() })
    const table = el(container, 'task-outcome-table')
    const t2 = [...table.querySelectorAll('.rg-an-trow:not(.th)')].find((r) => r.querySelector('b').textContent === 't2')
    const marks = t2.querySelectorAll('.rg-an-c').length
    const toggle = within(t2).getByRole('button', { name: 'Show the runs of t2' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    act(() => { fireEvent.click(toggle) })
    const runs = el(container, 'task-runs')
    const lines = runs.querySelectorAll('[data-el="task-run"]')
    expect(lines).toHaveLength(marks)
    expect(lines[1].textContent).toContain('Cut off')
    expect([...runs.querySelectorAll('[data-spec^="run:"]')]).toHaveLength(marks)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    // the task names the other tests read stay the rows' own
    expect([...table.querySelectorAll('.rg-an-trow:not(.th) b')].map((b) => b.textContent)).toEqual(['t2', 't1'])
    act(() => { fireEvent.click(within(t2).getByRole('button', { name: 'Hide the runs of t2' })) })
    expect(container.querySelector('[data-el="task-runs"]')).toBeNull()
  })
  it('a ribbon cell opens that attempt in the task investigator', () => {
    const { container } = renderRig('#/rig/tasks:mini:alpha-1:baseline', { data: data() })
    act(() => { fireEvent.click(el(container, 'task-outcome-table').querySelector('.rg-an-c.f')) })
    expect(location.hash).toContain('task:mini:alpha-1:baseline:t2:1')
  })
})

/* ------------------------------------------------------------------ round 3: dead ends by dataset shape
   solo  2 models × ONE harness (swe), no strengthened grades anywhere (like real_swe_agent_500)
   duo   ONE model × 2 harnesses, no `baseline` harness (like demo_mock)
   wide  2 models × 7 harnesses (paged family matrix); mock-x only ran under h1
   many  1 model × 45 tasks (paged explorer) */
const BIG = 'acme/big', SMALL = 'acme/small'
let seq = 0
function raw(model, harness, task, rep, hid, str = null) {
  return { run_id: `20260102-000000-${(0xb00000 + seq++).toString(16)}`, task_id: task, harness_id: harness, model, repeat_index: rep, started_at: '2026-01-02T00:00:00Z',
    exit_reason: hid === false ? 'no_action' : 'submitted', steps: 3, tool_calls: 3, edits: 1, boundary_events: 0, boundary_kinds: [], tests_run_by_agent: 0,
    input_tokens: 100, output_tokens: 10, cost_usd: 0, wall_ms: 1000, visible_pass: hid, hidden_pass: hid, strong_pass: str, error: '' }
}
const noModes = () => ({ runs: {}, counts: {}, modes: [] })   // one object per dataset: data.js memoises the join on it
function shapes({ key = false, judge = { status: 'idle', stage: null, error: null, report: null, history: [] } } = {}) {
  const f = data()
  const ov = f['/overview']
  const solo = [raw(BIG, 'swe', 's1', 0, true), raw(BIG, 'swe', 's1', 1, false), raw(BIG, 'swe', 's2', 0, false), raw(BIG, 'swe', 's2', 1, false), raw(SMALL, 'swe', 's1', 0, true), raw(SMALL, 'swe', 's2', 0, false)]
  const H7 = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7']
  const wide = [...H7.map((h) => raw('mock-w', h, 'w1', 0, true)), raw('mock-x', 'h1', 'w1', 0, false)]
  const many = Array.from({ length: 45 }, (_, i) => raw('mock-m', 'baseline', `task${String(i).padStart(2, '0')}`, 0, i % 3 !== 0))
  f['/overview'] = { ...ov, key_present: key, results: [...ov.results,
    { name: 'solo', runs: 6, harnesses: ['swe'], models: [BIG, SMALL], tasks: ['s1', 's2'], pass_rate: 1 / 3, updated: '' },
    { name: 'duo', runs: 2, harnesses: ['permissive', 'permissive+sentinel'], models: ['mock'], tasks: ['d1'], pass_rate: 0.5, updated: '' },
    { name: 'wide', runs: 8, harnesses: H7, models: ['mock-w', 'mock-x'], tasks: ['w1'], pass_rate: 7 / 8, updated: '' },
    { name: 'many', runs: 45, harnesses: ['baseline'], models: ['mock-m'], tasks: many.map((r) => r.task_id), pass_rate: 0.67, updated: '' }] }
  Object.assign(f, {
    '/judge': judge,
    '/results/solo/runs': solo, '/outcomes/solo': noModes(),
    '/results/solo/metrics': { cells: [
      { model: BIG, harness: 'swe', runs: 4, repeats: 2, 'pass@1': 0.25, ci95: [0, 0.5], flip_rate: 0.5, pass1_strong: 0, tasks: { s1: { n: 2, c: 1 }, s2: { n: 2, c: 0 } } },
      { model: SMALL, harness: 'swe', runs: 2, repeats: 1, 'pass@1': 0.5, ci95: [0, 1], flip_rate: 0, pass1_strong: 0, tasks: { s1: { n: 1, c: 1 }, s2: { n: 1, c: 0 } } }], comparison: {} },
    '/results/solo/comparisons?baseline=baseline': { baseline: 'swe', comparisons: { [BIG]: {}, [SMALL]: {} } },
    '/results/solo/experiment': { outcome: 'hidden_pass', a_levels: [BIG, SMALL], b_levels: ['swe'], anova: null, contrasts: [], multiplicity: { n: 0, expected_false: 0 },
      cells: [{ a: BIG, b: 'swe', n: 4, pass1: 0.25, ci95: [0, 0.5] }, { a: SMALL, b: 'swe', n: 2, pass1: 0.5, ci95: [0, 1] }],
      fit: { status: 'insufficient_data', reason: 'fewer_than_2_balanced_levels_b' } },
    '/results/solo/oracle': { n_eligible: 0, n_excluded: 6, cells: { both_true: 0, both_false: 0, only_a_true: 0, only_b_true: 0 }, rate_a: { rate: null, n: 0 }, rate_b: { rate: null, n: 0 }, kappa: null, kappa_undefined_reason: 'no_eligible_pairs' },
    '/results/solo/integrity?harness=swe': { harness: 'swe', leakage: [{ task: 's1', probe: null, pass1: 2 / 3, pass1_strong: 0, patch_issue_similarity: null }, { task: 's2', probe: null, pass1: 0, pass1_strong: 0, patch_issue_similarity: null }],
      weak_tests: { per_task: [{ task: 's1', n_passed: 2, lost: 1 }] }, self_report: [{ harness: 'swe', overclaim: 0 }] },
    [`/results/solo/report?harness=swe&model=${encodeURIComponent(BIG)}`]: { card: { cell: { model: BIG, pooled_models: false, harness: { id: 'swe' }, runs: 4, tasks: ['s1', 's2'], oracle: 'hidden unittest suite' },
      outcome: { pass1: 0.25, ci95: [0, 0.67], pass_at_k: {}, pass_pow_k: {}, pass1_strong: 0, flip_rate: 0.5 }, missing: ['Two toy tasks.'] } },
    '/results/duo/comparisons?baseline=baseline': { baseline: 'permissive', comparisons: { mock: { 'permissive+sentinel': { n_tasks: 1, mean_diff: 1, ci95: [0, 1], per_task: { d1: 1 } } } } },
    '/results/duo/experiment': { outcome: 'hidden_pass', a_levels: ['mock'], b_levels: ['permissive', 'permissive+sentinel'], anova: null, multiplicity: { n: 1, expected_false: 0.05 },
      cells: [{ a: 'mock', b: 'permissive', n: 1, pass1: 0, ci95: [0, 0] }, { a: 'mock', b: 'permissive+sentinel', n: 1, pass1: 1, ci95: [1, 1] }],
      contrasts: [{ a: 'mock', from: 'permissive', to: 'permissive+sentinel', delta: 1, ci95: [0, 1], tasks: 1, covers_zero: true }],
      fit: { status: 'insufficient_data', reason: 'fewer_than_2_balanced_levels_a' } },
    '/results/wide/runs': wide, '/outcomes/wide': noModes(),
    '/results/many/runs': many, '/outcomes/many': noModes(),
  })
  return f
}
/** DEAD-END RULE 1: every disabled button names its reason in visible text beside it. */
function everyDisabledSaysWhy(container) {
  for (const b of container.querySelectorAll('.rig button:disabled')) {
    const d = (b.getAttribute('aria-describedby') || '').split(/\s+/).map((id) => document.getElementById(id)).find(Boolean)
    expect(d && d.textContent.trim().length > 3, `disabled “${b.textContent}” says why`).toBe(true)
  }
}
/** DEAD-END RULE 2: every empty state offers at least one way forward. */
function everyEmptyHasAWay(container) {
  const empties = container.querySelectorAll('[data-el~="empty-state"]')
  for (const e of empties) expect(e.querySelectorAll('button:not(:disabled)').length, `“${e.textContent.slice(0, 60)}” offers a way forward`).toBeGreaterThan(0)
  return empties.length
}

describe('round 3 · dead ends: one harness, no strengthened grades (solo)', () => {
  it('comparison says what the dataset has and offers the views that DO answer', () => {
    const { container } = renderRig('#/rig/an:solo:delta', { data: shapes() })
    const e = el(el(container, 'delta-matrix'), 'empty-state')
    expect(e.textContent).toContain('One harness, so nothing to compare against.')
    expect(e.textContent).toContain('solo has 2 models under a single harness (swe)')
    expect(el(container, 'variance-decomposition')).toBeNull()                   // one message, not two
    expect(everyEmptyHasAWay(container)).toBe(1)
    act(() => { fireEvent.click(within(e).getByRole('button', { name: 'See its 2 models side by side on the pass@1 grid' })) })
    expect(location.hash).toBe('#/rig/an:solo:family:big:swe')                  // another tab of the same page, in place
  })
  it('the other dataset offered is one that can answer (several harnesses, recorded first)', () => {
    const { container } = renderRig('#/rig/an:solo:delta', { data: shapes() })
    act(() => { fireEvent.click(within(el(container, 'delta-matrix')).getByRole('button', { name: /Open the comparison in mini \(2 models × 2 harnesses\)/ })) })
    expect(location.hash).toBe('#/rig/an:solo:delta+!an:mini:delta')
  })
  it('experiment: no fit is explained by shape, the cell grid still answers, no empty contrasts panel', () => {
    const { container } = renderRig('#/rig/an:solo:fit', { data: shapes() })
    const e = el(el(container, 'two-factor-fit'), 'empty-state')
    expect(e.textContent).toContain('fewer than two balanced harnesses')
    expect(within(e).getByRole('button', { name: 'See its 2 models side by side on the pass@1 grid' })).toBeTruthy()
    expect(within(e).getByRole('button', { name: /Open the fit for mini/ })).toBeTruthy()
    // the grid of every observed condition still answers, intervals printed
    expect(el(container, 'cell-grid-ci').textContent).toContain('n=4')
    expect(el(container, 'pairwise-contrasts')).toBeNull()
    everyEmptyHasAWay(container)
  })
  it('report: no two-factor claims offers ways forward; Export .md says why it is disabled; selected model scope kept', () => {
    const { container } = renderRig('#/rig/an:solo:report', { data: shapes() })
    const claims = el(container, 'report-claims')
    expect(claims.textContent).toContain('No two-factor claims.')
    everyEmptyHasAWay(container)
    const md = screen.getByRole('button', { name: 'Export .md' })
    expect(md.disabled).toBe(true)
    everyDisabledSaysWhy(container)
    expect(el(container, 'report-cell-label').textContent).toBe('big · swe · 4 runs')
    expect(el(container, 'report-card').textContent).toContain('not graded')         // strengthened 0.0 from the backend is not a grade
    expect(el(container, 'report-card').textContent).toContain('no strengthened grades')
    // one harness: the card's one estimate is on the card, with its interval and scope
    expect(el(container, 'report-answer').textContent).toBe('pass@1 25.0% [0.0%, 67.0%] over 4 swe runs — big · swe.')
  })
  it('judge: no oracle pair → names the shape, links a dataset that has one, and drops the invented weak-test flag', () => {
    const { container, requests } = renderRig('#/rig/an:solo:judge', { data: shapes() })
    const o = el(container, 'oracle-comparison')
    expect(o.textContent).toContain('Only one oracle graded these runs.')
    expect(o.textContent).toContain('mini has 15 runs graded by both')
    act(() => { fireEvent.click(within(o).getByRole('button', { name: 'Open the oracle comparison in mini' })) })
    expect(location.hash).toBe('#/rig/an:solo:judge+!an:mini:judge')
    resetRig()
    const b = renderRig('#/rig/an:solo:judge', { data: shapes() })
    expect(el(b.container, 'integrity-flags').textContent).toContain('0 open')
    expect(el(b.container, 'integrity-flags').textContent).toContain('weak-test check is skipped')
    expect(el(b.container, 'per-task-oracle').textContent).toContain('not graded')
    expect(el(b.container, 'per-task-oracle').textContent).not.toContain('−67pp')
    everyEmptyHasAWay(b.container)
    everyDisabledSaysWhy(b.container)
    expect(requests.filter((r) => r.method !== 'GET')).toEqual([])
  })
  it('outcomes: the strengthened figure is "—", not 0%, when no run was strengthened-graded; uneven repeats are stated', () => {
    const { container } = renderRig('#/rig/an:solo:outcomes:small:swe', { data: shapes() })
    const s = el(container, 'strengthened-delta')
    expect(s.textContent).toContain('—')
    expect(s.textContent).toContain('not graded')
    expect(s.textContent).not.toContain('0.0%')
    resetRig()
    const b = renderRig('#/rig/an:solo:outcomes:big:swe', { data: shapes() })
    expect(el(b.container, 'outcomes-answer').textContent).toContain('pass@1 for big under swe is 25.0%, 95% CI [0.0%, 50.0%]')
    expect(el(b.container, 'outcomes-headline').textContent).toContain('2 runs per task')
  })
})

describe('round 3 · dead ends: one model, no baseline harness (duo)', () => {
  it('comparison has its one contrast; the empty variance split points to what can answer', () => {
    const { container } = renderRig('#/rig/an:duo:delta', { data: shapes() })
    expect(el(container, 'delta-count').textContent).toBe('0 of 1 separate')
    // the variance split is the fit's tab, which says why there is none here and what can answer
    expect(el(container, 'variance-decomposition')).toBeNull()
    expect(within(el(container, 'variance-elsewhere')).getByRole('button', { name: 'Variance and holds' })).toBeTruthy()
    everyEmptyHasAWay(container)
  })
  it('experiment: offers the harness comparison it can make instead', () => {
    const { container } = renderRig('#/rig/an:duo:fit', { data: shapes() })
    const e = el(el(container, 'two-factor-fit'), 'empty-state')
    expect(el(container, 'pairwise-contrasts')).toBeTruthy()                   // its one contrast still shows
    act(() => { fireEvent.click(within(e).getByRole('button', { name: 'See its 2 harnesses against the baseline' })) })
    expect(location.hash).toBe('#/rig/an:duo:delta:mock:permissive')            // another tab of the same page, in place
  })
})

describe('round 3 · dead ends: paging never shows a disabled arrow', () => {
  it('a family matrix that fits says so and shows no arrows', () => {
    const { container } = renderRig('#/rig/an:mini:family', { data: shapes() })
    expect(el(container, 'family-pages').textContent).toBe('all 2 harnesses shown')
    expect(within(el(container, 'family-pages')).queryByRole('button')).toBeNull()
  })
  it('the condition matrix shows every harness as a column and scrolls sideways instead of paging', () => {
    const { container } = renderRig('#/rig/an:wide:family', { data: shapes() })
    const mx = el(container, 'family-matrix')
    const heads = [...mx.querySelectorAll('thead th')].slice(1).map((th) => th.querySelector('.rg-an-colh').textContent)
    expect(heads).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7'])
    expect(el(container, 'family-pages').textContent).toBe('all 7 harnesses shown')
    expect(within(el(container, 'family-pages')).queryByRole('button')).toBeNull()
    expect(within(mx).queryByRole('button', { name: /More harnesses|Previous harnesses/ })).toBeNull()
    expect(parseInt(mx.querySelector('table').style.minWidth, 10)).toBeGreaterThanOrEqual(7 * 104)
    everyDisabledSaysWhy(container)
  })
  it('the explorer pager hides prev on the first page and next on the last', () => {
    const { container } = renderRig('#/rig/tasks:many:mock-m:baseline', { data: shapes() })
    const pg = () => el(container, 'task-pages')
    expect(pg().textContent).toContain('1–40 of 45 tasks')
    expect(within(pg()).queryByRole('button', { name: /Previous/ })).toBeNull()
    fireEvent.click(within(pg()).getByRole('button', { name: 'Next 5 →' }))
    expect(pg().textContent).toContain('41–45 of 45 tasks')
    expect(within(pg()).queryByRole('button', { name: /Next/ })).toBeNull()
    expect(within(pg()).getByRole('button', { name: '← Previous 40' })).toBeTruthy()
  })
  it('an explorer tab on a family that was never run offers the matrix, not text alone', () => {
    const { container } = renderRig('#/rig/tasks:wide:mock-x:h7', { data: shapes() })
    const e = el(container, 'empty-state')
    expect(e.textContent).toContain('No runs in this condition.')
    act(() => { fireEvent.click(within(e).getByRole('button', { name: 'Pick an observed condition in the matrix' })) })
    expect(location.hash).toBe('#/rig/tasks:wide:mock-x:h7+!an:wide:family:mock-x:h7')
  })
})

describe('round 3 · dead ends: the LLM judge', () => {
  it('without a key: says what unlocks it (Settings) and offers the checks that need no key', () => {
    const { container } = renderRig('#/rig/an:mini:judge', { data: shapes() })
    const j = el(container, 'llm-judge')
    expect(j.textContent).toContain("needs the lab's server key, which is not set")
    expect(j.textContent).not.toContain('idle')                                // no uninformative status word
    expect(within(j).getByRole('button', { name: 'See the oracle agreement (no key needed)' })).toBeTruthy()
    everyDisabledSaysWhy(container)
    act(() => { fireEvent.click(within(j).getByRole('button', { name: "Set the lab's server key in Settings" })) })
    expect(location.hash).toBe('#/rig/an:mini:judge+!settings')
  })
  it('with a key: runs only after a confirm, and a failure offers Retry and Settings', async () => {
    const { container, requests } = renderRig('#/rig/an:mini:judge', { data: shapes({ key: true }) })
    const j = el(container, 'llm-judge')
    fireEvent.click(within(j).getByRole('button', { name: 'Run the judge' }))
    expect(requests.filter((r) => r.method === 'POST')).toEqual([])
    await act(async () => { fireEvent.click(within(j).getByRole('button', { name: 'Start the judge' })) })
    expect(requests.filter((r) => r.method === 'POST')).toEqual([{ url: '/api/judge/run', method: 'POST' }])
    const err = el(container, 'judge-error')
    expect(err.textContent).toContain('not primed')
    expect(within(err).getByRole('button', { name: 'Retry' })).toBeTruthy()
  })
  it('while a judge run is in progress the disabled button says why', () => {
    const { container } = renderRig('#/rig/an:mini:judge', { data: shapes({ key: true, judge: { status: 'running', report: null, history: [] } }) })
    const b = within(el(container, 'llm-judge')).getByRole('button', { name: 'Judge running…' })
    expect(b.disabled).toBe(true)
    expect(document.getElementById(b.getAttribute('aria-describedby')).textContent).toContain('A judge run is in progress')
  })
})

describe('round 3 · dead ends: run setup', () => {
  it('Launch disabled with nothing selected says what enables it', () => {
    const { container } = renderRig('#/rig/an:mini:setup', { data: data() })
    fireEvent.click(within(el(container, 'run-setup')).getByRole('checkbox', { name: /alpha-1/ }))
    const b = screen.getByRole('button', { name: 'Launch 0 runs' })
    expect(b.disabled).toBe(true)
    expect(document.getElementById(b.getAttribute('aria-describedby')).textContent).toBe('Select a model to launch.')
    // Run setup is a section of Harnesses › Experiments now: its own controls say why
    everyDisabledSaysWhy(el(container, 'run-setup-section'))
  })
  it('a launched run ends in a next step: watch it on the canvas', async () => {
    const { container } = renderRig('#/rig/an:mini:setup', { data: data() })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ id: 'job-7' }) })))
    fireEvent.click(screen.getByRole('button', { name: 'Launch 6 runs' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start 6 runs' })) })
    const r = el(container, 'launch-result')
    expect(r.textContent).toContain('Launched job job-7 — 6 runs → data/runs/mini_new.')
    act(() => { fireEvent.click(within(r).getByRole('button', { name: 'Watch the run on the canvas' })) })
    expect(location.hash).toBe('#/rig/harnesses:view:experiments+!canvas?c=mini')
  })
})

describe('run setup launch guards', () => {
  const okJob = () => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ id: 'job-7' }) })))
  const outBox = () => screen.getByRole('textbox', { name: 'Output dataset' })

  it('never proposes the dataset being read as the output, and warns when the box names an existing one', () => {
    const { container } = renderRig('#/rig/an:mini:setup', { data: data() })
    expect(outBox().value).toBe('mini_new')
    expect(el(container, 'out-new').textContent).toBe('A new dataset; mini is not changed.')
    expect(el(container, 'setup-answer').textContent).toContain('data/runs/mini_new')
    fireEvent.change(outBox(), { target: { value: 'mini' } })
    expect(el(container, 'out-exists').textContent).toBe('Adds runs to mini, which already has 16 runs.')
    expect(proposeOut('study_v04', ['study_v04'])).toBe('study_v04_new')
    expect(proposeOut('study_v04', ['study_v04', 'study_v04_new', 'study_v04_new2'])).toBe('study_v04_new3')
  })

  it('says which job it launched, and a second launch of the same setup is asked for in words', async () => {
    const { container } = renderRig('#/rig/an:mini:setup', { data: data() })
    okJob()
    fireEvent.click(screen.getByRole('button', { name: 'Launch 6 runs' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start 6 runs' })) })
    expect(el(container, 'launch-result').textContent).toContain('Launched job job-7 — 6 runs → data/runs/mini_new.')
    expect(el(container, 'out-launched').textContent).toBe('Job job-7 writes its runs here.')
    // the same cell again is not two quiet clicks
    expect(screen.queryByRole('button', { name: 'Launch 6 runs' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Launch again?' }))
    const confirm = screen.getByRole('group', { name: 'Confirm: Launch again?' })
    expect(confirm.textContent).toContain('This exact setup was launched as job job-7. Another launch adds 6 more runs to data/runs/mini_new.')
    expect(within(confirm).getByRole('button', { name: 'Yes, start 6 more runs' })).toBeTruthy()
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    // a different setup is a fresh launch again
    fireEvent.change(outBox(), { target: { value: 'other_sweep' } })
    expect(screen.getByRole('button', { name: 'Launch 6 runs' })).toBeTruthy()
  })

  it('keeps asking "Launch again?" after the overview lists the new dataset and after a reload', async () => {
    const f = data()
    const { container } = renderRig('#/rig/an:mini:setup', { data: f })
    okJob()
    fireEvent.click(screen.getByRole('button', { name: 'Launch 6 runs' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start 6 runs' })) })
    // the overview refresh now lists mini_new: the default name must not move on to mini_new2
    const listed = { ...f['/overview'], results: [...f['/overview'].results, { name: 'mini_new', runs: 6, harnesses: ['baseline'], models: [M1], tasks: ['t1', 't2'], pass_rate: 1, updated: '2026-01-03T00:00:00Z' }] }
    act(() => { prime({ '/overview': listed }) })
    expect(outBox().value).toBe('mini_new')
    expect(el(container, 'out-exists').textContent).toBe('Adds runs to mini_new, which already has 6 runs.')
    expect(screen.queryByRole('button', { name: 'Launch 6 runs' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Launch again?' }))
    expect(screen.getByRole('group', { name: 'Confirm: Launch again?' }).textContent).toContain('This exact setup was launched as job job-7. Another launch adds 6 more runs to data/runs/mini_new.')
    // a reload (tab state gone, same browser tab) still knows the setup was launched
    cleanup()
    renderRig('#/rig/an:mini:setup', { data: { ...f, '/overview': listed } })
    expect(outBox().value).toBe('mini_new')
    expect(screen.getByRole('button', { name: 'Launch again?' })).toBeTruthy()
    // a different setup after the reload gets a fresh dataset
    const reps = screen.getByRole('spinbutton', { name: 'Runs per task' })
    fireEvent.change(reps, { target: { value: '2' } }); fireEvent.blur(reps)
    expect(outBox().value).toBe('mini_new2')
    expect(screen.getByRole('button', { name: 'Launch 4 runs' })).toBeTruthy()
  })

  it('shows the Runs per task limit under the box, leaves typing alone and says when a value left in it was changed to fit', () => {
    const { container } = renderRig('#/rig/an:mini:setup', { data: data() })
    const box = screen.getByRole('spinbutton', { name: 'Runs per task' })
    expect(document.getElementById(box.getAttribute('aria-describedby')).textContent).toBe('1–20')
    fireEvent.change(box, { target: { value: '30' } })
    expect(box.value).toBe('30')                                          // nothing changes under the cursor
    expect(container.querySelector('[data-el="run-repeats-clamped"]')).toBeNull()
    fireEvent.blur(box)
    expect(box.value).toBe('20')
    expect(el(container, 'run-repeats-clamped').textContent).toBe('Up to 20 runs per task, so this is set to 20.')
    expect(document.getElementById(box.getAttribute('aria-describedby')).textContent).toContain('set to 20')
    expect(screen.getByRole('button', { name: 'Increase Runs per task' }).disabled).toBe(true)
    fireEvent.change(box, { target: { value: '0' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('1')
    expect(el(container, 'run-repeats-clamped').textContent).toBe('At least 1, so this is set to 1.')
    expect(screen.getByRole('spinbutton', { name: 'Parallelism' })).toBeTruthy()
  })
})

describe('round 3 · breathing: every view leads with its answer and keeps method text behind About', () => {
  it.each([['family', 'family-answer'], ['outcomes', 'outcomes-answer'], ['delta', 'delta-answer'], ['judge', 'judge-answer'], ['fit', 'fit-answer'], ['setup', 'setup-answer']])('%s', (v, id) => {
    const { container } = renderRig(`#/rig/an:mini:${v}`, { data: data() })
    const lead = el(container, id)
    expect(lead.tagName).toBe('P')
    expect(lead.textContent.length).toBeGreaterThan(20)
    const about = container.querySelector('.rg-an-head [data-el="about-view"]')
    expect(about.querySelector('.rg-hc-card').getAttribute('data-open')).toBe('false')
    expect(about.querySelector('button').getAttribute('aria-label')).toBe('About this view')   // the "i" after the answer
  })
  it('the family answer names the highest and lowest family with denominators', () => {
    const { container } = renderRig('#/rig/an:mini:family', { data: data() })
    expect(el(container, 'family-answer').textContent).toBe('Highest: alpha-1 under terse at 100.0% (4 of 4); lowest: beta-2 under baseline at 33.3% (1 of 3) — hidden oracle among known grades, over 4 conditions.')
  })
  it('reports the interaction share without classifying the effect as additive', () => {
    const { container } = renderRig('#/rig/an:mini:fit', { data: data() })
    expect(el(container, 'fit-answer').textContent).toContain('of total variance')
    expect(el(container, 'fit-answer').textContent).not.toContain('additive')
  })
})

const PATTERNS = { [`/results/${MINI}/patterns?harness=baseline`]: {
  n_runs: 8, n_pass: 5, n_fail: 3, alphabet: [],
  sequences: [{ sequence: 'LRTWTS', n: 6, graded: 6, pass_rate: 4 / 6, ci95: [0.3, 0.9], mean_steps: 6, example: 'r-9' }, { sequence: 'LRWS', n: 2, graded: 2, pass_rate: 0.5, ci95: [0.1, 0.9], mean_steps: 4, example: 'r-8' }],
  divergence: [{ task: 't1', runs: 4, diverge_at: 2, common_prefix: 'LR', distinct_sequences: 2, pass_rate: 0.75, branches: [['T', 3], ['W', 1]] }],
} }

describe('features (exercise 7 on an imported SWE-agent set)', () => {
  const RA = {
    n: 4, resolved: 1, unresolved: 3, steps_ci_unresolved: [12, 28],
    table: [{ metric: 'steps', key: 'steps', kind: 'mean', resolved: 10, unresolved: 20.5, card: '31.3 vs 58.4' },
      { metric: 'submitted', key: 'submitted', kind: 'rate', resolved: 1, unresolved: 0.5, card: '94.6% vs 57.6%' }],
    exit_status: { submitted: 3, exit_context: 1 }, action_mix: { resolved: { view: 0.5, edit: 0.5 }, unresolved: { view: 0.25, edit: 0.75 } },
    ochiai: [
      { feature: 'never_verified_after_edit', ochiai: 0.71, ef: 2, ep: 0, rate_in_failures: 2 / 3, rate_in_successes: 0, examples_fail: ['r-1', 'r-2'], examples_pass: [] },
      { feature: 'repeated_commands>3', ochiai: 0.4, ef: 1, ep: 1, rate_in_failures: 1 / 3, rate_in_successes: 1, examples_fail: ['r-3'], examples_pass: ['r-4'] }],
    by_model: [{ model: 'm70', n: 3, resolved: 1 / 3 }, { model: 'm8', n: 1, resolved: 0 }],
  }
  it('names the feature that goes with failure most, and each example opens its run in the console', () => {
    const { container } = renderRig('#/rig/an:mini:features', { data: { ...data(), ...PATTERNS, [`/real/${MINI}/analysis`]: RA } })
    expect(el(container, 'features-answer').textContent).toBe('3 of 4 runs did not resolve their issue. The feature that goes with failure most is never verified after the last edit (Ochiai 0.71): 66.7% of failed runs show it, against 0.0% of resolved ones.')
    const rows = container.querySelectorAll('[data-el="feature-row"]')
    expect(rows).toHaveLength(2)
    expect(rows[1].textContent).toContain('repeated a command more than 3 times')
    expect(within(rows[0]).getByRole('button', { name: 'Open failed run 1 with this feature: r-1' }).getAttribute('data-spec')).toBe('run:r-1')
    expect(within(rows[1]).getByRole('button', { name: 'Open resolved run 1 with this feature: r-4' }).getAttribute('data-spec')).toBe('run:r-4')
    expect(el(container, 'resolved-vs-unresolved').textContent).toContain('94.6% vs 57.6%')
    expect(el(container, 'exit-status').textContent).toContain('exit_context')
  })
  it('the command palette offers the features view for every dataset (action patterns work on any ledger)', () => {
    const env = { datasets: [{ name: 'lab', harnesses: ['baseline'] }, { name: 'swe', harnesses: ['swe-agent'] }] }
    const feats = views.an.palette(env).filter((e) => /^an:[^:]+:features$/.test(e.spec)).map((e) => e.spec)
    expect(feats).toEqual(['an:lab:features', 'an:swe:features'])
  })
  it('a dataset recorded by the lab shows its action sequences, where tasks diverge, and a query over the action string', async () => {
    const q = (pattern) => `/results/${MINI}/query?pattern=${encodeURIComponent(pattern)}&harness=baseline`
    const res = (pattern, matched) => ({ pattern, matched, unmatched: 8 - matched, total: 8, pass_in: 0.5, pass_out: 0.75, ochiai: 0.41, risk_ratio: 2, fail_rate_in: 0.5, fail_rate_out: 0.25,
      examples: ['r-1', 'r-2'], unittest: `PATTERN = r"${pattern}"\n` })
    const { container } = renderRig('#/rig/an:mini:features', { data: { ...data(), ...PATTERNS,
      [`/real/${MINI}/analysis`]: { error: 'no real_features.jsonl in this directory' },
      [q('[WE](?!.*T)')]: res('[WE](?!.*T)', 2), [q('^[^T]*$')]: res('^[^T]*$', 1) } })
    expect(el(container, 'features-answer').textContent).toBe('Under baseline, the 8 runs take 2 distinct action sequences. The most common, LRTWTS, covers 6 runs and passes 66.7% of them under the hidden oracle.')
    expect([...container.querySelectorAll('[data-el="sequence-row"]')].map((r) => r.querySelector('td').textContent)).toEqual(['LRTWTS', 'LRWS'])
    expect(el(container, 'divergence').textContent).toContain('step 3')
    const qr = el(container, 'query-result')
    expect(qr.textContent).toContain('matched2of 8 runs')
    expect(within(qr).getByRole('button', { name: 'Open matching run r-1' }).getAttribute('data-spec')).toBe('run:r-1')
    expect(el(container, 'query-unittest').textContent).toContain('PATTERN = r"[WE](?!.*T)"')
    act(() => { fireEvent.click(within(el(container, 'query-presets')).getByRole('button', { name: /never runs the tests/ })) })
    expect(el(container, 'query-result').textContent).toContain('matched1of 8 runs')
    const note = el(container, 'features-swe-note')
    expect(within(note).getByRole('button', { name: 'Download a SWE-agent sample' }).getAttribute('data-spec')).toBe('sources:sample')
  })
})

describe('experiment hold', () => {
  function withColumns() {
    const f = data()
    const path = `/results/${MINI}/experiment`
    f[path] = {
      ...f[path],
      columns: [
        { key: 'model', n_levels: 2, levels: [{ value: M1, n: 8 }, { value: M2, n: 7 }] },
        { key: 'harness_id', n_levels: 2, levels: [{ value: 'baseline', n: 8 }, { value: 'terse', n: 7 }] },
        { key: 'task_id', n_levels: 2, levels: [{ value: 't1', n: 8 }, { value: 't2', n: 7 }] },
      ],
    }
    return f
  }
  it('the default fit asks for no hold, and Inspect model asks for the swapped axes', () => {
    const { container, requests } = renderRig('#/rig/an:mini:fit', { data: withColumns() })
    expect(requests.filter((r) => r.url.includes('/experiment'))).toEqual([])
    fireEvent.click(within(el(container, 'hold-factors')).getByRole('button', { name: 'model' }))
    const swapped = requests.filter((r) => r.url.includes('a=harness_id') && r.url.includes('b=model'))
    expect(swapped.length).toBeGreaterThan(0)
    expect(swapped.every((r) => !r.url.includes('hold='))).toBe(true)
    resetRig()
    const held = renderRig('#/rig/an:mini:fit', { data: withColumns() })
    fireEvent.change(within(el(held.container, 'hold-factors')).getByRole('combobox', { name: 'Hold model' }), { target: { value: M1 } })
    expect(held.requests.some((r) => r.url.includes('hold=' + encodeURIComponent(`model=${M1}`)))).toBe(true)
  })
  it('a failed hold can be reset back to the bare fit', async () => {
    const { container, requests } = renderRig('#/rig/an:mini:fit', { data: withColumns() })
    fireEvent.change(within(el(container, 'hold-factors')).getByRole('combobox', { name: 'Hold model' }), { target: { value: M1 } })
    const reset = await screen.findByRole('button', { name: 'Reset' })
    fireEvent.click(reset)
    expect(el(container, 'two-factor-fit').textContent).toContain('model (A)')
    expect(requests.some((r) => r.url.includes('hold=' + encodeURIComponent(`model=${M1}`)))).toBe(true)
  })
  it('captured is not a missing dataset, and the experiment read carries the private header', () => {
    const { container } = renderRig('#/rig/an:captured:fit', { data: data() })
    expect(container.textContent).not.toContain('There is no dataset')
    const call = global.fetch.mock.calls.find((c) => String(c[0]).includes('/results/captured/experiment'))
    expect(call, 'captured experiment was fetched').toBeTruthy()
    expect(call[1].headers['x-traceharness-private']).toBe('1')
  })
  it('an ungraded capture does not draw pass@1 = 0', () => {
    const f = data()
    f['private:/results/captured/experiment'] = {
      outcome: 'hidden_pass', a_key: 'model', b_key: 'harness_id',
      a_levels: ['claude'], b_levels: ['claude-code'],
      cells: [{ a: 'claude', b: 'claude-code', n: 1, pass1: 0, ci95: [0, 0] }],
      contrasts: [], anova: null, columns: [],
      error: 'no graded runs under this oracle',
      fit: { status: 'insufficient_data', reason: 'no_graded_runs' },
    }
    const { container } = renderRig('#/rig/an:captured:fit', { data: f })
    expect(container.textContent).toContain('This outcome was not graded.')
    expect(el(container, 'cell-grid-ci')).toBeNull()
    expect(container.textContent).not.toContain('0.0%')
    everyEmptyHasAWay(container)
  })
})

describe('mixed outcomes require repeat evidence', () => {
  it('distinguishes recorded attempts from known hidden grades in the pass estimate', () => {
    const fixture = data()
    fixture['/results/mini/runs'] = [{ ...fixture['/results/mini/runs'][0], hidden_pass: null }]
    Object.assign(fixture['/results/mini/metrics'].cells[0], { runs: 1, tasks: {}, 'pass@1': null, ci95: null })
    const { container } = renderRig('#/rig/an:mini:outcomes:alpha-1:baseline', { data: fixture })
    for (const target of ['outcomes-answer', 'outcomes-headline']) {
      expect(el(container, target).textContent).toContain('1 recorded run')
      expect(el(container, target).textContent).toContain('1 recorded task')
      expect(el(container, target).textContent).toContain('0 known hidden grades')
    }
    expect(el(container, 'outcomes-headline').textContent).not.toContain('0 tasks')
  })
  it.each([null, true])('marks singleton %j grades unavailable in task filters and outcomes', (grade) => {
    const fixture = data()
    fixture['/results/mini/runs'] = [{ ...fixture['/results/mini/runs'][0], hidden_pass: grade }]
    const task = renderRig('#/rig/tasks:mini:alpha-1:baseline', { data: fixture })
    expect(el(task.container, 'task-quick-filters').textContent).toContain('Mixed outcomes unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Mixed outcomes unavailable' }))
    expect(screen.getByText(/Run comparison unavailable/)).toBeTruthy()
    resetRig()
    const outcomes = renderRig('#/rig/an:mini:outcomes:alpha-1:baseline', { data: fixture })
    expect(el(outcomes.container, 'flip-rate').textContent).toContain('Unavailable')
    expect(el(outcomes.container, 'flip-rate').textContent).not.toContain('50%')
    expect(el(outcomes.container, 'flip-coverage').textContent).toContain('0 of 1 tasks eligible')
  })
  it('keeps the task filter count scoped to eligible selected-suite evidence', () => {
    const { container } = renderRig('#/rig/tasks:mini:beta-2:baseline', { data: data() })
    expect(el(container, 'task-quick-filters').textContent).toContain('Mixed outcomes 0')
    resetRig()
    const outcomes = renderRig('#/rig/an:mini:outcomes:beta-2:baseline', { data: data() })
    expect(el(outcomes.container, 'flip-coverage').textContent).toContain('1 of 2 tasks eligible')
    expect(el(outcomes.container, 'flip-coverage').textContent).toContain('1 excluded')
    expect(el(outcomes.container, 'flip-coverage').textContent).toContain('1 ungraded run')
  })
})

it('outcome flips use the selected suite even when hidden outcomes differ', () => {
  const fixture = data()
  fixture['/results/mini/runs'] = fixture['/results/mini/runs'].map((run) => ({ ...run, visible_pass: true }))
  const { container } = renderRig('#/rig/an:mini:outcomes:alpha-1:baseline?o=visible', { data: fixture })
  expect(el(container, 'flip-rate').textContent).toContain('0%')
  expect(el(container, 'flip-rate').textContent).toContain('visible oracle')
  expect(el(container, 'flip-rate').textContent).toContain('0 of 2 eligible tasks')
})
