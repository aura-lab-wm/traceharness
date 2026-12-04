// @vitest-environment jsdom
/* What is typed in the New workspace flow belongs to that flow, never to the workspace that happens to be open:
   it is not saved into it, and an old save that holds it does not fill the flow again. An import into a dataset
   that already holds every session says so in words. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../../../test/rig-testing'
import { workspaceServer } from '../../../../test/workspace-server'
import { flushWorkspace, resetWorkspaces } from '../../workspaces'

afterEach(() => { resetWorkspaces(); resetRig() })
const IMPORT = {
  '/import/sources': { sources: [{ name: 'codex', description: 'OpenAI Codex CLI rollout JSONL', patterns: ['rollout-*.jsonl'] }] },
  '/import/status': { status: 'idle', progress: null, error: null, result: null, history: [] },
}
const pathBox = () => screen.getByRole('textbox', { name: /Path to a session file or folder/ })

function inWorkspace(spec, state = {}, data = {}) {
  const srv = workspaceServer({ [MINI]: { runs: 16 } })
  const w = srv.add(MINI, 'Mini study', state)
  const fetchImpl = async (url, opts) => (String(url).includes('/workspaces') ? srv.fetch(url, opts)
    : { ok: false, status: 404, statusText: 'nf', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'nf' }) })
  const r = renderRig(`#/rig/${spec}?w=${w.id}`, { data: { ...rigFixture(), ...IMPORT, ...data }, fetchImpl })
  return { ...r, w, srv }
}

describe('the flow\'s typing stays out of the open workspace', () => {
  it('a path typed in the import door is not saved into the workspace in focus; the workspace\'s own state is', async () => {
    const { w, srv } = inWorkspace('new:import:file', { tab_state: [{ spec: `tasks:${MINI}`, key: 'q', value: 'kept' }] })
    await waitFor(() => expect(pathBox()).toBeTruthy())
    fireEvent.change(pathBox(), { target: { value: '/tmp/qwen-chat.jsonl' } })
    await act(async () => { await flushWorkspace() })
    const saved = srv.docs.get(w.id).state.tab_state
    expect(saved.filter((e) => e.spec === 'new')).toEqual([])
    expect(saved).toContainEqual({ spec: `tasks:${MINI}`, key: 'q', value: 'kept' })
  })

  it('a workspace saved with the flow\'s entries in it does not fill the flow with them', async () => {
    const leaked = [{ spec: 'new', key: 'imp.path', value: '/old/qwen-chat.jsonl' }, { spec: 'new', key: 'imp.dir', value: 'f3_seq_b_2' }]
    inWorkspace('new:import:file', { tab_state: leaked })
    await waitFor(() => expect(pathBox()).toBeTruthy())
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(pathBox().value).toBe('')
  })
})

describe('an import into a dataset that already holds the sessions says what happened', () => {
  const done = (imported, skipped) => ({ status: 'done', progress: null, error: null,
    result: { source: 'codex', results_dir: 'mock_ctl', imported, skipped, n_tasks: 1, tasks: ['t1'], harnesses: [], errors: [] }, history: [] })
  it('0 new runs: every session was already there', async () => {
    const { container } = inWorkspace('new:import:file', {}, { '/import/status': done(0, 20) })
    await waitFor(() => expect(container.querySelector('[data-el="import-result"]')).toBeTruthy())
    expect(container.querySelector('[data-el="import-verdict"]').textContent).toBe('0 new runs: all 20 were already in mock_ctl.')
  })
  it('some new, some already there', async () => {
    const { container } = inWorkspace('new:import:file', {}, { '/import/status': done(12, 8) })
    await waitFor(() => expect(container.querySelector('[data-el="import-result"]')).toBeTruthy())
    expect(container.querySelector('[data-el="import-verdict"]').textContent).toBe('12 new runs added to mock_ctl; 8 were already there.')
  })
  it('all new', async () => {
    const { container } = inWorkspace('new:import:file', {}, { '/import/status': done(5, 0) })
    await waitFor(() => expect(container.querySelector('[data-el="import-result"]')).toBeTruthy())
    expect(container.querySelector('[data-el="import-verdict"]').textContent).toBe('5 new runs in mock_ctl.')
  })
})
