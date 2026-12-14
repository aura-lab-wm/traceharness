// @vitest-environment jsdom
/* Build a harness: a run bar (model, dataset, task, key, Run) above the settings, and the settings in the
   order someone programs a harness, each saying what it decides. Tools are shown as a real model receives them. Every
   value here is invented. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig } from '../../../test/rig-testing'

afterEach(() => { resetRig(); waiting = []; jobs = [] })

const blank = [
  { type: 'prompt', text: 'Fix the issue, then call submit.' }, { type: 'tools', names: ['read_file', 'edit_file', 'submit'] },
  { type: 'policy', mode: 'strict' }, { type: 'context', window: 0, observation_chars: 6000 },
  { type: 'stop', max_steps: 12, max_total_tokens: 400000 }, { type: 'sampling', temperature: 0, max_tokens_per_call: 2048 },
  { type: 'listing', include: true },
]
const toolDefs = [
  { name: 'read_file', description: 'Read a file.', inputs: [{ name: 'path', type: 'string', required: true, description: '' }] },
  { name: 'edit_file', description: 'Replace text in a file.', inputs: [{ name: 'path', type: 'string', required: true, description: '' }, { name: 'old', type: 'string', required: true, description: '' }, { name: 'new', type: 'string', required: true, description: '' }] },
  { name: 'bash', description: 'Run a shell command.', inputs: [{ name: 'command', type: 'string', required: true, description: '' }] },
  { name: 'submit', description: 'Declare the task finished.', inputs: [{ name: 'summary', type: 'string', required: false, description: '' }] },
]
const variants = {
  read_lines: { read_file: { name: 'read_file', description: 'Read a file, or some of its lines.', inputs: [{ name: 'path', type: 'string', required: true, description: '' }, { name: 'start_line', type: 'integer', required: false, description: '' }, { name: 'end_line', type: 'integer', required: false, description: '' }] } },
  edit_unique: { edit_file: { name: 'edit_file', description: 'Replace text that appears exactly once.', inputs: toolDefs[1].inputs } },
}
const typeNumber = (node, value) => { fireEvent.change(node, { target: { value } }); fireEvent.blur(node) }
const json = (body) => ({ ok: true, status: 200, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => body })

let waiting = []
let jobs = []
const WAITING = { dir: 'built_abc', run_id: '20260101-000000-abc123', task_id: 'q02_cache', harness_id: 'built_abc', model: 'mock', step: 3,
  reason: ['before_tools: submit'], timeout_s: 900, on_timeout: 'abort', deadline_ts: Date.now() / 1000 + 600,
  pending: [{ index: 0, id: 'c1', name: 'submit', arguments: { summary: 'Done.' } }] }

function serve() {
  const posts = []
  const fetchImpl = vi.fn(async (url, opts = {}) => {
    const path = String(url)
    const body = opts.body ? JSON.parse(opts.body) : null
    if (body) posts.push([path.replace(/^.*\/api/, ''), body])
    if (path.endsWith('/blocks/palette')) return json({ tools: toolDefs.map((d) => d.name), tool_defs: toolDefs, tool_variants: variants, types: blank.map((b) => b.type), blank })
    if (path.endsWith('/blocks/catalog')) return json({ harnesses: [] })
    if (path.endsWith('/pause/config')) return json({ token_required: false })
    if (path.endsWith('/paused')) return json(waiting)
    if (path.endsWith('/api/jobs')) return json(jobs)
    if (path.endsWith('/blocks/compile')) return json({ ok: true, hash: 'abc', warnings: [], harness: { id: 'built_abc' } })
    if (path.endsWith('/blocks/run')) return json({ job: { id: 'j1', status: 'queued', out: 'built_abc' }, harness_id: 'built_abc', model: body.model, task: body.task, warnings: [] })
    return { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'not primed' }) }
  })
  return { fetchImpl, posts }
}
const data = { '/overview': { results: [], tasks: [{ id: 'q01_fix', title: 'Fix the parser', set: 'lab' }, { id: 'q02_cache', title: 'Clear the cache', set: 'lab' }] } }
const open = async (storage = { 'rig.machine.dataset': 'lab' }) => {
  const s = serve()
  renderRig('#/rig/blocks', { data, fetchImpl: s.fetchImpl, storage })
  await screen.findByRole('heading', { name: 'Build a harness' })
  await waitFor(() => expect(document.querySelector('[data-el="hb-tool-table"]')).toBeTruthy())
  return s
}

describe('Build a harness', () => {
  it('shows its settings in the order a harness is programmed, each saying what it decides, with nothing to reorder', async () => {
    await open()
    const titles = [...document.querySelectorAll('.rg-build-sec h2')].map((h) => h.textContent)
    expect(titles).toEqual(['Model call', 'Instructions', 'Tools', 'Permissions', 'Context and tool output', 'Loop and stop'])
    for (const sec of document.querySelectorAll('.rg-build-sec')) expect(sec.querySelector('.rg-build-head p').textContent.length).toBeGreaterThan(10)
    expect(screen.queryByRole('button', { name: /Move block/ })).toBeNull()
    expect(screen.queryByLabelText('Add a block')).toBeNull()
  })

  it('shows each tool as a real model gets it, and ticking one offers it', async () => {
    const { posts } = await open()
    const table = document.querySelector('[data-el="hb-tool-table"]')
    const edit = within(table).getByRole('row', { name: /edit_file/ })
    expect(edit.textContent).toContain('Replace text in a file.')
    expect(edit.textContent).toContain('old string')
    expect(within(table).getByRole('row', { name: /submit/ }).textContent).toContain('summary string, optional')
    act(() => { fireEvent.click(within(table).getByRole('checkbox', { name: 'Offer bash' })) })
    await waitFor(() => {
      const last = posts.filter(([p]) => p === '/blocks/compile').at(-1)[1]
      expect(last.blocks.find((b) => b.type === 'tools').names).toEqual(['read_file', 'edit_file', 'bash', 'submit'])
    })
  })

  it('two tool settings change what read_file and edit_file send, and go into the harness only when on', async () => {
    const { posts } = await open()
    const table = document.querySelector('[data-el="hb-tool-table"]')
    const row = (name) => within(table).getByRole('row', { name: new RegExp(name) }).textContent
    const tools = () => posts.filter(([p]) => p === '/blocks/compile').at(-1)[1].blocks.find((b) => b.type === 'tools')
    act(() => { fireEvent.click(screen.getByRole('checkbox', { name: 'Refuse an edit whose text appears more than once' })) })
    expect(row('edit_file')).toContain('Replace text that appears exactly once.')
    await waitFor(() => expect(tools().edit_match).toBe('unique'))
    act(() => { fireEvent.click(screen.getByRole('checkbox', { name: 'Let read_file read a range of lines' })) })
    expect(row('read_file')).toContain('start_line integer, optional')
    await waitFor(() => expect(tools().read_lines).toBe(true))
    act(() => { fireEvent.click(screen.getByRole('checkbox', { name: 'Refuse an edit whose text appears more than once' })) })
    act(() => { fireEvent.click(screen.getByRole('checkbox', { name: 'Let read_file read a range of lines' })) })
    expect(row('edit_file')).toContain('Replace text in a file.')
    await waitFor(() => expect(Object.keys(tools())).toEqual(['type', 'names']))
  })

  it('sets how many times a reply with no tool call is answered, in Loop and stop', async () => {
    const { posts } = await open()
    const retries = screen.getByRole('spinbutton', { name: 'Re-prompts when no tool is called' })
    expect(retries.value).toBe('0')
    act(() => { typeNumber(retries, '2') })
    await waitFor(() => expect(posts.filter(([p]) => p === '/blocks/compile').at(-1)[1].blocks.find((b) => b.type === 'stop').no_action_retries).toBe(2))
  })

  it('asks a person before the first edit or before an offered tool, and says what happens if nobody answers', async () => {
    const { posts } = await open()
    const policy = () => posts.filter(([p]) => p === '/blocks/compile').at(-1)[1].blocks.find((b) => b.type === 'policy')
    const ask = screen.getByRole('group', { name: 'Ask a person' })
    expect(within(ask).queryByRole('spinbutton')).toBeNull()
    // only the offered tools can be asked about
    expect(within(ask).getAllByRole('checkbox').map((c) => c.closest('label').textContent)).toEqual(['Before the first edit', 'Before read_file', 'Before edit_file', 'Before submit'])
    act(() => { fireEvent.click(within(ask).getByRole('checkbox', { name: 'Before the first edit' })) })
    await waitFor(() => expect(policy().pause).toEqual({ on_first_edit: true }))
    const minutes = within(ask).getByRole('spinbutton', { name: 'Minutes to wait for an answer' })
    expect(minutes.value).toBe('15')
    act(() => { fireEvent.click(within(ask).getByRole('checkbox', { name: 'Before edit_file' })) })
    act(() => { typeNumber(within(ask).getByRole('spinbutton', { name: 'Minutes to wait for an answer' }), '5') })
    act(() => { fireEvent.change(within(ask).getByRole('combobox', { name: 'If nobody answers' }), { target: { value: 'deny' } }) })
    await waitFor(() => expect(policy().pause).toEqual({ on_first_edit: true, before_tools: ['edit_file'], timeout_s: 300, on_timeout: 'deny' }))
    expect(within(ask).getByText(/waits under Run/).textContent).toContain('Approve, Deny, Edit args, Inject message or Abort run')
    act(() => { fireEvent.click(within(ask).getByRole('checkbox', { name: 'Before the first edit' })) })
    act(() => { fireEvent.click(within(ask).getByRole('checkbox', { name: 'Before edit_file' })) })
    await waitFor(() => expect(policy()).toEqual({ type: 'policy', mode: 'strict' }))
    expect(within(ask).queryByRole('spinbutton')).toBeNull()
  })

  it('shows a run of its own that waits for a person right under Run, ready to answer', async () => {
    await open()
    act(() => { fireEvent.change(screen.getByRole('combobox', { name: 'Task' }), { target: { value: 'q02_cache' } }) })
    waiting = [WAITING]
    jobs = [{ id: 'j1', status: 'running', running: [{ task: 'q02_cache' }], done: 0, total: 1 }]
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Run' })) })
    const panel = await screen.findByRole('button', { name: 'Approve' })
    const bar = document.querySelector('[data-el="harness-runbar"]')
    expect(bar.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(panel.closest('[data-el="paused-runs"]')).toBeTruthy()
    // the Run panel says what the job is doing now, not what it was when Run was pressed
    expect(await within(document.querySelector('[data-el="harness-job"]')).findByText('running')).toBeTruthy()
    // the run bar stays in view while the page scrolls, so it says so there too, with a way to the panel
    const said = await within(bar).findByText(/A run waits for your answer/)
    expect(within(said.parentElement).getByRole('button', { name: 'Show it' })).toBeTruthy()
  })

  it('says when a model takes no temperature', async () => {
    await open()
    const note = () => document.querySelector('[data-el="hb-model-note"]').textContent
    expect(note()).toContain('mock model ignores it')
    act(() => { fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), { target: { value: 'openai/gpt-5.6' } }) })
    expect(note()).toBe('openai/gpt-5.6 takes no temperature, so it is not sent.')
  })

  it('runs on a task of the chosen dataset, picked by its title, and waits for a dataset first', async () => {
    const { posts } = await open()
    const task = screen.getByRole('combobox', { name: 'Task' })
    expect([...task.options].map((o) => o.textContent)).toEqual(['Fix the parser', 'Clear the cache'])
    act(() => { fireEvent.change(task, { target: { value: 'q02_cache' } }) })
    const run = document.querySelector('[data-el="harness-run"]')
    await waitFor(() => expect(run.disabled).toBe(false))
    await act(async () => { fireEvent.click(run) })
    expect(posts.find(([p]) => p === '/blocks/run')[1].task).toBe('q02_cache')
    resetRig()
    await open({})
    expect(screen.queryByRole('combobox', { name: 'Task' })).toBeNull()
    expect(document.querySelector('[data-el="harness-run"]').disabled).toBe(true)
  })

  it('keeps the harness JSON in its own window', async () => {
    await open()
    expect(document.querySelector('[data-el="harness-json"]')).toBeNull()
    act(() => { fireEvent.click(document.querySelector('[data-el="harness-json-open"]')) })
    expect(document.querySelector('[data-el="harness-json"]').textContent).toContain('Block configuration')
  })
})
