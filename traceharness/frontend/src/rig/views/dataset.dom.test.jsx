// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../test/rig-testing'
import { workspaceServer, workspaceFetch } from '../../../test/workspace-server'
import { resetWorkspaces } from '../workspaces'

afterEach(() => { resetWorkspaces(); resetRig() })

describe('dataset tab (the Overview)', () => {
  it('ranks the nine answered questions: three findings first, the rest one click away, each linked once', () => {
    const { container } = renderRig('#/rig/ds:mini')
    const top = container.querySelectorAll('[data-el="question-stack"] > li')
    expect(top).toHaveLength(3)
    // problems first: how runs fail leads
    expect(top[0].textContent).toMatch(/^1How runs fail/)
    expect(top[0].querySelector('a[href]').getAttribute('data-spec')).toBe('q:mini:outcomes:runs')
    // every question id appears exactly once on the page, answered or not
    const ids = [...container.querySelectorAll('[data-el^="question-"]')].map((n) => n.getAttribute('data-el')).filter((x) => x !== 'question-stack')
    expect(ids.sort()).toEqual(['question-grader', 'question-leak', 'question-next', 'question-outcomes', 'question-repeats', 'question-report', 'question-run', 'question-sentinel', 'question-variable'])
    const more = container.querySelector('[data-el="findings"] [data-el="collapsed-line"]')
    expect(more.open).toBe(false)
    expect(more.querySelector('summary').textContent).toMatch(/^All findings \(\d\) · show \d more$/)
    expect(container.querySelector('[data-el="question-report"]').textContent).toContain('pass@1')
    // the nine as a page, one click away
    expect(container.querySelector('[data-el="findings"] [data-el="all-questions-line"]').getAttribute('data-spec')).toBe('q:mini')
  })
  it('the figures row: the known denominator and unknowns apart, each figure scoped, its explanation behind an "i"', () => {
    const { container } = renderRig('#/rig/ds:mini:beta-2:baseline')
    const s = container.querySelector('[data-el="success-rate"]')
    expect(s.textContent).toContain('1 / 3 known')        // t1 ✓?, t2 ×× → 1 pass, 2 fail, 1 unknown
    expect(s.textContent).toContain('1 ungraded run excluded')
    expect(s.querySelector('.rg-info .rg-hc-card').getAttribute('data-open')).toBe('false')
    expect(container.querySelector('[data-el="mean-tokens"]').textContent).toContain('token counts for 4 of 4 runs')
    expect(container.querySelector('[data-el~="asking-sentence"]').textContent).toContain('about beta-2 under baseline')
    expect(container.querySelector('[data-el="dataset-pass1"] [data-el~="scope-tag"]').textContent).toBe('pooled: all 2 models × 2 harnesses')
    expect(container.querySelector('[data-el="mixed-outcomes-count"]').textContent).toContain('/ 1 eligible tasks')
    expect(container.querySelector('[data-el="visible-hidden-disagreements"]').textContent).toContain('runs with both grades')
  })
  it('every figure links the Analysis page that draws it in full', () => {
    const { container } = renderRig('#/rig/ds:mini:beta-2:baseline')
    const to = (id) => container.querySelector(`[data-el="${id}"] [data-el="figure-home"]`).getAttribute('data-spec')
    expect(to('success-rate')).toBe('an:mini:outcomes:beta-2:baseline')
    expect(to('dataset-pass1')).toBe('an:mini:judge:beta-2:baseline')
    expect(to('mixed-outcomes-count')).toBe('an:mini:outcomes:beta-2:baseline')
    expect(to('mean-tokens')).toBe('an:mini:family:beta-2:baseline')
    expect(to('visible-hidden-disagreements')).toBe('an:mini:judge:beta-2:baseline')
    act(() => { fireEvent.click(container.querySelector('[data-el="success-rate"] [data-el="figure-home"]')) })
    expect(location.hash).toContain('an:mini:outcomes:beta-2:baseline')
  })
  it('the model performance table: one harness, every model; a name puts it in focus here; Analysis has the rest', () => {
    const { container } = renderRig('#/rig/ds:mini:alpha-1:baseline')
    const t = container.querySelector('[data-el="model-performance-table"]')
    expect(t.textContent).toContain('Model performance · one harness, different models')
    const rows = [...t.querySelectorAll('tbody tr')]
    // alpha-1 under baseline: t1 ✓✓, t2 ✓× → 3 of 4 known, none unknown; beta-2: t1 ✓?, t2 ×× → 1 of 3, one unknown
    expect(rows[0].textContent).toContain('3 / 4 · 0')
    expect(rows[1].textContent).toContain('1 / 3 · 1')
    expect(rows[0].className).toContain('sel')
    expect(rows[0].textContent).toContain('token counts for 3 of 4 runs')
    expect(t.closest('details:not([open])')).toBeNull()
    expect(t.querySelector('[data-el="figure-home"]').getAttribute('data-spec')).toBe('an:mini:family:alpha-1:baseline')
    act(() => { fireEvent.click(within(rows[1]).getByRole('button', { name: 'beta-2' })) })
    expect(location.hash).toContain('ds:mini:beta-2:baseline')
  })
  it('how runs fail is one counted line, closed, here and in the whole dataset', () => {
    const { container } = renderRig('#/rig/ds:mini:alpha-1:baseline')
    const f = container.querySelector('[data-el="failure-mode-summary"]')
    expect(f.tagName).toBe('DETAILS')
    expect(f.open).toBe(false)
    expect(f.textContent).toContain('cut off · no patch')
    expect(f.querySelector('.rg-fchip').getAttribute('data-hint')).toContain('output limit')
    expect(f.querySelector('.rg-g2')).toBeTruthy()
  })
  it('the counts of the condition stay: its runs, tasks, graded runs and token counts', () => {
    const { container } = renderRig('#/rig/ds:mini:beta-2:baseline')
    const el = (id) => container.querySelector(`[data-el="${id}"]`)
    expect(el('overview-runs').textContent).toContain('of 16 runs in mini')
    expect(el('overview-runs').querySelector('[data-fact="runs-condition"]').textContent).toBe('4')
    expect(el('overview-tasks').textContent).toContain('2 runs per task')
    expect(el('overview-graded').textContent).toContain('3/ 4 runs')            // t1 ✓?, t2 ×× → 3 graded, 1 without a grade
    expect(el('overview-graded').textContent).toContain('1 run without a grade')
    expect(el('overview-graded').querySelector('.rg-info .rg-hc-card').getAttribute('data-open')).toBe('false')
    expect(el('overview-tokens').textContent).toContain('recorded for 4 of 4 runs')
  })
  it('says where the runs came from: the source and what it names, when they ran, the models and harnesses', () => {
    const data = rigFixture()
    data['/overview'] = { ...data['/overview'], results: data['/overview'].results.map((r) => (r.name === 'mini' ? { ...r, source_kind: 'imported',
      source_origin: { via: 'huggingface', dataset: 'nebius/SWE-agent-trajectories', license: 'cc-by-4.0', url: 'https://huggingface.co/datasets/nebius/SWE-agent-trajectories' } } : r)) }
    const { container } = renderRig('#/rig/ds:mini', { data })
    const p = container.querySelector('[data-el="overview-provenance"]')
    const rows = Object.fromEntries([...p.querySelectorAll('.rg-ds-provrow')].map((r) => [r.querySelector('dt').textContent, r.querySelector('dd').textContent]))
    expect(rows.source).toBe('Imported · Hugging Face nebius/SWE-agent-trajectories')
    expect(rows.licence).toBe('cc-by-4.0')
    expect(rows.address).toBe('https://huggingface.co/datasets/nebius/SWE-agent-trajectories')
    expect(rows.models).toBe('alpha-1, beta-2')
    expect(rows.harnesses).toBe('baseline, terse')
    expect(rows.folder).toBe('data/runs/mini')
  })
  it('every task is on the Overview as a column of its runs; the list with its filters is Data › Tasks, one click away', () => {
    const { container } = renderRig('#/rig/ds:mini:alpha-1:baseline')
    const sec = container.querySelector('[data-el="where-to-look-next"]')
    const cols = [...sec.querySelectorAll('[data-el="task-grid"] .rg-ov-task')]
    expect(cols.map((c) => c.querySelector('.sr-only').textContent)).toEqual(['t1', 't2'])
    // t2 is mixed: one square passes, one fails; the column names its counts and opens the task
    expect([...cols[1].querySelectorAll('i')].map((i) => i.className).sort()).toEqual(['f', 'p'])
    expect(cols[1].getAttribute('data-hint')).toBe('t2: 1 pass, 1 fail')
    expect(cols[1].getAttribute('href')).toBe('#/rig/task:mini:alpha-1:baseline:t2')
    // the long list with its filters is no longer on this page
    expect(sec.querySelector('[data-el="task-outcome-table"]')).toBeNull()
    expect(sec.querySelector('[data-el="task-search"]')).toBeNull()
    const counts = sec.querySelector('[data-el="tasks-count"]')
    expect(counts.textContent).toBe('1 task with a failure or an ungraded run · 1 task passes every run')
    // the whole list, one click away
    act(() => { fireEvent.click(sec.querySelector('[data-el="explore-trajectories-cta"]')) })
    expect(location.hash).toContain('tasks:mini:alpha-1:baseline')
    expect([...container.querySelectorAll('.rg-an-trow:not(.th) .t-name b')].map((b) => b.textContent)).toEqual(['t2', 't1'])
  })
  it('the Overview draws tokens per run and the widest gaps between runs of one task when token counts are recorded', () => {
    const { container } = renderRig('#/rig/ds:mini:alpha-1:baseline')
    const hist = container.querySelector('[data-el="token-histogram"]')
    expect(hist).toBeTruthy()
    expect(hist.querySelectorAll('.rg-ov-col').length).toBeGreaterThan(1)
    const gaps = container.querySelector('[data-el="widest-gaps"]')
    expect(gaps).toBeTruthy()
    expect(gaps.querySelector('.rg-ov-gap .x').textContent).toMatch(/^\d+(\.\d)?×$/)
    // two tasks named t1 and t2 carry no app in their names: no pass-rate-by-group card
    expect(container.querySelector('[data-el="group-rates"]')).toBeNull()
  })
  it('the header has no Explore button: the tasks are on the page', () => {
    const { container } = renderRig('#/rig/ds:mini:alpha-1:baseline')
    expect(within(container.querySelector('[data-el="dataset-head"]')).queryByRole('button', { name: 'Explore the tasks' })).toBeNull()
  })
  it('missing usage is shown as coverage, not zero', () => {
    const { container } = renderRig('#/rig/ds:mini:alpha-1:baseline')
    expect(container.querySelector('[data-el="mean-tokens"]').textContent).toContain('token counts for 3 of 4 runs')
    expect(container.querySelector('[data-el="overview-tokens"]').textContent).toContain('recorded for 3 of 4 runs')
  })
  // beta-2 never ran under terse in this copy of the fixture
  const sparseRuns = () => {
    const data = rigFixture()
    data['/results/mini/runs'] = data['/results/mini/runs'].filter((r) => !(r.model === 'acme/beta-2' && r.harness_id === 'terse'))
    return data
  }
  it('a link to a condition with no runs says so in one line, then lists what was run, each pair one click away', () => {
    const data = sparseRuns()
    data['/overview'] = { ...data['/overview'], results: data['/overview'].results.map((r) => (r.name === 'mini' ? { ...r, harnesses: [...r.harnesses, 'ghost'] } : r)) }
    renderRig('#/rig/ds:mini:alpha-1:ghost', { data })
    const empty = document.querySelector('[data-el~="empty-state"]')
    expect(empty.textContent).toContain('No runs in this condition.')
    expect(within(empty).getByRole('button', { name: 'New workspace' }).getAttribute('data-spec')).toBe('new')
    const list = document.querySelector('[data-el="what-was-run"]')
    // only what ran: no slot for a pair that never ran, no harness nobody ran
    expect(within(list).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(
      ['alpha-1 under baseline', 'alpha-1 under terse', 'beta-2 under baseline'])
    expect(list.textContent).not.toContain('ghost')
    expect(list.textContent).not.toContain('—')
    act(() => { fireEvent.click(within(list).getByRole('button', { name: 'alpha-1 under baseline' })) })
    expect(location.hash).toContain('ds:mini:alpha-1:baseline')
  })
  it('the model performance table lists only the models that ran under the harness', () => {
    const { container } = renderRig('#/rig/ds:mini:alpha-1:terse', { data: sparseRuns() })
    const rows = [...container.querySelectorAll('[data-el="model-performance-table"] tbody tr')]
    expect(rows.map((r) => r.querySelector('td').textContent)).toEqual([expect.stringContaining('alpha-1')])
  })
  it('a dataset whose first harness never ran with its biggest model opens on a pair that ran', () => {
    const data = rigFixture()
    data['/overview'] = { ...data['/overview'], results: data['/overview'].results.map((r) => (r.name === 'mini'
      ? { ...r, harnesses: ['ghost', 'terse'], condition_runs: [['acme/alpha-1', 'terse', 4], ['acme/beta-2', 'terse', 4]] } : r)) }
    renderRig('#/rig/ds:mini', { data })
    expect(document.querySelector('[data-el~="empty-state"]')).toBeNull()
    expect(document.querySelector('[data-el~="asking-sentence"]').textContent).toContain('under terse')
  })
  it('H1 is Overview, the label of its page-list row; the subtitle keeps kind and counts with one-run grammar', () => {
    const { container } = renderRig('#/rig/ds:mock_ctl')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Overview')
    expect(container.querySelector('[data-el="dataset-stats"]').textContent).toMatch(/^Recorded · Mock · 2 runs · 1 model · 1 harness · 1 task · updated /)
    // the task list's own page, one click away
    act(() => { fireEvent.click(container.querySelector('[data-el="explore-trajectories-cta"]')) })
    expect(location.hash).toContain('tasks:mock_ctl:mock:baseline')
  })
  it('a bundled mock dataset carries the Demo data banner on its overview, questions, analysis and tasks; a recorded one does not', () => {
    for (const hash of ['#/rig/ds:mock_ctl', '#/rig/q:mock_ctl', '#/rig/an:mock_ctl:family', '#/rig/tasks:mock_ctl']) {
      resetRig()
      const { container } = renderRig(hash)
      const b = container.querySelector('[data-el="demo-banner"]')
      expect(b, hash).toBeTruthy()
      expect(b.textContent).toContain('Demo data')
      expect(within(b).getByRole('button', { name: 'Add your own data' }).getAttribute('data-spec')).toBe('new')
    }
    resetRig()
    const { container } = renderRig('#/rig/ds:mini')
    expect(container.querySelector('[data-el="demo-banner"]')).toBeNull()
  })
  it('why the pass rates differ is one closed line under the figures, not a block of text', async () => {
    const { container } = renderRig('#/rig/ds:mini:beta-2:terse')
    const line = await waitFor(() => { const d = container.querySelector('[data-el="rates-differ"]'); expect(d).toBeTruthy(); return d })
    expect(line.tagName).toBe('DETAILS')
    expect(line.open).toBe(false)
    expect(line.querySelector('summary').textContent).toBe('The pass rates above differ · why')
    expect(line.querySelector('[data-el="scope-differs"]')).toBeTruthy()
  })
  it('changing the harness in the Change menu retargets the tab', () => {
    renderRig('#/rig/ds:mini')
    fireEvent.click(screen.getByRole('button', { name: 'Change model, harness or oracle' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Change model, harness or oracle' })).getByRole('button', { name: 'terse' }))
    expect(location.hash).toBe('#/rig/ds:mini:alpha-1:terse?c=mini:acme/alpha-1:terse')
  })
  it('the workspace\'s sections keep the selected condition in one document tab', async () => {
    const srv = workspaceServer({ mini: { runs: 16 } })
    const w = srv.add('mini', 'Study')
    const { container } = renderRig(`#/rig/ds:mini:beta-2:terse?w=${w.id}`, { fetchImpl: workspaceFetch(srv) })
    await screen.findByRole('navigation', { name: 'Workspace sections' })
    const list = () => within(screen.getByRole('navigation', { name: 'Workspace sections' }))
    fireEvent.click(list().getByRole('button', { name: 'Model × harness' }))
    expect(location.hash).toBe(`#/rig/an:mini:family:beta-2:terse?w=${w.id}`)
    expect(container.querySelector('[data-el~="asking-sentence"]').textContent).toContain('about beta-2 under terse')
    fireEvent.click(list().getByRole('button', { name: 'Tasks' }))
    expect(location.hash).toBe(`#/rig/tasks:mini:beta-2:terse?w=${w.id}`)
    fireEvent.click(list().getByRole('button', { name: 'Overview' }))
    expect(location.hash).toBe(`#/rig/ds:mini:beta-2:terse?w=${w.id}`)
  })
})

/* The runs-of-a-task evidence moved with the rates to Analysis › Outcomes (its flip rate and the line under it). */
const flipText = (c) => ['flip-rate', 'flip-coverage'].map((id) => (c.querySelector(`[data-el="${id}"]`) || {}).textContent || '').join(' ')
describe('mixed-outcome evidence', () => {
  it.each([null, true])('does not turn one %j grade into repeat agreement', (grade) => {
    const data = rigFixture()
    data['/results/mini/runs'] = [{ ...data['/results/mini/runs'][0], hidden_pass: grade }]
    const { container } = renderRig('#/rig/an:mini:outcomes:alpha-1:baseline', { data })
    const tile = flipText(container)
    expect(tile).toContain('Unavailable')
    expect(tile).toContain('0 of 1 tasks eligible')
    expect(tile).toContain('1 excluded')
    expect(tile).not.toContain('/ 1 tasks')
  })
  it('uses the comparable-task denominator and discloses unknown coverage', () => {
    const { container } = renderRig('#/rig/an:mini:outcomes:beta-2:baseline')
    const tile = flipText(container)
    expect(tile).toContain('1 eligible tasks')
    expect(tile).toContain('1 excluded')
    expect(tile).toContain('1 ungraded run')
  })
})

it('repeat eligibility follows the selected suite', () => {
  const { container } = renderRig('#/rig/an:mini:outcomes:beta-2:baseline?o=visible')
  const tile = flipText(container)
  expect(tile).toContain('2 eligible tasks')
  expect(tile).toContain('2 of 2 tasks eligible')
  expect(tile).toContain('0 ungraded runs')
})

describe('how runs fail, in Analysis › Outcomes', () => {
  it('follows the oracle: under the strengthened one a hidden pass that fails the extra cases is its own mode, and no label says hidden suite', () => {
    const { container } = renderRig('#/rig/an:mini:outcomes:alpha-1:baseline?o=strengthened')
    const modes = container.querySelector('.rg-an-modes')
    expect(modes.textContent).toContain('strengthened only')            // alpha-1/baseline t1 run 2: hidden pass, strengthened fail
    expect(container.textContent).not.toMatch(/hidden suite/)
    resetRig()
    const h = renderRig('#/rig/an:mini:outcomes:alpha-1:baseline')
    expect(h.container.querySelector('.rg-an-modes').textContent).toContain('cut off · no patch')
  })
})
