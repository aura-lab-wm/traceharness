// @vitest-environment jsdom
/* Analysis draws each number in full; a page that quotes one as a summary keeps it and names and links the Analysis
   page it comes from (Tasks' failure line, an Analysis answer); the canvas card of the dataset (Data lane) carries
   counts only. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { getActive, resetWorkspaces } from './workspaces'
import { resetOpen } from './openWorkspaces'
import { DATA_ID } from './canvas/board'

afterEach(() => { resetWorkspaces(); resetRig(); resetOpen() })
const el = (c, id) => c.querySelector(`[data-el~="${id}"]`)

describe('Data › Tasks', () => {
  it('says how many runs failed and how, then links Analysis › Outcomes for the detail', () => {
    const { container } = renderRig(`#/rig/tasks:${MINI}:alpha-1:baseline`)
    // alpha-1 under baseline: t2's second run is cut off with no patch
    expect(el(container, 'tasks-failed').textContent).toContain('1 failed: 1 cut off')
    const link = el(container, 'tasks-results')
    expect(link, 'the line to Analysis').toBeTruthy()
    expect(link.querySelector('[data-spec]').getAttribute('data-spec')).toBe(`an:${MINI}:outcomes:alpha-1:baseline`)
    expect(link.textContent).toContain('Analysis › Outcomes')
    expect(link.textContent).not.toMatch(/\d/)
    expect(el(container, 'tasks-answer').getAttribute('data-hint')).toContain('; 1 failed: 1 cut off.')
  })
  it('says under the table which tasks the flip count can use', () => {
    const { container } = renderRig(`#/rig/tasks:${MINI}:beta-2:baseline`)
    const note = el(container, 'repeat-coverage')
    expect(note, 'the eligibility line').toBeTruthy()
    // beta-2 under baseline: t1 has one ungraded run, so only t2 has two hidden grades
    expect(note.textContent).toBe('1 of 2 tasks eligible (at least two hidden-oracle grades); 1 excluded; 1 ungraded run.')
    expect(el(container, 'task-outcome-table').compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('Analysis › Questions', () => {
  const ownerOf = (li) => {
    const o = li.querySelector('[data-el="answer-owner"]')
    return o ? [o.textContent, o.querySelector('[data-spec]').getAttribute('data-spec')] : null
  }
  it('a card that quotes an Analysis number names and links its page, with or without the answers shown', () => {
    const { container } = renderRig(`#/rig/q:${MINI}`)
    const card = (qid) => el(container, `question-${qid}`).closest('li')
    expect(ownerOf(card('grader'))).toEqual(['from Analysis › Judge & integrity', `an:${MINI}:judge`])
    expect(ownerOf(card('variable'))).toEqual(['from Analysis › Model × harness › Variance and holds', `an:${MINI}:fit`])
    expect(ownerOf(card('outcomes'))).toEqual(['from Analysis › Outcomes', `an:${MINI}:outcomes`])
    expect(ownerOf(card('run'))).toBeNull()
    act(() => { fireEvent.click(el(container, 'answers-toggle')) })
    expect(ownerOf(card('repeats'))).toEqual(['from Analysis › Outcomes', `an:${MINI}:outcomes`])
  })
  it('the answer page says the same', () => {
    const { container } = renderRig(`#/rig/q:${MINI}:leak`)
    expect(ownerOf(container)).toEqual(['from Analysis › Judge & integrity', `an:${MINI}:judge`])
  })
})

describe('Analysis › Canvas', () => {
  it('the dataset card in the Data lane carries counts, not a pass rate', async () => {
    const server = workspaceServer({ [MINI]: { display_name: 'Mini', runs: 16, tasks: 2, models: 2, harnesses: 2, source: { kind: 'recorded', via: 'runner' } } })
    const doc = server.add(MINI, 'Board', { pins: [], notes: [] })
    renderRig(`#/rig/ws:${doc.id}?w=${doc.id}`, { data: rigFixture(), fetchImpl: server.fetch })
    await waitFor(() => expect(getActive().status).toBe('ready'))
    const card = await waitFor(() => { const c = document.querySelector(`[data-el="board-card"][data-card-id="${DATA_ID}"]`); expect(c).toBeTruthy(); return c })
    expect(card.textContent).toContain('16 runs')
    expect(card.textContent).not.toMatch(/%/)
    expect(card.textContent).not.toMatch(/pass/i)
    // the screen reader words of the counts are plain plurals
    expect([...card.querySelectorAll('dt')].map((d) => d.textContent)).toEqual(['runs', 'tasks', 'models', 'harnesses'])
  })
})

describe('Analysis pages that quote an Analysis rate', () => {
  it('Trajectory features names and links the page of its per-task pass rate', () => {
    const f = rigFixture()
    f[`/results/${MINI}/patterns?harness=baseline`] = { n_runs: 8, n_pass: 5, n_fail: 3, alphabet: [], sequences: [],
      divergence: [{ task: 't1', runs: 4, diverge_at: 2, common_prefix: 'LR', distinct_sequences: 2, pass_rate: 0.75, branches: [['T', 3], ['W', 1]] }] }
    f[`/real/${MINI}/analysis`] = { error: 'none' }
    const { container } = renderRig(`#/rig/an:${MINI}:features`, { data: f })
    const o = el(container, 'divergence-rate-owner')
    expect(o, 'the line under the divergence table').toBeTruthy()
    expect(o.textContent).toContain('from Analysis › Judge & integrity')
    expect(o.querySelector('[data-spec]').getAttribute('data-spec')).toMatch(new RegExp(`^an:${MINI}:judge`))
  })
})
