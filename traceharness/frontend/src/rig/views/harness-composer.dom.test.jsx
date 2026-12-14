// @vitest-environment jsdom
// These are transport/interaction fixtures, not evidence of a deployed runner or model run.
import { createHash, webcrypto } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CARDS, RECOMMENDED_ID, VERIFY_NO, blocksFromAnswers } from './shallow-data'
import { nativeInventoryFixture, nativeResponseFixture, nativeRuntimeFixture } from '../../../test/native-prompts-fixture'
import { SHARED, LOCAL_APP } from '../../shared/index.js'
import { RigContext } from '../context'
import { requestPairing, takePairing } from '../native/ui/pairing-bus'

/* a number box takes what was typed when it is left (NumberField): type, then leave the box */
const typeNumber = (node, value) => { fireEvent.change(node, { target: { value } }); fireEvent.blur(node) }


const draftKey = (name) => SHARED.drafts.prefix_local + name
const json = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => data })
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r }); return { promise, resolve } }
const catalogCards = CARDS.map((row) => ({ ...row, hash: '123456789abc' }))
const readOnlyWarning = 'This prompt asks to edit files and run tests, and neither edit_file nor run_tests is mounted.'
let Composer, safeBlocks, runnerRequest
let calls, catalog, rows, handler, stored
const defaultCatalog = () => ({
  version: 1, runner: { available: true, message: 'Test transport fixture' },
  runtimes: [
    { id: 'traceharness', name: 'TraceHarness', kind: 'traceharness', available: true, prompt_mode: 'replace', model_ids: ['fixture/model-a', 'fixture/model-b'] },
    { id: 'native-claude-code', name: 'Claude Code', kind: 'native', available: true, version: 'fixture', prompt_mode: 'append', model_ids: ['fixture/model-a'] },
    { id: 'native-codex', name: 'Codex', kind: 'native', available: true, version: 'fixture', prompt_mode: 'append', model_ids: ['fixture/model-a'] },
  ],
  models: [{ id: 'fixture/model-a', name: 'Model A' }, { id: 'fixture/model-b', name: 'Model B' }],
  tasks: [{ id: 'fixture-task', title: 'Registered task fixture', repository: 'fixture/repository', revision: 'pinned-fixture', ready: true,
    runtime_ids: ['traceharness', 'native-claude-code', 'native-codex'],
    model_ids_by_runtime: { traceharness: ['fixture/model-a', 'fixture/model-b'], 'native-claude-code': ['fixture/model-a'], 'native-codex': ['fixture/model-a'] } }],
  credentials_available: true, execution_available: true,
})
function compiled(body) {
  const blocks = body.blocks || blocksFromAnswers(body.answers)
  const get = (type) => blocks.find((block) => block.type === type)
  return { ok: true, hash: RECOMMENDED_ID.slice(4), warnings: get('tools').names.includes('edit_file') ? [] : [readOnlyWarning],
    harness: { id: RECOMMENDED_ID, lane: 'minimal', prompt: get('prompt').text, tools: get('tools').names,
      policy: get('policy').mode, context_window: get('context').window, observation_chars: get('context').observation_chars,
      max_steps: get('stop').max_steps, max_total_tokens: get('stop').max_total_tokens,
      temperature: get('sampling').temperature, max_tokens_per_call: get('sampling').max_tokens_per_call,
      include_file_listing: get('listing').include } }
}
beforeAll(async () => {
  delete window.__TRACEHARNESS_DATA__
  ;(await import('../../environment')).applyRuntime({ capabilities: { 'run.container': { reason: 'ok' }, 'run.native': { reason: 'ok' }, 'run.experiments': { reason: 'ok' } } })
  Composer = (await import('./harness-composer')).HarnessComposer
  safeBlocks = (await import('./harness-composer-state')).safeBlocks
  runnerRequest = (await import('../../runner-api')).runnerRequest
})
beforeEach(() => {
  sessionStorage.clear(); localStorage.clear(); calls = []; rows = []; handler = null; stored = true; catalog = defaultCatalog()
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    const method = opts.method || 'GET'
    const body = opts.body ? JSON.parse(opts.body) : null
    const call = { url, ...opts, method, body }; calls.push(call)
    if (String(url).startsWith('/api/runner/')) {
      expect(opts.headers.get('content-type')).toBe('application/json')
      expect(opts.headers.has('x-traceharness-member-scope')).toBe(false)
      expect(opts.credentials).toBe('same-origin')
      expect(opts.mode).toBe('same-origin')
      expect(opts.redirect).toBe('error')
    }
    const custom = handler?.(call)
    if (custom !== undefined) return custom
    if (url === '/api/runner/catalog') return json(catalog)
    if (url === '/api/runner/jobs' && method === 'GET') return json({ jobs: [] })
    if (url === '/api/shallow/catalog') return json({ harnesses: catalogCards })
    if (url === '/api/shallow/harnesses' && method === 'GET') return json({ harnesses: rows, loaded: true, unconfirmed: [] })
    if (url === '/api/shallow/compile') return json(compiled(body))
    if (url === '/api/shallow/wizard') return json({ ...compiled(body), stored })
    if (url === '/api/shallow/harnesses' && method === 'POST') return json({ harness: { ...catalogCards.find((r) => r.id === body.id), prompt: body.prompt, hash: 'abcdef123456' }, stored })
    if (url === '/api/runner/preflight') return json({ ok: true, issues: [], manifest_sha256: 'a'.repeat(64), manifest: { configuration: body.configuration } })
    if (url === '/api/runner/credentials' && method === 'POST') return json({ credential_id: 'fixture-credential', expires_at: Math.floor(Date.now() / 1000) + 300 })
    if (url.startsWith('/api/runner/credentials/') && method === 'DELETE') return json({ revoked: true })
    if (url === '/api/runner/jobs' && method === 'POST') return json({ job: { id: 'fixture-job', status: 'needs_attention', issues: ['Fixture only; no executor was run.'] } })
    throw new Error('Unexpected request: ' + url)
  }))
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
function choose(label, option) {
  ensureSetup()
  const input = screen.getByRole('combobox', { name: label, exact: true })
  fireEvent.click(input)
  fireEvent.change(input, { target: { value: option } })
  fireEvent.click(screen.getByRole('option', { name: option, exact: true }))
}
async function catalogReady() {
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Model', exact: true }).getAttribute('aria-busy')).not.toBe('true'))
}
async function ready() {
  await catalogReady()
  choose('Model', 'Model A')
  choose('Task', 'Registered task fixture')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(false))
}
async function connect() {
  fireEvent.change(await screen.findByLabelText('OpenRouter API key'), { target: { value: 'fixture-secret-do-not-persist' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect OpenRouter' }))
  await screen.findByRole('button', { name: 'Disconnect OpenRouter' })
}
function switchHarness(value, carry = false) {
  ensureSetup()
  const toggle = screen.getByRole('checkbox', { name: 'Keep prompt when switching harnesses' })
  if (toggle.checked !== carry) fireEvent.click(toggle)
  const label = value === 'custom' ? 'Custom TraceHarness harness'
    : value.startsWith('fixed:') ? standIn(CARDS.find((card) => card.id === value.slice(6)).name)
      : value === 'native:native-claude-code' ? native('Claude Code') : native('Codex')
  choose('Harness', label)
  expect(screen.getByRole('combobox', { name: 'Harness', exact: true }).value).toBe(label)
  expect(screen.queryByRole('listbox', { name: 'Harness options', exact: true })).toBeNull()
}
function importFile(contents, name = 'configuration.json') {
  const file = new File([contents], name, { type: 'application/json' })
  Object.defineProperty(file, 'text', { value: () => Promise.resolve(contents) })
  fireEvent.change(screen.getByLabelText('Import configuration file'), { target: { files: [file] } })
}
// The page has one job per view: Export lives in Saved versions, so a download visits it and comes back.
const standIn = (name) => name + ' — TraceHarness copy'
const native = (name, connected = true) => name + ' — your installed app' + (connected ? '' : ' (not connected)')
const views = () => within(screen.getByRole('tablist', { name: 'Harnesses views' }))
function showView(name) { fireEvent.click(views().getByRole('tab', { name: new RegExp('^' + name) })) }
function ensureSetup() { if (views().getByRole('tab', { selected: true }).firstChild.textContent !== 'One run') showView('One run') }
async function currentJob() { showView('Runner jobs'); return screen.findByRole('region', { name: 'Current job' }) }
function captureDownload() {
  let blob
  vi.stubGlobal('URL', class extends URL { static createObjectURL(value) { blob = value; return 'blob:fixture' } static revokeObjectURL() {} })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  return async () => {
    const back = views().getByRole('tab', { selected: true }).firstChild.textContent
    showView('Saved versions')
    fireEvent.click(screen.getByRole('button', { name: 'Export configuration' }))
    showView(back)
    expect(blob).toBeTruthy()
    return await new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(blob) })
  }
}
const prompt = () => { ensureSetup(); return screen.getByRole('textbox', { name: 'Prompt', exact: true }) }

describe('native prompt profiles in the member composer', () => {
  function withInventory(execution = true) {
    let inventory = nativeInventoryFixture()
    catalog.runtimes[1] = nativeRuntimeFixture(inventory, execution)
    handler = (call) => call.url === '/api/runner/prompt-inventory/native-claude-code' ? json(nativeResponseFixture(inventory, execution)) : undefined
    return (next) => { inventory = next; catalog = { ...catalog, runtimes: catalog.runtimes.map((runtime) => runtime.id === 'native-claude-code' ? nativeRuntimeFixture(inventory, execution) : runtime) } }
  }
  async function nativeEditor() {
    await ready(); switchHarness('native:native-claude-code')
    await screen.findByRole('checkbox', { name: 'Use this native prompt profile for the run' })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use this native prompt profile for the run' }))
  }

  it('reviews an explicit v2 baseline with no overlay and invalidates it after a single prompt edit', async () => {
    withInventory(); render(<Composer />); await nativeEditor()
    expect(prompt().value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    const first = calls.findLast((call) => call.url === '/api/runner/preflight').body.configuration
    expect(first).toMatchObject({ version: 2, prompt: '', native_prompt_profile: { default_action: 'keep', overrides: [] } })
    await connect()
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(false)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select prompt First fixture prompt' }))
    fireEvent.click(screen.getByRole('button', { name: 'Disable selected prompts' }))
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    expect(screen.queryByText('Configuration verified')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    expect(calls.findLast((call) => call.url === '/api/runner/preflight').body.configuration.native_prompt_profile.overrides).toMatchObject([{ block_id: 'first', action: 'disable' }])
    expect(first.native_prompt_profile.overrides).toEqual([])
    expect(calls.filter((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toHaveLength(0)
  })

  it('blocks unverified profile execution while keeping the ordinary v1 instruction workflow separate', async () => {
    withInventory(false); render(<Composer />); await nativeEditor()
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(screen.getByText('Native prompt execution is unverified.')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use this native prompt profile for the run' }))
    fireEvent.change(prompt(), { target: { value: 'Ordinary additional instructions.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    const configuration = calls.findLast((call) => call.url === '/api/runner/preflight').body.configuration
    expect(configuration.version).toBe(1)
    expect(configuration).not.toHaveProperty('native_prompt_profile')
  })

  it('preserves a stale profile after inventory refresh and refuses its previously reviewed run', async () => {
    const changeInventory = withInventory(); render(<Composer />); await nativeEditor()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    const next = nativeInventoryFixture(); next.inventory_sha256 = 'f'.repeat(64); changeInventory(next)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh inventory' }))
    await screen.findAllByText(/belongs to a different runtime or inventory revision/)
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(screen.queryByText('Configuration verified')).toBeNull()
    expect(JSON.parse(sessionStorage.getItem(draftKey('composer'))).native_prompt_drafts['native-claude-code'].profile.inventory_sha256).toBe('c'.repeat(64))
  })

  it('exports, restores and checkpoints exact native profiles without copying baseline bodies', async () => {
    withInventory(); render(<Composer />); await nativeEditor()
    const download = captureDownload()
    fireEvent.click(screen.getByRole('button', { name: 'Keep only selected prompts' }))
    const noneIncluded = JSON.parse(await download())
    expect(noneIncluded.native_prompt_profile).toMatchObject({ default_action: 'disable', overrides: [] })
    expect(JSON.stringify(noneIncluded)).not.toContain('First exact baseline')
    showView('Saved versions')
    fireEvent.change(screen.getByRole('textbox', { name: 'Checkpoint name', exact: true }), { target: { value: 'Native none included' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint', exact: true }))
    await screen.findByRole('heading', { name: 'Native none included', exact: true })
    showView('One run')
    fireEvent.change(screen.getByLabelText('Action scope'), { target: { value: 'all' } })
    fireEvent.click(screen.getByRole('button', { name: 'Restore all patchable prompts' }))
    showView('Saved versions')
    fireEvent.click(screen.getByRole('button', { name: 'Restore checkpoint Native none included', exact: true }))
    showView('One run')
    await waitFor(() => expect(screen.getByLabelText('Prompt inclusion counts').textContent).toContain('0 / 3'))
    expect(JSON.parse(await download())).toEqual(noneIncluded)
    switchHarness('custom')
    importFile(JSON.stringify(noneIncluded))
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Use this native prompt profile for the run' }).checked).toBe(true))
    expect(JSON.parse(await download())).toEqual(noneIncluded)
    expect(sessionStorage.getItem(draftKey('composer'))).not.toContain('First exact baseline')
    expect(calls.filter((call) => call.url.startsWith('/api/runner/') && call.method !== 'GET')).toHaveLength(0)
  })
})

function addPartialTask() {
  catalog.tasks.push({ ...catalog.tasks[0], id: 'fixture-task-partial', title: 'Partial task fixture',
    model_ids_by_runtime: { traceharness: ['fixture/model-b'], 'native-claude-code': [], 'native-codex': ['fixture/model-a'] } })
}

describe('exact compatibility in the member composer', () => {
  it('filters models by task and preserves an incompatible draft until an explicit supported choice', async () => {
    addPartialTask()
    render(<Composer />); await ready()
    const originalPrompt = prompt().value
    choose('Task', 'Partial task fixture')
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model A')
    expect(prompt().value).toBe(originalPrompt)
    expect(screen.getByText('The selected model is not verified for this task and runtime. Choose a supported model.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('combobox', { name: 'Model', exact: true }))
    expect(screen.getByRole('option', { name: 'Model A', exact: true }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('option', { name: 'Model B', exact: true }).getAttribute('aria-disabled')).not.toBe('true')
    fireEvent.click(screen.getByRole('option', { name: 'Model B', exact: true }))
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    const request = calls.findLast((call) => call.url === '/api/runner/preflight')
    expect(request.body.configuration).toMatchObject({ task_id: 'fixture-task-partial', model_id: 'fixture/model-b', runtime_id: 'traceharness' })
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })

  it('exposes new tasks with unverified Claude pairings without choosing a fallback', async () => {
    addPartialTask()
    render(<Composer />); await ready()
    choose('Task', 'Partial task fixture')
    switchHarness('native:native-claude-code', true)
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('Partial task fixture')
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model A')
    expect(screen.getByText('This task has no verified model for the selected runtime. Choose another task or harness.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('combobox', { name: 'Task', exact: true }))
    expect(screen.getByRole('option', { name: 'Partial task fixture', exact: true }).textContent).toContain('Not verified for this runtime')
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Task', exact: true }), { key: 'Escape' })
    switchHarness('native:native-codex', true)
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('Partial task fixture')
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model A')
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(false)
    expect(calls.some((call) => call.url === '/api/runner/preflight')).toBe(false)
  })

  it('requires exact task maps even when a legacy runtime union lists the model', async () => {
    delete catalog.tasks[0].model_ids_by_runtime
    render(<Composer />); await catalogReady()
    choose('Model', 'Model A'); choose('Task', 'Registered task fixture')
    expect(screen.getByText('Task-specific model compatibility has not been reported. Refresh the runner before running.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(calls.some((call) => call.url === '/api/runner/preflight')).toBe(false)
  })

  it('invalidates a reviewed run after refresh and keeps a removed model pairing visible', async () => {
    render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    const originalPrompt = prompt().value
    catalog = structuredClone(catalog)
    catalog.tasks[0].model_ids_by_runtime.traceharness = ['fixture/model-b']
    fireEvent.click(screen.getByRole('button', { name: 'Refresh runner' }))
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    await catalogReady()
    expect(screen.queryByText('Configuration verified')).toBeNull()
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model A')
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('Registered task fixture')
    expect(prompt().value).toBe(originalPrompt)
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    choose('Model', 'Model B')
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(false)
    expect(calls.filter((call) => call.url === '/api/runner/preflight')).toHaveLength(2)
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })

  it('retains a task removed during refresh as an unavailable draft and refuses the old review', async () => {
    addPartialTask()
    render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    catalog = structuredClone(catalog)
    catalog.tasks = catalog.tasks.filter((task) => task.id !== 'fixture-task')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh runner' })); await catalogReady()
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('fixture-task')
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model A')
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })

  it('rejects an in-flight old review even when refreshed IDs stay unchanged', async () => {
    const pending = deferred()
    handler = (call) => call.url === '/api/runner/preflight' ? pending.promise : undefined
    render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    catalog = structuredClone(catalog)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh runner' })); await catalogReady()
    await act(async () => pending.resolve(json({ ok: true, issues: [], manifest_sha256: 'f'.repeat(64) })))
    expect(screen.queryByText('Configuration verified')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(false)
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })
})

describe('the unified member Harnesses composer', () => {
  it('applies unfiltered harness choices to the exported configuration', async () => {
    const download = captureDownload()
    render(<Composer />); await ready()
    const input = screen.getByRole('combobox', { name: 'Harness', exact: true })
    const choices = [
      [standIn('Claude Code'), 'traceharness', { id: 'claude', lane: 'fixed' }],
      [native('Claude Code'), 'native-claude-code', {}],
      [native('Codex'), 'native-codex', {}],
      ['Custom TraceHarness harness', 'traceharness', { lane: 'minimal' }],
    ]
    for (const [label, runtime, harness] of choices) {
      fireEvent.click(input)
      const list = screen.getByRole('listbox', { name: 'Harness options', exact: true })
      expect(input.value).toBe('')
      for (const [name] of choices) expect(within(list).getByRole('option', { name, exact: true })).toBeTruthy()
      // Direct DOM activation covers unfiltered state wiring, not browser clipping or hit testing.
      fireEvent.click(within(list).getByRole('option', { name: label, exact: true }))
      expect(input.value).toBe(label)
      expect(screen.queryByRole('listbox', { name: 'Harness options', exact: true })).toBeNull()
      const configuration = JSON.parse(await download())
      expect(configuration.runtime_id).toBe(runtime)
      if (runtime === 'traceharness') expect(configuration.harness).toMatchObject(harness)
      else expect(configuration.harness).toEqual({})
      expect(configuration.model_id).toBe('fixture/model-a')
      expect(configuration.task_id).toBe('fixture-task')
    }
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })

  it('Refresh runs and Refresh runner say they asked again and what came back', async () => {
    render(<Composer />)
    await catalogReady()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh runner' }))
    await waitFor(() => expect(document.querySelector('[data-el="runner-refresh-note"]').textContent).toBe('Refreshed · runner connected · nothing changed · just now'))
    showView('Runner jobs')
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh runs' }))
    await waitFor(() => expect(document.querySelector('[data-el="runs-refresh-note"]').textContent).toBe('Refreshed · 0 runs · nothing changed · just now'))
    handler = (call) => (call.url === '/api/runner/jobs' && call.method === 'GET' ? json({ jobs: [{ id: 'fixture-job-1', status: 'succeeded', created_at: 1 }] }) : undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Refresh runs' }))
    await waitFor(() => expect(document.querySelector('[data-el="runs-refresh-note"]').textContent).toBe('Refreshed · 1 run · just now'))
  })

  it('an installed app that is not connected says why and how to connect it, in the option itself', async () => {
    const why = 'Native runtimes need the local runner. Run traceharness runner setup (Docker required).'
    // the gateway's shape for runtimes it cannot run (see 'keeps public models selectable…' below)
    catalog = { ...catalog, runner: { available: false, message: 'No execution service is connected.' }, tasks: [], credentials_available: false, execution_available: false,
      runtimes: [
        { id: 'traceharness', name: 'TraceHarness engine', kind: 'traceharness', prompt_mode: 'replace', reason: 'No execution service is connected.' },
        { id: 'native-claude-code', name: 'Claude Code', kind: 'native', prompt_mode: 'append', reason: 'No container runtime is connected.' },
        { id: 'native-codex', name: 'Codex', kind: 'native', prompt_mode: 'append', reason: why },
      ].map((runtime) => ({ ...runtime, available: false, version: null, image_digest: null, supports_advanced: false })) }
    render(<Composer />)
    await catalogReady()
    fireEvent.click(screen.getByRole('combobox', { name: 'Harness', exact: true }))
    const codex = screen.getByRole('option', { name: native('Codex', false), exact: true })
    expect(codex.textContent).toContain(why + ' Choosing it drafts its prompt; it runs once connected.')
    expect(codex.textContent).toContain('Unavailable')
    const claude = screen.getByRole('option', { name: native('Claude Code', false), exact: true })
    expect(claude.textContent).toContain('No container runtime is connected. To connect it, run traceharness runner setup (Docker required), then Refresh runner.')
  })

  it('shows a truthful disconnected state, six stand-ins and no credential input or fake tasks', async () => {
    catalog = { ...defaultCatalog(), runner: { available: false, message: 'No runner configured.' }, runtimes: [], models: [], tasks: [], credentials_available: false, execution_available: false }
    render(<Composer />)
    await screen.findByText('Runner not connected')
    expect(screen.getAllByRole('textbox', { name: 'Prompt', exact: true })).toHaveLength(1)
    fireEvent.click(screen.getByRole('combobox', { name: 'Harness', exact: true }))
    for (const card of CARDS) expect(screen.getByRole('option', { name: standIn(card.name), exact: true })).toBeTruthy()
    expect(screen.getByRole('option', { name: native('Claude Code', false), exact: true }).textContent).toContain('Unavailable')
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Harness', exact: true }), { key: 'Escape' })
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).placeholder).toBe('No runnable task packages connected')
    expect(screen.queryByLabelText('OpenRouter API key')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    // Saved experiments are read-only history, asked for even without a runner; nothing else is.
    expect(calls.filter((c) => c.url.startsWith('/api/runner/')).map((c) => c.url).filter((url) => url !== '/api/runner/experiments')).toEqual(['/api/runner/catalog'])
  })

  it('preserves selections and distinct prompt drafts across presets and native engines', async () => {
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'My custom prompt.' } })
    switchHarness('fixed:claude', true)
    expect(prompt().value).toBe('My custom prompt.')
    expect(screen.getByText('TraceHarness runs its own copy of this agent’s tools and prompt, not the installed app.')).toBeTruthy()
    expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toContain('250000 bytes')
    switchHarness('native:native-claude-code', true)
    expect(screen.getByRole('spinbutton', { name: 'Model request cap' })).toBeTruthy()
    expect(screen.queryByRole('spinbutton', { name: 'Step limit' })).toBeNull()
    fireEvent.change(prompt(), { target: { value: 'Native Claude instructions.' } })
    expect(screen.queryByRole('button', { name: 'Save harness' })).toBeNull()
    switchHarness('native:native-codex')
    expect(prompt().value).toBe('')
    fireEvent.change(prompt(), { target: { value: 'Native Codex instructions.' } })
    switchHarness('native:native-claude-code')
    expect(prompt().value).toBe('Native Claude instructions.')
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model A')
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('Registered task fixture')
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    const configuration = calls.findLast((c) => c.url === '/api/runner/preflight').body.configuration
    expect(configuration.harness).toEqual({})
    expect(configuration.prompt_mode).toBe('append')
    switchHarness('custom')
    expect(prompt().value).toBe('My custom prompt.')
    switchHarness('fixed:claude')
    expect(prompt().value).toBe('My custom prompt.')
  })

  it('retains fixed saved-prompt CAS and only clears its draft after confirmed storage', async () => {
    rows = [{ ...catalogCards[0], prompt: 'Saved version.', hash: '777777777777' }]
    render(<Composer args={['fixed', 'claude']} />)
    await waitFor(() => expect(prompt().value).toBe('Saved version.'))
    fireEvent.change(prompt(), { target: { value: 'Edited account prompt.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save harness' }))
    await screen.findByText(/Harness saved to this computer/)
    expect(calls.find((c) => c.url === '/api/shallow/harnesses' && c.method === 'POST').body).toEqual({ id: 'claude', prompt: 'Edited account prompt.', if_hash: '777777777777' })
    expect(JSON.parse(sessionStorage.getItem(draftKey('fixed'))).claude).toBeUndefined()
    expect(calls.some((c) => c.url === '/api/runner/jobs' && c.method === 'POST')).toBe(false)
  })

  it('keeps the prompt and CAS baseline after an unconfirmed save and conflict', async () => {
    stored = false
    render(<Composer args={['fixed', 'codex']} />)
    await waitFor(() => expect(prompt().disabled).toBe(false))
    fireEvent.change(prompt(), { target: { value: 'Keep this draft.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save harness' }))
    await screen.findByText(/This computer did not confirm this save/)
    expect(JSON.parse(sessionStorage.getItem(draftKey('fixed'))).codex.prompt).toBe('Keep this draft.')
    expect(calls.find((c) => c.url === '/api/shallow/harnesses' && c.method === 'POST').body.if_absent).toBe(true)
    handler = (call) => call.url === '/api/shallow/harnesses' && call.method === 'POST' ? json({ detail: 'This prompt changed on this computer.' }, 409) : undefined
    fireEvent.click(screen.getByRole('button', { name: 'Save harness' }))
    await screen.findByText('This prompt changed on this computer.')
    expect(prompt().value).toBe('Keep this draft.')
    expect(screen.queryByText(/Harness saved to this computer/)).toBeNull()
  })

  it('shares prompt and warnings between guidance and advanced settings, with explicit reset', async () => {
    render(<Composer args={['guided']} />)
    fireEvent.change(prompt(), { target: { value: 'My specific repository instructions.' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Read only.', exact: true }))
    await screen.findByText(readOnlyWarning)
    expect(prompt().value).toBe('My specific repository instructions.')
    fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }))
    expect(screen.getByRole('checkbox', { name: 'Offer edit_file' }).checked).toBe(false)
    expect(prompt().value).toBe('My specific repository instructions.')
    fireEvent.click(screen.getByRole('button', { name: 'Guide me' }))
    expect(screen.getByRole('radio', { name: 'Read only.', exact: true }).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Reset to Wizard Answers' }))
    expect(prompt().value).toBe(blocksFromAnswers().find((b) => b.type === 'prompt').text)
    expect(calls.some((c) => c.url === '/api/runner/jobs' && c.method === 'POST')).toBe(false)
  })

  it('does not allow an old preflight response to authorize changed instructions', async () => {
    const pending = deferred()
    handler = (call) => call.url === '/api/runner/preflight' ? pending.promise : undefined
    render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    fireEvent.change(prompt(), { target: { value: 'Changed while validation was in flight.' } })
    await act(async () => pending.resolve(json({ ok: true, issues: [], manifest_sha256: 'f'.repeat(64) })))
    expect(screen.queryByText('Configuration verified')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    expect(calls.some((c) => c.url === '/api/runner/jobs' && c.method === 'POST')).toBe(false)
  })

  it('keeps key and handle out of storage, URL, exports and configuration requests', async () => {
    let blob
    vi.stubGlobal('URL', class extends URL { static createObjectURL(value) { blob = value; return 'blob:fixture' } static revokeObjectURL() {} })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    showView('Saved versions')
    fireEvent.click(screen.getByRole('button', { name: 'Export configuration' }))
    showView('One run')
    const exported = await new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(blob) })
    for (const text of [exported, JSON.stringify(sessionStorage), JSON.stringify(localStorage), location.href]) {
      expect(text).not.toContain('fixture-secret-do-not-persist')
      expect(text).not.toContain('fixture-credential')
    }
    expect(JSON.stringify(calls.find((c) => c.url === '/api/runner/preflight').body)).not.toContain('fixture-credential')
    expect(JSON.stringify(calls.filter((c) => c.url.startsWith('/api/shallow/')))).not.toContain('fixture-secret-do-not-persist')
    expect(screen.queryByLabelText('OpenRouter API key')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect OpenRouter' }))
    await waitFor(() => expect(calls.some((c) => c.url === '/api/runner/credentials/fixture-credential' && c.method === 'DELETE')).toBe(true))
  })

  it('revokes a credential that arrives after Clear key instead of reconnecting it', async () => {
    const pending = deferred()
    handler = (call) => call.url === '/api/runner/credentials' ? pending.promise : undefined
    render(<Composer />)
    fireEvent.change(await screen.findByLabelText('OpenRouter API key'), { target: { value: 'fixture-secret-do-not-persist' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect OpenRouter' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear key' }))
    await act(async () => pending.resolve(json({ credential_id: 'late-credential', expires_at: Math.floor(Date.now() / 1000) + 300 })))
    expect(screen.queryByRole('button', { name: 'Disconnect OpenRouter' })).toBeNull()
    expect(screen.getByLabelText('OpenRouter API key').value).toBe('')
    expect(calls.some((c) => c.url === '/api/runner/credentials/late-credential' && c.method === 'DELETE')).toBe(true)
  })

  it('reuses the same idempotency key after an uncertain launch and never launches automatically', async () => {
    let attempts = 0
    handler = (call) => call.url === '/api/runner/jobs' && call.method === 'POST' && attempts++ === 0 ? Promise.reject(new Error('Connection ended; outcome unconfirmed.')) : undefined
    render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    expect(calls.some((c) => c.url === '/api/runner/jobs' && c.method === 'POST')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true }))
    await screen.findByText('Connection ended; outcome unconfirmed.')
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true }))
    // the run's status shows beside the Run button, with the way to its details
    // (named in words: harness · model · task; its job ID one click away in its details)
    await waitFor(() => expect(document.querySelector('[data-el="run-started"] p').textContent).toBe('Run Custom TraceHarness harness · Model A · Registered task fixture: needs attention. Follow it in Runner jobs'))
    expect(document.querySelector('[data-el="run-started"] details').textContent).toContain('fixture-job')
    await currentJob()
    const submitted = calls.filter((c) => c.url === '/api/runner/jobs' && c.method === 'POST')
    expect(submitted).toHaveLength(2)
    expect(submitted[0].body.idempotency_key).toBe(submitted[1].body.idempotency_key)
    expect(submitted[0].body.manifest_sha256).toBe('a'.repeat(64))
    expect(within(screen.getByRole('region', { name: 'Current job' })).getByText('needs attention')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Cancel run' })).toBeNull()
    showView('One run')
    fireEvent.click(screen.getByRole('button', { name: 'Run again' }))
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/runner/jobs' && c.method === 'POST')).toHaveLength(3))
    expect(calls.filter((c) => c.url === '/api/runner/jobs' && c.method === 'POST')[2].body.idempotency_key).not.toBe(submitted[1].body.idempotency_key)
  })

  it('does not claim compatibility from a public model catalog alone', async () => {
    delete catalog.runtimes[0].model_ids
    delete catalog.tasks[0].model_ids_by_runtime
    render(<Composer />)
    await catalogReady()
    choose('Model', 'Model A')
    choose('Task', 'Registered task fixture')
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(screen.getByText('The selected model is not verified for this runtime. Choose a supported model.')).toBeTruthy()
    expect(calls.some((c) => c.url === '/api/runner/preflight')).toBe(false)
  })

  it('shows task grade separately from successful execution status', async () => {
    handler = (call) => call.url === '/api/runner/jobs' && call.method === 'POST' ? json({ job: { id: 'fixture-graded-job', status: 'succeeded', grade: 'failed', issues: [] } }) : undefined
    const { container } = render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true }))
    await currentJob()
    expect(within(screen.getByRole('region', { name: 'Current job' })).getByText('succeeded')).toBeTruthy()
    expect(container.querySelector('[data-el="runner-job-grade"]').textContent).toBe('Task grade: Failed')
    expect(screen.getByText('Execution completed. The task grade is reported separately below.')).toBeTruthy()
  })

  it('binds admission to the reviewed manifest and requires a new review after a 409', async () => {
    let changed = false
    handler = (call) => {
      if (call.url === '/api/runner/jobs' && call.method === 'POST' && !changed) { changed = true; return json({ error: 'The runtime or task changed after review.' }, 409) }
      if (call.url === '/api/runner/preflight' && changed) return json({ ok: true, issues: [], manifest_sha256: 'b'.repeat(64) })
      return undefined
    }
    render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true }))
    await screen.findByText('The runtime or task changed after review. Review the run again before launching.')
    expect(screen.queryByText('Configuration verified')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true }))
    await currentJob()
    const submitted = calls.filter((call) => call.url === '/api/runner/jobs' && call.method === 'POST')
    expect(submitted.map((call) => call.body.manifest_sha256)).toEqual(['a'.repeat(64), 'b'.repeat(64)])
    expect(submitted[0].body.idempotency_key).not.toBe(submitted[1].body.idempotency_key)
  })

  it('keeps cleared run limits visible and prevents review until corrected', async () => {
    render(<Composer />); await ready()
    typeNumber(screen.getByRole('spinbutton', { name: 'Time limit (seconds)' }), '')
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(JSON.parse(sessionStorage.getItem(draftKey('composer'))).limits.wall_time_seconds).toBe('')
    cleanup(); render(<Composer />)
    expect(screen.getByRole('spinbutton', { name: 'Time limit (seconds)' }).value).toBe('')
  })

  it('restores drafts from legacy advanced settings and rejects malformed persisted block data', () => {
    const blocks = blocksFromAnswers()
    blocks[0].text = 'Legacy unsaved prompt.'
    sessionStorage.setItem(draftKey('customize-draft'), JSON.stringify(blocks))
    sessionStorage.setItem(draftKey('composer'), JSON.stringify({ blocks: blocks.map((b) => b.type === 'tools' ? { ...b, names: {} } : b), api_key: 'must-not-copy', credential_id: 'must-not-copy' }))
    render(<Composer />)
    expect(prompt().value).toBe('Legacy unsaved prompt.')
    expect(sessionStorage.getItem(draftKey('composer'))).not.toContain('must-not-copy')
    expect(safeBlocks([...blocks.slice(1), blocks[1]])).toBeNull()
    expect(safeBlocks(blocks.map((b) => ({ ...b, api_key: 'must-not-copy' })))).toEqual(blocks)
  })

  it('sanitizes credential transport failures and rejects unsupported endpoint overrides', async () => {
    handler = (call) => call.url === '/api/runner/credentials' ? Promise.reject(new Error('fixture-secret-do-not-persist')) : undefined
    await expect(runnerRequest('/credentials', { method: 'POST', body: { api_key: 'fixture-secret-do-not-persist' } })).rejects.toThrow('The key connection could not be confirmed.')
    await expect(runnerRequest('/catalog?runner=https://hostile.invalid')).rejects.toThrow('not supported')
    expect(calls).toHaveLength(1)
  })

  it('fails closed for malformed runtime metadata and does not render returned objects as UI', async () => {
    catalog.runtimes[0].name = { unexpected: 'object' }
    render(<Composer />)
    await screen.findByText('The runner catalog is incomplete. Execution remains unavailable.')
    expect(screen.queryByLabelText('OpenRouter API key')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
  })

  it('does not collect a key from an inconsistent disconnected catalog', async () => {
    catalog.runner.available = false
    render(<Composer />)
    await screen.findByText('Runner not connected')
    expect(screen.queryByLabelText('OpenRouter API key')).toBeNull()
  })

  it('keeps public models selectable with the gateway unavailable-runtime null metadata', async () => {
    // Match auth/worker/src/runner.js unavailableCatalog(), including its nullable
    // version/image metadata and deliberately absent compatibility registrations.
    const reason = 'No execution service is connected.'
    catalog = {
      version: 1, runner: { available: false, message: reason },
      runtimes: [
        { id: 'traceharness', name: 'TraceHarness engine', kind: 'traceharness', prompt_mode: 'replace', supports_advanced: true },
        { id: 'native-claude-code', name: 'Claude Code', kind: 'native', prompt_mode: 'append', supports_advanced: false },
        { id: 'native-codex', name: 'Codex CLI', kind: 'native', prompt_mode: 'append', supports_advanced: false },
      ].map((runtime) => ({ ...runtime, available: false, reason, version: null, image_digest: null })),
      models: defaultCatalog().models, tasks: [], credentials_available: false, execution_available: false,
      model_catalog: { source: 'OpenRouter', status: 'current', fetched_at: 1794330000000 },
    }
    render(<Composer />)
    await catalogReady()
    fireEvent.click(screen.getByRole('combobox', { name: 'Model', exact: true }))
    expect(screen.getByRole('option', { name: 'Model A', exact: true })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Model B', exact: true })).toBeTruthy()
    expect(screen.queryByText('The runner catalog is incomplete. Execution remains unavailable.')).toBeNull()
    fireEvent.click(screen.getByRole('option', { name: 'Model A', exact: true }))
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model A')
    expect(screen.getByText('Runner not connected')).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).placeholder).toBe('No runnable task packages connected')
    expect(screen.queryByLabelText('OpenRouter API key')).toBeNull()
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    expect(calls.filter((call) => call.url.startsWith('/api/runner/')).map((call) => call.url).filter((url) => url !== '/api/runner/experiments')).toEqual(['/api/runner/catalog'])
  })

  it.each([
    { available: true, version: null },
    { available: false, version: 12 },
    { available: false, version: { unexpected: 'version' } },
  ])('still rejects invalid runtime version metadata: %j', async (runtime) => {
    Object.assign(catalog.runtimes[0], runtime)
    render(<Composer />)
    await screen.findByText('The runner catalog is incomplete. Execution remains unavailable.')
    expect(screen.queryByRole('option', { name: 'Model A' })).toBeNull()
    expect(screen.queryByLabelText('OpenRouter API key')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
  })

  it('imports the exported configuration as an editable draft and can undo without persistence or execution', async () => {
    const download = captureDownload()
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Portable instructions with Unicode: λ 🧪.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }))
    typeNumber(screen.getByRole('spinbutton', { name: 'Temperature' }), '0.7')
    const exported = await download()
    fireEvent.change(prompt(), { target: { value: 'Keep this newer working draft.' } })
    importFile(exported)
    await waitFor(() => expect(prompt().value).toBe('Portable instructions with Unicode: λ 🧪.'))
    expect(screen.getByRole('spinbutton', { name: 'Temperature' }).value).toBe('0.7')
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model A')
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('Registered task fixture')
    showView('Saved versions')
    fireEvent.click(screen.getByRole('button', { name: 'Undo configuration change' }))
    expect(prompt().value).toBe('Keep this newer working draft.')
    expect(calls.filter((call) => call.url.startsWith('/api/runner/') && call.method !== 'GET')).toHaveLength(0)
    expect(calls.filter((call) => ['/api/shallow/wizard', '/api/shallow/harnesses'].includes(call.url) && call.method === 'POST')).toHaveLength(0)
  })

  it('blocks reviewed execution while an import is reading and requires fresh review after it resolves', async () => {
    const download = captureDownload()
    const pending = deferred()
    render(<Composer />); await ready(); await connect()
    const imported = JSON.parse(await download())
    imported.prompt = 'Imported instructions must receive a fresh review.'
    imported.harness.blocks.find((block) => block.type === 'prompt').text = imported.prompt
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(false)
    const file = new File(['pending'], 'configuration.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: () => pending.promise })
    fireEvent.change(screen.getByLabelText('Import configuration file'), { target: { files: [file] } })
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(prompt().disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    expect(calls.filter((call) => call.url === '/api/runner/preflight')).toHaveLength(1)
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
    await act(async () => pending.resolve(JSON.stringify(imported)))
    await waitFor(() => expect(prompt().value).toBe(imported.prompt))
    expect(screen.queryByText('Configuration verified')).toBeNull()
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    expect(calls.filter((call) => call.url === '/api/runner/preflight')).toHaveLength(2)
    expect(calls.findLast((call) => call.url === '/api/runner/preflight').body.configuration.prompt).toBe(imported.prompt)
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })

  it('keeps incompatible tasks inspectable but blocks review until their registered runtime is selected', async () => {
    catalog.tasks[0].runtime_ids = ['native-codex']
    catalog.tasks[0].model_ids_by_runtime = { 'native-codex': ['fixture/model-a'] }
    render(<Composer />); await catalogReady()
    choose('Model', 'Model A')
    choose('Task', 'Registered task fixture')
    expect(screen.getByText('This task is not registered for the selected runtime. Choose a supported task or harness.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(calls.some((call) => call.url === '/api/runner/preflight')).toBe(false)
    switchHarness('native:native-codex', true)
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('Registered task fixture')
    expect(screen.queryByText('This task is not registered for the selected runtime. Choose a supported task or harness.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(false)
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })

  it('rejects credential-bearing or malformed imports without changing the current draft', async () => {
    const download = captureDownload()
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Retain this draft.' } })
    const config = JSON.parse(await download())
    importFile(JSON.stringify({ ...config, api_key: 'fixture-secret-do-not-persist' }))
    await screen.findByText('Remove credential fields before importing or exporting configuration.')
    expect(prompt().value).toBe('Retain this draft.')
    expect(JSON.stringify(sessionStorage)).not.toContain('fixture-secret-do-not-persist')
    expect(JSON.stringify(calls)).not.toContain('fixture-secret-do-not-persist')
    importFile('{not valid json}')
    await screen.findByText('This file is not valid JSON. Choose a TraceHarness configuration export.')
    expect(prompt().value).toBe('Retain this draft.')
    expect(calls.filter((call) => call.url.startsWith('/api/runner/') && call.method !== 'GET')).toHaveLength(0)
  })

  it('forks a fixed preset for complete editing while preserving the preset and previous custom draft through undo', async () => {
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Original custom working draft.' } })
    switchHarness('fixed:codex')
    fireEvent.change(prompt(), { target: { value: 'Edited Codex stand-in draft.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Customize tools and limits' }))
    expect(screen.getByRole('combobox', { name: 'Harness', exact: true }).value).toBe('Custom TraceHarness harness')
    expect(prompt().value).toBe('Edited Codex stand-in draft.')
    for (const name of CARDS.find((card) => card.id === 'codex').tools) expect(screen.getByRole('checkbox', { name: `Offer ${name}`, exact: true }).checked).toBe(true)
    typeNumber(screen.getByRole('spinbutton', { name: 'Step limit' }), '31')
    fireEvent.click(screen.getByRole('button', { name: 'Undo configuration change' }))
    expect(screen.getByRole('combobox', { name: 'Harness', exact: true }).value).toBe(standIn('Codex'))
    expect(prompt().value).toBe('Edited Codex stand-in draft.')
    switchHarness('custom')
    expect(prompt().value).toBe('Original custom working draft.')
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })

  it('preserves unrelated advanced sampling values when a guided tools answer changes', async () => {
    render(<Composer />); await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }))
    typeNumber(screen.getByRole('spinbutton', { name: 'Temperature' }), '0.7')
    typeNumber(screen.getByRole('spinbutton', { name: 'Output tokens per call' }), '4096')
    fireEvent.click(screen.getByRole('button', { name: 'Guide me' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Read only.', exact: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }))
    expect(screen.getByRole('spinbutton', { name: 'Temperature' }).value).toBe('0.7')
    expect(screen.getByRole('spinbutton', { name: 'Output tokens per call' }).value).toBe('4096')
    expect(screen.getByRole('checkbox', { name: 'Offer edit_file', exact: true }).checked).toBe(false)
    expect(screen.getByRole('checkbox', { name: 'Offer run_tests', exact: true }).checked).toBe(false)
  })

  it('expands the prompt editor without adding a nested main landmark or discarding text', async () => {
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Prompt with a persistent edit.' } })
    const editor = prompt().closest('details')
    act(() => { editor.open = true; fireEvent(editor, new Event('toggle')) })
    fireEvent.click(screen.getByRole('button', { name: 'Expand editor' }))
    expect(screen.getByRole('button', { name: 'Reduce editor' }).getAttribute('aria-expanded')).toBe('true')
    expect(prompt().closest('section').classList.contains('is-expanded')).toBe(true)
    expect(screen.queryByRole('main')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reduce editor' }))
    expect(prompt().value).toBe('Prompt with a persistent edit.')
  })

  it('shows imported permission and step settings in guidance instead of stale wizard defaults', async () => {
    const download = captureDownload()
    render(<Composer />); await ready()
    const imported = JSON.parse(await download())
    imported.harness.blocks.find((block) => block.type === 'policy').mode = 'permissive'
    imported.harness.blocks.find((block) => block.type === 'stop').max_steps = 20
    imported.limits.max_steps = 20
    importFile(JSON.stringify(imported))
    await screen.findByText('Imported as an editable custom draft. The original preset and account saves are unchanged.')
    fireEvent.click(screen.getByRole('button', { name: 'Guide me' }))
    expect(screen.getByRole('radio', { name: 'Permissive for destructive shell and test edits only.', exact: true }).checked).toBe(true)
    expect(screen.getByRole('radio', { name: '20 steps.', exact: true }).checked).toBe(true)
    expect(screen.getByRole('radio', { name: '12 steps.', exact: true }).checked).toBe(false)
    expect(JSON.parse(await download()).harness.blocks.find((block) => block.type === 'policy').mode).toBe('permissive')
  })

  it('shows the actual Claude preset step cap and does not label its custom tools as a wizard preset', async () => {
    render(<Composer />); await ready()
    switchHarness('fixed:claude')
    fireEvent.click(screen.getByRole('button', { name: 'Customize tools and limits' }))
    fireEvent.click(screen.getByRole('button', { name: 'Guide me' }))
    expect(screen.getByRole('radio', { name: '20 steps.', exact: true }).checked).toBe(true)
    const touch = screen.getByRole('group', { name: 'What may it touch?', exact: true })
    expect(within(touch).getAllByRole('radio').every((radio) => !radio.checked)).toBe(true)
    expect(within(touch).getByText(/Custom/i)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }))
    for (const name of CARDS.find((card) => card.id === 'claude').tools) expect(screen.getByRole('checkbox', { name: `Offer ${name}`, exact: true }).checked).toBe(true)
  })

  it('restores every configuration field when a wizard reset is undone', async () => {
    const download = captureDownload()
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Keep my prompt and advanced limits together.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }))
    typeNumber(screen.getByRole('spinbutton', { name: 'Temperature' }), '0.7')
    typeNumber(screen.getByRole('spinbutton', { name: 'Output tokens per call' }), '4096')
    typeNumber(screen.getByRole('spinbutton', { name: 'Step limit' }), '31')
    const before = JSON.parse(await download())
    fireEvent.click(screen.getByRole('button', { name: 'Reset to Wizard Answers' }))
    expect(prompt().value).not.toBe(before.prompt)
    fireEvent.click(screen.getByRole('button', { name: 'Undo configuration change' }))
    expect(JSON.parse(await download())).toEqual(before)
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })

  it('restores the fixed-prompt snapshot when undoing an import after later edits to that preset', async () => {
    const download = captureDownload()
    render(<Composer />); await ready()
    switchHarness('fixed:claude')
    fireEvent.change(prompt(), { target: { value: 'Fixed draft A at the moment of import.' } })
    const imported = JSON.parse(await download())
    imported.prompt = 'Imported custom draft.'
    imported.harness.blocks.find((block) => block.type === 'prompt').text = imported.prompt
    importFile(JSON.stringify(imported))
    await waitFor(() => expect(prompt().value).toBe(imported.prompt))
    switchHarness('fixed:claude')
    fireEvent.change(prompt(), { target: { value: 'Later fixed draft B.' } })
    showView('Saved versions')
    fireEvent.click(screen.getByRole('button', { name: 'Undo configuration change' }))
    showView('One run')
    expect(screen.getByRole('combobox', { name: 'Harness', exact: true }).value).toBe(standIn('Claude Code'))
    expect(prompt().value).toBe('Fixed draft A at the moment of import.')
    expect(JSON.parse(sessionStorage.getItem(draftKey('fixed'))).claude.prompt).toBe('Fixed draft A at the moment of import.')
    expect(calls.filter((call) => call.url === '/api/shallow/harnesses' && call.method === 'POST')).toHaveLength(0)
  })

  it('keeps the confirmed save notice through view changes but clears it when a harness setting changes', async () => {
    render(<Composer />); await ready()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save harness', exact: true }).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Save harness', exact: true }))
    await screen.findByText('Harness saved to this computer. Model, task and run limits remain in this tab.')
    fireEvent.click(screen.getByRole('button', { name: 'Guide me' }))
    expect(screen.getByText('Harness saved to this computer. Model, task and run limits remain in this tab.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }))
    expect(screen.getByText('Harness saved to this computer. Model, task and run limits remain in this tab.')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep prompt when switching harnesses', exact: true }))
    expect(screen.getByText('Harness saved to this computer. Model, task and run limits remain in this tab.')).toBeTruthy()
    typeNumber(screen.getByRole('spinbutton', { name: 'Temperature' }), '0.7')
    expect(screen.queryByText('Harness saved to this computer. Model, task and run limits remain in this tab.')).toBeNull()
    expect(calls.filter((call) => call.url === '/api/shallow/wizard' && call.method === 'POST')).toHaveLength(1)
  })

  it('clears a selected model or task without changing the other choice, harness or prompt', async () => {
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Keep my configuration while clearing a selection.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Clear model', exact: true }))
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('')
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('Registered task fixture')
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    choose('Model', 'Model B')
    fireEvent.click(screen.getByRole('button', { name: 'Clear task', exact: true }))
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('')
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model B')
    expect(screen.getByRole('combobox', { name: 'Harness', exact: true }).value).toBe('Custom TraceHarness harness')
    expect(prompt().value).toBe('Keep my configuration while clearing a selection.')
    expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(true)
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
  })

  it('applies the selected verification template only on request and preserves every unrelated setting with undo', async () => {
    const download = captureDownload()
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Keep these explicit repository instructions until I apply a template.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Advanced settings' }))
    typeNumber(screen.getByRole('spinbutton', { name: 'Temperature' }), '0.7')
    typeNumber(screen.getByRole('spinbutton', { name: 'Step limit' }), '31')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Offer bash', exact: true }))
    const before = JSON.parse(await download())
    fireEvent.click(screen.getByRole('button', { name: 'Guide me' }))
    fireEvent.click(screen.getByRole('radio', { name: 'No extra verify sentence.', exact: true }))
    expect(prompt().value).toBe(before.prompt)
    fireEvent.click(screen.getByRole('button', { name: 'Apply prompt template', exact: true }))
    expect(prompt().value).toBe(VERIFY_NO)
    const after = JSON.parse(await download())
    expect(after.harness.blocks.filter((block) => block.type !== 'prompt')).toEqual(before.harness.blocks.filter((block) => block.type !== 'prompt'))
    expect(after.limits).toEqual(before.limits)
    expect(after.model_id).toBe(before.model_id)
    expect(after.task_id).toBe(before.task_id)
    fireEvent.click(screen.getByRole('button', { name: 'Undo configuration change', exact: true }))
    expect(JSON.parse(await download())).toEqual(before)
    expect(calls.filter((call) => call.url.startsWith('/api/runner/') && call.method !== 'GET')).toHaveLength(0)
  })

  it('creates, compares, restores and renames a complete checkpoint that survives this tab reload', async () => {
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Checkpoint baseline instructions.' } })
    showView('Saved versions')
    fireEvent.change(screen.getByRole('textbox', { name: 'Checkpoint name', exact: true }), { target: { value: 'Baseline experiment' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint', exact: true }))
    await screen.findByRole('heading', { name: 'Baseline experiment', exact: true })
    fireEvent.change(prompt(), { target: { value: 'Alternative instructions under comparison.' } })
    choose('Model', 'Model B')
    showView('Saved versions')
    const compareButton = screen.getByRole('button', { name: 'Compare checkpoint Baseline experiment', exact: true })
    await waitFor(() => expect(compareButton.disabled).toBe(false))
    fireEvent.click(compareButton)
    const comparison = await screen.findByRole('region', { name: 'Comparison with Baseline experiment', exact: true })
    expect(within(comparison).getByLabelText('Prompt changes').textContent).toContain('Checkpoint baseline instructions.')
    expect(within(comparison).getByLabelText('Prompt changes').textContent).toContain('Alternative instructions under comparison.')
    expect(within(comparison).getByText('fixture/model-a', { exact: true })).toBeTruthy()
    expect(within(comparison).getByText('fixture/model-b', { exact: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Restore checkpoint Baseline experiment', exact: true }))
    await waitFor(() => expect(prompt().value).toBe('Checkpoint baseline instructions.'))
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model A')
    showView('Saved versions')
    fireEvent.click(screen.getByRole('button', { name: 'Undo configuration change', exact: true }))
    expect(prompt().value).toBe('Alternative instructions under comparison.')
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('Model B')
    showView('Saved versions')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename checkpoint Baseline experiment', exact: true }).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Rename checkpoint Baseline experiment', exact: true }))
    fireEvent.change(screen.getByRole('textbox', { name: 'New checkpoint name', exact: true }), { target: { value: 'Reviewed baseline' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save name', exact: true }))
    await screen.findByRole('heading', { name: 'Reviewed baseline', exact: true })
    expect(screen.queryByRole('heading', { name: 'Baseline experiment', exact: true })).toBeNull()
    const persisted = JSON.parse(sessionStorage.getItem(draftKey('configuration-checkpoints')))
    expect(persisted.checkpoints).toHaveLength(1)
    expect(persisted.checkpoints[0].name).toBe('Reviewed baseline')
    cleanup(); render(<Composer />); await catalogReady()
    showView('Saved versions')
    expect(screen.getByRole('heading', { name: 'Reviewed baseline', exact: true })).toBeTruthy()
    expect(prompt().value).toBe('Alternative instructions under comparison.')
    expect(calls.filter((call) => call.url.startsWith('/api/runner/') && call.method !== 'GET')).toHaveLength(0)
    expect(calls.filter((call) => ['/api/shallow/wizard', '/api/shallow/harnesses'].includes(call.url) && call.method === 'POST')).toHaveLength(0)
  })

  it('retains existing checkpoints and the editor when checkpoint storage refuses a write', async () => {
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Keep this editor draft even if checkpoint storage fails.' } })
    showView('Saved versions')
    fireEvent.change(screen.getByRole('textbox', { name: 'Checkpoint name', exact: true }), { target: { value: 'Stored checkpoint' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint', exact: true }))
    await screen.findByRole('heading', { name: 'Stored checkpoint', exact: true })
    const previous = sessionStorage.getItem(draftKey('configuration-checkpoints'))
    const setItem = Storage.prototype.setItem
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (key, value) {
      if (key === draftKey('configuration-checkpoints')) throw new DOMException('Quota exceeded', 'QuotaExceededError')
      return setItem.call(this, key, value)
    })
    fireEvent.change(screen.getByRole('textbox', { name: 'Checkpoint name', exact: true }), { target: { value: 'Rejected checkpoint' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint', exact: true }))
    await screen.findByText(/This tab could not store the checkpoints/)
    expect(screen.queryByText('Checkpoint stored in this tab. Export it for a portable copy.')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Stored checkpoint', exact: true })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Rejected checkpoint', exact: true })).toBeNull()
    expect(sessionStorage.getItem(draftKey('configuration-checkpoints'))).toBe(previous)
    expect(prompt().value).toBe('Keep this editor draft even if checkpoint storage fails.')
    expect(calls.filter((call) => call.url.startsWith('/api/runner/') && call.method !== 'GET')).toHaveLength(0)
  })

  it('undoes checkpoint deletion without dropping checkpoints created afterward or changing the editor', async () => {
    render(<Composer />); await ready()
    fireEvent.change(prompt(), { target: { value: 'Current editor stays independent of checkpoint deletion.' } })
    showView('Saved versions')
    fireEvent.change(screen.getByRole('textbox', { name: 'Checkpoint name', exact: true }), { target: { value: 'First checkpoint' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint', exact: true }))
    await screen.findByRole('heading', { name: 'First checkpoint', exact: true })
    fireEvent.click(screen.getByRole('button', { name: 'Delete checkpoint First checkpoint', exact: true }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'First checkpoint', exact: true })).toBeNull())
    fireEvent.change(screen.getByRole('textbox', { name: 'Checkpoint name', exact: true }), { target: { value: 'Later checkpoint' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint', exact: true }))
    await screen.findByRole('heading', { name: 'Later checkpoint', exact: true })
    fireEvent.click(screen.getByRole('button', { name: 'Undo checkpoint deletion', exact: true }))
    await screen.findByRole('heading', { name: 'First checkpoint', exact: true })
    expect(screen.getByRole('heading', { name: 'Later checkpoint', exact: true })).toBeTruthy()
    expect(JSON.parse(sessionStorage.getItem(draftKey('configuration-checkpoints'))).checkpoints.map((row) => row.name).sort()).toEqual(['First checkpoint', 'Later checkpoint'])
    expect(prompt().value).toBe('Current editor stays independent of checkpoint deletion.')
    expect(calls.filter((call) => call.url.startsWith('/api/runner/') && call.method !== 'GET')).toHaveLength(0)
  })

  it('preserves an existing custom prompt and tools when a fixed checkpoint is restored and then left', async () => {
    render(<Composer />); await ready()
    switchHarness('fixed:claude')
    fireEvent.change(prompt(), { target: { value: 'Fixed configuration in the checkpoint.' } })
    showView('Saved versions')
    fireEvent.change(screen.getByRole('textbox', { name: 'Checkpoint name', exact: true }), { target: { value: 'Fixed baseline' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create checkpoint', exact: true }))
    await screen.findByRole('heading', { name: 'Fixed baseline', exact: true })
    switchHarness('custom')
    fireEvent.change(prompt(), { target: { value: 'My unrelated custom working configuration.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Advanced settings', exact: true }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Offer write_file', exact: true }))
    typeNumber(screen.getByRole('spinbutton', { name: 'Step limit', exact: true }), '27')
    showView('Saved versions')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Restore checkpoint Fixed baseline', exact: true }).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Restore checkpoint Fixed baseline', exact: true }))
    showView('One run')
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Harness', exact: true }).value).toBe(standIn('Claude Code')))
    expect(prompt().value).toBe('Fixed configuration in the checkpoint.')
    switchHarness('custom')
    expect(prompt().value).toBe('My unrelated custom working configuration.')
    if (!screen.queryByRole('spinbutton', { name: 'Step limit', exact: true })) fireEvent.click(screen.getByRole('button', { name: 'Advanced settings', exact: true }))
    expect(screen.getByRole('checkbox', { name: 'Offer write_file', exact: true }).checked).toBe(true)
    expect(screen.getByRole('spinbutton', { name: 'Step limit', exact: true }).value).toBe('27')
    expect(calls.filter((call) => ['/api/shallow/wizard', '/api/shallow/harnesses'].includes(call.url) && call.method === 'POST')).toHaveLength(0)
  })

  it('keeps mobile selections compact until editing and exposes independent clear controls when expanded', async () => {
    const media = { matches: true, media: '(max-width: 767px)', addEventListener: vi.fn(), removeEventListener: vi.fn() }
    vi.stubGlobal('matchMedia', () => media)
    render(<Composer />)
    expect(screen.getByRole('region', { name: 'Selected configuration', exact: true })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit selections', exact: true }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('combobox', { name: 'Harness', exact: true })).toBeNull()
    expect(prompt()).toBeTruthy()
    const originalPrompt = prompt().value
    fireEvent.click(screen.getByRole('button', { name: 'Edit selections', exact: true }))
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Clear model', exact: true }))
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).value).toBe('')
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('Registered task fixture')
    fireEvent.click(screen.getByRole('button', { name: 'Clear task', exact: true }))
    expect(screen.getByRole('combobox', { name: 'Task', exact: true }).value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Done selecting', exact: true }))
    expect(screen.queryByRole('combobox', { name: 'Model', exact: true })).toBeNull()
    expect(prompt().value).toBe(originalPrompt)
    expect(screen.getByRole('button', { name: 'Edit selections', exact: true }).getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps guided radio groups independent when workbench panes coexist', () => {
    const first = render(<Composer args={['guided']} />)
    const second = render(<Composer args={['guided']} />)
    const firstGroup = first.container.querySelector('input[type=radio]')
    const secondGroup = second.container.querySelector('input[type=radio]')
    expect(firstGroup.name).not.toBe(secondGroup.name)
    expect(first.container.querySelector('[role=combobox]').id).not.toBe(second.container.querySelector('[role=combobox]').id)
  })
})


const historicalId = '1'.repeat(48)
const activeId = '2'.repeat(48)
const historicalJob = (changes = {}) => ({ id: historicalId, status: 'succeeded', grade: 'failed', created_at: 1794000000,
  updated_at: 1794000050, artifacts: [], issues: [], usage: { requests: 2 }, ...changes })

describe('member execution history and evidence', () => {
  it.each([undefined, 0, 0.03])('distinguishes an absent cost from a reported cost after failure (%s)', async (cost) => {
    const job = historicalJob({ status: 'failed', grade: 'ungraded', usage: { requests: 2, ...(cost === undefined ? {} : { cost_usd: cost }) } })
    handler = (call) => call.url === '/api/runner/jobs' && call.method === 'GET' ? json({ jobs: [job] })
      : call.url === '/api/runner/jobs/' + historicalId ? json({ job }) : undefined
    render(<Composer />)
    showView('Runner jobs')
    fireEvent.click(await screen.findByRole('button', { name: 'Open run ' + historicalId }))
    const current = await screen.findByRole('region', { name: 'Current job' })
    if (cost === undefined) {
      expect(within(current).getByText('Cost unknown · the runner did not report a cost total.')).toBeTruthy()
      expect(within(current).queryByText('$0', { exact: true })).toBeNull()
    } else {
      expect(within(current).queryByText('Cost unknown · the runner did not report a cost total.')).toBeNull()
      expect(within(current).getByText('$' + cost, { exact: true })).toBeTruthy()
    }
  })

  it('recovers an unfinished server run after reload and opens prior results without changing the draft or launching', async () => {
    const prior = historicalJob()
    const pending = historicalJob({ id: activeId, status: 'running', grade: 'ungraded', created_at: 1794000100 })
    handler = (call) => call.url === '/api/runner/jobs' && call.method === 'GET' ? json({ jobs: [prior, pending] })
      : call.url === '/api/runner/jobs/' + historicalId ? json({ job: { ...prior, manifest: { runtime_id: 'traceharness', model_id: 'fixture/model-a', task_id: 'fixture-task' } } }) : undefined
    const first = render(<Composer />)
    await currentJob()
    expect(within(screen.getByRole('region', { name: 'Current job' })).getByRole('heading', { level: 2 }).textContent).toContain(activeId)
    const before = prompt().value
    showView('Runner jobs')
    fireEvent.click(screen.getByRole('button', { name: 'Open run ' + historicalId }))
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Current job' })).getByRole('heading', { level: 2 }).textContent).toContain(historicalId))
    expect(prompt().value).toBe(before)
    showView('Runner jobs')
    expect(within(screen.getByRole('region', { name: 'Current job' })).getByText('fixture/model-a')).toBeTruthy()
    expect(calls.some((call) => call.url === '/api/runner/jobs' && call.method === 'POST')).toBe(false)
    expect(calls.some((call) => call.url === '/api/runner/credentials')).toBe(false)
    first.unmount(); render(<Composer />)
    showView('Runner jobs')
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Current job' })).getByRole('heading', { level: 2 }).textContent).toContain(activeId))
  })

  it('rejects a detail response for a different job without replacing the selected run', async () => {
    handler = (call) => call.url === '/api/runner/jobs' && call.method === 'GET' ? json({ jobs: [historicalJob()] })
      : call.url === '/api/runner/jobs/' + historicalId ? json({ job: historicalJob({ id: activeId }) }) : undefined
    render(<Composer />)
    showView('Runner jobs')
    fireEvent.click(await screen.findByRole('button', { name: 'Open run ' + historicalId }))
    await screen.findByText('The runner returned a different run. Refresh the run list.')
    expect(screen.queryByRole('region', { name: 'Current job' })).toBeNull()
  })

  it('keeps an active submitted run lease on unmount and revokes an idle connection', async () => {
    handler = (call) => call.url === '/api/runner/jobs' && call.method === 'POST'
      ? json({ job: historicalJob({ id: activeId, status: 'running', grade: 'ungraded' }) }) : undefined
    const first = render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true })); await currentJob()
    first.unmount()
    expect(calls.some((call) => call.url === '/api/runner/credentials/fixture-credential' && call.method === 'DELETE')).toBe(false)
    const second = render(<Composer />); await ready(); await connect(); second.unmount()
    expect(calls.some((call) => call.url === '/api/runner/credentials/fixture-credential' && call.method === 'DELETE')).toBe(true)
  })

  it('retains an unconfirmed submission lease after editing and leaving the page', async () => {
    handler = (call) => { if (call.url === '/api/runner/jobs' && call.method === 'POST') throw new Error('Runner connection lost') }
    const view = render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true })); await screen.findByText('Runner connection lost')
    fireEvent.change(prompt(), { target: { value: 'Next draft after an uncertain submission.' } })
    view.unmount()
    expect(calls.some((call) => call.url === '/api/runner/credentials/fixture-credential' && call.method === 'DELETE')).toBe(false)
  })

  it('does not revoke a concurrent run when a later submission completes immediately', async () => {
    let submissions = 0
    handler = (call) => call.url === '/api/runner/jobs' && call.method === 'GET' ? json({ jobs: [historicalJob()] })
      : call.url === '/api/runner/jobs/' + historicalId ? json({ job: historicalJob() })
        : call.url === '/api/runner/jobs' && call.method === 'POST' ? json({ job: ++submissions === 1
          ? historicalJob({ id: activeId, status: 'running', grade: 'ungraded' })
          : historicalJob({ id: '3'.repeat(48) }) }) : undefined
    const view = render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true })); await currentJob()
    fireEvent.click(screen.getByRole('button', { name: 'Open run ' + historicalId }))
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Current job' })).getByRole('heading', { level: 2 }).textContent).toContain(historicalId))
    showView('One run')
    fireEvent.click(screen.getByRole('button', { name: 'Run again', exact: true }))
    showView('Runner jobs')
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Current job' })).getByRole('heading', { level: 2 }).textContent).toContain('3'.repeat(48)))
    view.unmount()
    expect(calls.some((call) => call.url === '/api/runner/credentials/fixture-credential' && call.method === 'DELETE')).toBe(false)
  })

  it('explains and performs explicit credential revocation during an active run', async () => {
    handler = (call) => call.url === '/api/runner/jobs' && call.method === 'POST'
      ? json({ job: historicalJob({ id: activeId, status: 'running', grade: 'ungraded' }) }) : undefined
    render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true })); await currentJob()
    showView('One run')
    expect(screen.getByText('Disconnecting blocks future model calls for runs started with this connection. Use Cancel run to stop execution.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect OpenRouter' }))
    await waitFor(() => expect(calls.some((call) => call.url === '/api/runner/credentials/fixture-credential' && call.method === 'DELETE')).toBe(true))
    showView('Runner jobs')
    expect(screen.getByRole('button', { name: 'Cancel run' })).toBeTruthy()
  })

  it.each([false, true])('downloads only an artifact matching its advertised SHA-256 (tampered=%s)', async (tampered) => {
    vi.stubGlobal('crypto', webcrypto)
    const bytes = Buffer.from('<script>not rendered</script>\nActual artifact text. 日本語')
    const artifact = { name: 'trace.jsonl', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    const job = historicalJob({ artifacts: [artifact] })
    handler = (call) => call.url === '/api/runner/jobs' && call.method === 'GET' ? json({ jobs: [job] })
      : call.url === '/api/runner/jobs/' + historicalId ? json({ job })
        : call.url === '/api/runner/jobs/' + historicalId + '/artifacts/trace.jsonl' ? json({ ...artifact, encoding: 'base64', content: (tampered ? Buffer.from('tampered') : bytes).toString('base64') }) : undefined
    let downloaded
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { expect(this.download).toBe('traceharness-' + historicalId + '-trace.jsonl') })
    vi.stubGlobal('URL', class extends URL { static createObjectURL(value) { downloaded = value; return 'blob:fixture-artifact' } static revokeObjectURL() {} })
    render(<Composer />)
    showView('Runner jobs')
    fireEvent.click(await screen.findByRole('button', { name: 'Open run ' + historicalId }))
    fireEvent.click(await screen.findByRole('button', { name: 'Download trace.jsonl' }))
    if (tampered) {
      await screen.findByText('Artifact integrity could not be verified. No file was downloaded.')
      expect(clicked).not.toHaveBeenCalled(); expect(downloaded).toBeUndefined()
    } else {
      await waitFor(() => expect(clicked).toHaveBeenCalledOnce())
      expect(downloaded.type).toBe('application/octet-stream')
      const result = await new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(downloaded) })
      expect(result).toBe(bytes.toString())
      expect(screen.queryByText('not rendered')).toBeNull()
    }
  })

  it('shows the environment pinned for the selected engine', async () => {
    catalog.tasks[0].runtime_ids = ['traceharness', 'native-codex']
    delete catalog.tasks[0].model_ids_by_runtime['native-claude-code']
    catalog.tasks[0].environment_digests = { traceharness: 'sha256:' + 'a'.repeat(64), 'native-codex': 'sha256:' + 'b'.repeat(64) }
    render(<Composer />); await ready()
    expect(screen.getByText('sha256:' + 'a'.repeat(64))).toBeTruthy()
    switchHarness('native:native-codex')
    expect(screen.getByText('sha256:' + 'b'.repeat(64))).toBeTruthy()
    expect(screen.queryByText('sha256:' + 'a'.repeat(64))).toBeNull()
  })
})

it.each(CARDS.map(card=>[card.name,card.id,card.prompt]))('shows the complete editable configuration for the %s stock shell', async (name,id,prompt) => {
 render(<Composer args={['fixed',id]} />)
 await catalogReady()
 showView('Configuration file')
 const json=screen.getByRole('region',{name:'Full harness JSON'})
 fireEvent.click(within(json).getByRole('button',{name:'View JSON'}))
 const source=()=>{ showView('Configuration file'); return JSON.parse(within(json).getByRole('textbox',{name:'Harness JSON source'}).textContent) }
 expect(source().harness.id).toBe(id)
 expect(source().prompt).toBe(prompt)
 expect(source().harness.blocks).toHaveLength(7)
 showView('One run')
 const editor=screen.getByRole('textbox',{name:/Standing prompt|Prompt for|Instructions|Prompt/i})
 fireEvent.change(editor,{target:{value:'An edited classroom prompt λ🙂'}})
 expect(source().prompt).toBe('An edited classroom prompt λ🙂')
 expect(calls.filter(call=>call.method==='POST'&&['/api/runner/jobs','/api/shallow/harnesses'].includes(call.url))).toHaveLength(0)
})

it('shows the full native baseline inventory alongside the complete native configuration file', async () => {
 const inventory=nativeInventoryFixture()
 catalog.runtimes[1]=nativeRuntimeFixture(inventory)
 handler=call=>call.url==='/api/runner/prompt-inventory/native-claude-code'?json(nativeResponseFixture(inventory)):undefined
 render(<Composer />);await catalogReady();switchHarness('native:native-claude-code')
 showView('Configuration file')
 const panel=screen.getByRole('region',{name:'Full harness JSON'})
 fireEvent.click(within(panel).getByRole('button',{name:'View JSON'}))
 const button=await within(panel).findByRole('button',{name:'Native baseline inventory'})
 fireEvent.click(button)
 const shown=JSON.parse(within(panel).getByRole('textbox',{name:'Harness JSON source'}).textContent)
 expect(shown).toEqual(inventory)
 expect(shown.blocks[0].baseline_utf8).toBe('First exact baseline λ🙂')
 showView('One run')
 fireEvent.click(screen.getByRole('checkbox',{name:'Use this native prompt profile for the run'}))
 fireEvent.click(screen.getByRole('checkbox',{name:'Select prompt First fixture prompt'}))
 fireEvent.click(screen.getByRole('button',{name:'Disable selected prompts'}))
 showView('Configuration file')
 fireEvent.click(within(panel).getByRole('button',{name:'Configuration file'}))
 const file=JSON.parse(within(panel).getByRole('textbox',{name:'Harness JSON source'}).textContent)
 expect(file.version).toBe(2)
 expect(file.native_prompt_profile.overrides).toEqual([{block_id:'first',baseline_sha256:inventory.blocks[0].baseline_sha256,action:'disable'}])
 expect(file.native_prompt_profile.inventory_sha256).toBe('c'.repeat(64))

 expect(calls.filter(call=>call.method==='POST'&&call.url==='/api/runner/jobs')).toHaveLength(0)
})

it('shows the entire historical run manifest without substituting the editor draft', async () => {
 const id='9'.repeat(48)
 const manifest={version:2,runtime_id:'native-codex',model_id:'recorded/model',prompt:'Historical prompt',harness:{},limits:{max_steps:7},native_prompt_profile:{default_action:'disable',overrides:[]},extra_recorded:{unknown_field:false}}
 handler=call=>call.url==='/api/runner/jobs'&&call.method==='GET'?json({jobs:[{id,status:'succeeded',grade:'passed'}]}):call.url==='/api/runner/jobs/'+id?json({job:{id,status:'succeeded',grade:'passed',manifest}}):undefined
 render(<Composer />);await catalogReady()
 fireEvent.change(screen.getByRole('textbox',{name:'Prompt',exact:true}),{target:{value:'Independent current draft'}})
 showView('Runner jobs')
 fireEvent.click(await screen.findByRole('button',{name:'Open run '+id}))
 const job=await screen.findByRole('region',{name:'Current job'})
 const panel=within(job).getByRole('region',{name:'Full harness JSON'})
 fireEvent.click(within(panel).getByRole('button',{name:'View JSON'}))
 expect(JSON.parse(within(panel).getByRole('textbox',{name:'Harness JSON source'}).textContent)).toEqual(manifest)
 expect(prompt().value).toBe('Independent current draft')
 expect(calls.filter(call=>call.method==='POST'&&call.url==='/api/runner/jobs')).toHaveLength(0)
})


describe('a hosted-shaped catalog still asks for a credential', () => {
  it('keeps Run disabled after review until OpenRouter is connected, and sends credential_id', async () => {
    render(<Composer />); await ready()
    expect(screen.getByRole('heading', { name: 'OpenRouter connection' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' }))
    await screen.findByText('Configuration verified')
    expect(screen.getByText('Connect your OpenRouter key to run.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(true)
    await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true }))
    await waitFor(() => expect(calls.some((c) => c.url === '/api/runner/jobs' && c.method === 'POST')).toBe(true))
    expect(calls.find((c) => c.url === '/api/runner/jobs' && c.method === 'POST').body.credential_id).toBe('fixture-credential')
  })
})

describe('integrated configuration editing and dispatch', () => {
  it('applies a JSON draft atomically and blocks run review until unapplied edits are resolved', async () => {
    render(<Composer />); await ready()
    showView('Configuration file')
    const editor = screen.getByRole('region', { name: 'Configuration JSON editor' })
    const input = within(editor).getByRole('textbox')
    const value = JSON.parse(input.value)
    value.prompt = 'Inspect the repository and verify the changed behavior.'
    value.harness.blocks.find((block) => block.type === 'prompt').text = value.prompt
    fireEvent.change(input, { target: { value: JSON.stringify(value, null, 2) } })
    ensureSetup()
    expect(screen.getByRole('button', { name: 'Review run', exact: true }).disabled).toBe(true)
    expect(prompt().value).not.toBe(value.prompt)
    showView('Configuration file')
    fireEvent.click(within(editor).getByRole('button', { name: 'Apply JSON', exact: true }))
    // the confirmation and its Undo sit right under Apply JSON, not at the top of the page
    expect(within(editor).getByText('Applied the JSON. The fields now match it; Review run checks it again before it runs.')).toBeTruthy()
    expect(within(editor).getByRole('button', { name: 'Undo configuration change' })).toBeTruthy()
    await waitFor(() => expect(prompt().value).toBe(value.prompt))
    expect(screen.getByRole('button', { name: 'Review run', exact: true }).disabled).toBe(false)
    expect(calls.some((call) => call.method === 'POST' && call.url === '/api/runner/jobs')).toBe(false)
  })

  it('makes general experiment dispatch available alongside current harness authoring', async () => {
    render(<Composer />); await catalogReady()
    showView('Experiments')
    expect(screen.getByRole('region', { name: 'Experiment dispatch' })).toBeTruthy()
    showView('Configuration file')
    expect(screen.getByRole('region', { name: 'Configuration JSON editor' })).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST' && call.url === '/api/runner/experiments')).toBe(false)
  })
})


// The local console and the read-only export, each loaded fresh with its own environment module.
// These requests are fixtures; the Python suite proves the real local routes.
function environmentFor(mode, runnerReady = true) {
  const table = SHARED.environment.table
  const RUNNER = new Set(SHARED.environment.runner)
  const messages = SHARED.environment.messages
  const LIBRARY = SHARED.environment.library[mode]
  const reasonFor = (id) => { const base = table[id]?.[mode] ?? 'unavailable'; return base === 'ok' && RUNNER.has(id) && !runnerReady ? 'runner_not_ready' : base }
  const can = (id) => reasonFor(id) === 'ok'
  const why = (id, what) => can(id) ? '' : (messages[reasonFor(id)] ?? messages.unavailable)
    .replace(/\{(what|command|url)\}/g, (_, key) => ({ what, command: LOCAL_APP.command, url: LOCAL_APP.url })[key])
  return { MODE: mode, LIBRARY, HAS_LIBRARY: LIBRARY.available === true, ENV: { mode, library: LIBRARY }, can, reasonFor, why, useEnvironment: () => 0, refreshEnvironment: async () => true }
}
const localJson = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, statusText: status === 200 ? 'OK' : 'Error',
  headers: { get: () => 'application/json' }, json: async () => data })

// GET /api/runner/catalog as the local console answers it (tasks trimmed to two; see runner-catalog.test.js).
const LOCAL_CATALOG = () => ({ version: 1, scope: 'local', runner: { available: true, message: 'Runs on this computer with the TraceHarness engine.' },
  runtimes: [{ id: 'traceharness', name: 'TraceHarness engine', kind: 'traceharness', available: true, prompt_mode: 'replace', version: '0.5.3', model_ids: ['mock'] },
    { id: 'native-claude-code', name: 'Claude Code', kind: 'native', available: false, prompt_mode: 'append', version: null, reason: 'Native runtimes need the local runner.' },
    { id: 'native-codex', name: 'Codex CLI', kind: 'native', available: false, prompt_mode: 'append', version: null, reason: 'Native runtimes need the local runner.' }],
  models: [{ id: 'mock', name: 'Mock (offline)' }],
  tasks: [{ id: 't01_slugify', title: 'slugify collapses hyphens incorrectly', ready: true, runtime_ids: ['traceharness'], model_ids_by_runtime: { traceharness: ['mock'] } },
    { id: 't02_intervals', title: 'merge_intervals drops touching intervals', ready: true, runtime_ids: ['traceharness'], model_ids_by_runtime: { traceharness: ['mock'] } }],
  credentials_available: false, credential_required: false, execution_available: true, experiments_available: false })

describe('the Harnesses view on the local console and in a read-only export', () => {
  let localCalls, library, counter, runnerCatalogAnswer, localJobs
  async function loadComposer(mode, runnerReady = true) {
    vi.resetModules()
    if (mode === 'export') window.__TRACEHARNESS_DATA__ = { '/overview': { results: [] } }
    else delete window.__TRACEHARNESS_DATA__
    vi.doMock('../../environment', () => environmentFor(mode, runnerReady))
    return (await import('./harness-composer')).HarnessComposer
  }
  beforeEach(() => {
    localCalls = []; library = new Map(); counter = 0; localJobs = []
    runnerCatalogAnswer = () => localJson({ detail: 'Not found.' }, 404)
    vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
      const method = opts.method || 'GET'
      const body = opts.body ? JSON.parse(opts.body) : null
      const headers = opts.headers instanceof Headers ? Object.fromEntries(opts.headers.entries()) : { ...opts.headers }
      const call = { url, method, body, headers }; localCalls.push(call)
      if (url === '/api/runner/catalog') return runnerCatalogAnswer(call)
      if (url === '/api/runner/preflight') return localJson({ ok: true, issues: [], manifest_sha256: 'b'.repeat(64),
        manifest: { ...body.configuration, runtime_version: '0.5.3', local: { results_dir: 'harness_runs', enforced_limits: ['max_steps'] } } })
      if (url === '/api/runner/jobs' && method === 'GET') return localJson({ jobs: localJobs })
      if (url === '/api/runner/jobs' && method === 'POST') {
        const job = { id: 'c'.repeat(48), status: 'succeeded', created_at: 1794891036, grade: 'passed', manifest_sha256: body.manifest_sha256,
          manifest: { runtime_id: 'traceharness', model_id: 'mock', task_id: body.configuration.task_id }, issues: [], artifacts: [],
          usage: { input_tokens: 10, output_tokens: 5, cost_usd: 0 }, results_dir: 'harness_runs', run_id: '20261116-000000-abcdef' }
        localJobs = [job]
        return localJson({ job })
      }
      if (url.startsWith('/api/runner/experiments')) throw new Error('the local console never asks for experiments')
      if (url === '/api/shallow/catalog') return localJson({ harnesses: catalogCards })
      if (url === '/api/shallow/harnesses' && method === 'GET') return localJson({ harnesses: [...library.values()], loaded: true, unconfirmed: [] })
      if (url === '/api/shallow/harnesses' && method === 'POST') {
        const current = library.get(body.id)
        if ((body.if_absent && current) || (body.if_hash && current?.hash !== body.if_hash)) return localJson({ detail: 'This prompt changed on this computer. Reload and review it before saving.' }, 409)
        const harness = { ...catalogCards.find((r) => r.id === body.id), prompt: body.prompt, hash: String(++counter).padStart(12, 'e') }
        library.set(harness.id, harness)
        return localJson({ harness, stored: true, conditional: true })
      }
      if (url === '/api/shallow/compile') return localJson(compiled(body))
      if (url === '/api/shallow/wizard') return localJson({ ...compiled(body), stored: true })
      return localJson({ detail: 'Not found.' }, 404)
    }))
  })
  afterEach(() => {
    vi.doUnmock('../../environment'); vi.resetModules()
    delete window.__TRACEHARNESS_DATA__
  })

  it('shows Save harness on the local console and saves a fixed prompt with if_absent, then if_hash', async () => {
    const Local = await loadComposer('local')
    render(<Local args={['fixed', 'claude']} />)
    await waitFor(() => expect(prompt().disabled).toBe(false))
    const save = screen.getByRole('button', { name: 'Save harness' })
    fireEvent.change(prompt(), { target: { value: 'Local fixed prompt. verify; do not modify the tests.' } })
    fireEvent.click(save)
    await screen.findByText('Harness saved to this computer. Model, task and run limits remain in this tab.')
    const posts = () => localCalls.filter((c) => c.url === '/api/shallow/harnesses' && c.method === 'POST')
    expect(posts()[0].body).toEqual({ id: 'claude', prompt: 'Local fixed prompt. verify; do not modify the tests.', if_absent: true })
    expect(posts()[0].headers).not.toHaveProperty('x-traceharness-member-scope')
    fireEvent.change(prompt(), { target: { value: 'Second local fixed prompt.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save harness' }))
    await waitFor(() => expect(posts()).toHaveLength(2))
    expect(posts()[1].body).toEqual({ id: 'claude', prompt: 'Second local fixed prompt.', if_hash: 'eeeeeeeeeee1' })
    expect(screen.queryByRole('link', { name: 'Account' })).toBeNull()
  })

  it('saves a custom harness through the local wizard route', async () => {
    const Local = await loadComposer('local')
    render(<Local />)
    const save = await screen.findByRole('button', { name: 'Save harness' })
    await waitFor(() => expect(save.disabled).toBe(false))
    fireEvent.click(save)
    await screen.findByText('Harness saved to this computer. Model, task and run limits remain in this tab.')
    expect(localCalls.some((c) => c.url === '/api/shallow/wizard' && c.method === 'POST')).toBe(true)
  })

  it('the read-only export shows no Save harness and sends no write', async () => {
    const Exported = await loadComposer('export')
    render(<Exported args={['fixed', 'claude']} />)
    await screen.findByText('Runner not connected')
    expect(screen.queryByRole('button', { name: 'Save harness' })).toBeNull()
    expect(localCalls.filter((c) => c.method !== 'GET')).toEqual([])
    expect(localCalls.some((c) => c.url.startsWith('/api/shallow/'))).toBe(false)
  })

  it('runs with no credential on the local console: Review, then Run, and the POST has no credential_id', async () => {
    runnerCatalogAnswer = () => localJson(LOCAL_CATALOG())
    const Local = await loadComposer('local')
    // What the shell had cached before this run: no harness_runs dataset yet, and an older answer for it.
    const data = await import('../data')
    const before = { overview: { results: [], stale: true }, runs: [{ run_id: 'older' }], repeats: { stale: true }, other: [{ run_id: 'kept' }] }
    data.prime({ '/overview': before.overview, '/results/harness_runs/runs': before.runs, '/repeats/harness_runs': before.repeats, '/results/demo_mock/runs': before.other })
    render(<Local />)
    await screen.findByText('Engine ready · container runner ready')
    await catalogReady()
    choose('Model', 'Mock (offline)')
    choose('Task', 'slugify collapses hyphens incorrectly')
    const review = screen.getByRole('button', { name: 'Review run' })
    await waitFor(() => expect(review.disabled).toBe(false))
    expect(screen.queryByRole('heading', { name: 'OpenRouter connection' })).toBeNull()
    expect(screen.queryByText('OpenRouter connection')).toBeNull()
    expect(screen.queryByLabelText('OpenRouter API key')).toBeNull()
    expect(screen.getByText('Models other than mock use the key set in Settings on this computer.')).toBeTruthy()
    fireEvent.click(review)
    await screen.findByText('Configuration verified')
    expect(screen.getByText(/Enforced on this computer: step cap\./).getAttribute('data-el')).toBe('runner-enforced-limits')
    const run = screen.getByRole('button', { name: 'Run', exact: true })
    expect(run.disabled).toBe(false)
    fireEvent.click(run)
    await screen.findByText('Run ' + 'c'.repeat(48))
    const post = localCalls.find((c) => c.url === '/api/runner/jobs' && c.method === 'POST')
    expect(post.body).not.toHaveProperty('credential_id')
    expect(Object.keys(post.body).sort()).toEqual(['configuration', 'idempotency_key', 'manifest_sha256'])
    expect(post.body.manifest_sha256).toBe('b'.repeat(64))
    expect(post.headers).not.toHaveProperty('x-traceharness-member-scope')
    showView('Runner jobs')
    expect(screen.getByRole('button', { name: 'Open the dataset harness_runs' }).getAttribute('data-spec')).toBe('ds:harness_runs')
    expect(screen.getByRole('button', { name: 'Open run 20261116-000000-abcdef' }).getAttribute('data-spec')).toBe('run:20261116-000000-abcdef')
    // The finished run changed what is on disk, so the links must not land on answers cached before it:
    // the overview and this dataset's answers are dropped (the views refetch); other datasets are kept.
    await waitFor(() => expect(data.peek('/overview')).not.toBe(before.overview))
    expect(data.peek('/results/harness_runs/runs')).not.toBe(before.runs)
    expect(data.peek('/repeats/harness_runs')).not.toBe(before.repeats)
    expect(data.peek('/results/demo_mock/runs')).toBe(before.other)
    expect(screen.getByText(/Runs retained for this computer\./)).toBeTruthy()
    expect(localCalls.some((c) => c.url.includes('/credentials'))).toBe(false)
  })

  it('the run limits say beside the fields which of them stop a run: before Review, and after it', async () => {
    runnerCatalogAnswer = () => localJson(LOCAL_CATALOG())
    const Local = await loadComposer('local')
    render(<Local />)
    await catalogReady()
    choose('Model', 'Mock (offline)')
    choose('Task', 'slugify collapses hyphens incorrectly')
    const limits = screen.getByRole('group', { name: 'Run limits' })
    const firstField = within(limits).getAllByRole('spinbutton')[0] || within(limits).getAllByRole('textbox')[0]
    const plain = within(limits).getByText(/only the step cap stops a run/)
    expect(plain.textContent).toContain('The time limit and model budget are kept in the run\u2019s record but do not stop it.')
    expect(plain.compareDocumentPosition(firstField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const review = screen.getByRole('button', { name: 'Review run' })
    await waitFor(() => expect(review.disabled).toBe(false))
    fireEvent.click(review)
    await screen.findByText('Configuration verified')
    const after = within(limits).getByText(/Enforced on this computer: step cap\./)
    expect(after.textContent).toContain('kept in the run\u2019s record but do not stop it')
    expect(after.compareDocumentPosition(firstField) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(limits).queryByText(/only the step cap stops a run/)).toBeNull()
  })

  it('the experiment panels say they need the local runner until it is set up, and only read saved history from it', async () => {
    runnerCatalogAnswer = () => localJson(LOCAL_CATALOG())
    const Local = await loadComposer('local', false)
    render(<Local />)
    await catalogReady()
    // both experiment panels are open on the Experiments view, not collapsed behind a click
    showView('Experiments')
    const notes = await waitFor(() => { const found = document.querySelectorAll('[data-capability="run.experiments"]'); expect(found).toHaveLength(2); return found })
    for (const note of notes) {
      expect(note.getAttribute('data-reason')).toBe('runner_not_ready')
      expect(note.textContent).toMatch(/needs the local runner\. Run traceharness runner setup \(Docker required\)\.$/)
    }
    expect(screen.queryByText('No execution service is connected.')).toBeNull()
    // Saved experiments are read from what the runner recorded, so only that GET goes out; nothing creates or starts.
    expect(localCalls.filter((c) => c.url.startsWith('/api/runner/experiments')).every((c) => (c.method || 'GET') === 'GET' && c.url === '/api/runner/experiments')).toBe(true)
  })
})


describe('one job per view', () => {
  const noop = () => {}
  const rig = (replaceTab) => ({ openTab: noop, replaceTab, toast: noop, setDock: noop, oracle: 'hidden', state: null })
  const accessible = (role, name) => screen.queryByRole(role, { name, exact: true })

  it('starts on One run and shows one job at a time; each view is its own link', async () => {
    const replaceTab = vi.fn()
    render(<RigContext.Provider value={rig(replaceTab)}><Composer /></RigContext.Provider>); await catalogReady()
    expect(views().getAllByRole('tab').map((tab) => tab.firstChild.textContent)).toEqual(['One run', 'Experiments', 'Saved versions', 'Configuration file', 'Runner jobs'])
    expect(views().getByRole('tab', { selected: true }).firstChild.textContent).toBe('One run')
    // One run: harness, model, task, prompt, Guide me / Advanced and the run configuration; nothing else
    for (const name of ['Harness', 'Model', 'Task']) expect(accessible('combobox', name)).toBeTruthy()
    expect(accessible('textbox', 'Prompt')).toBeTruthy()
    expect(accessible('button', 'Guide me')).toBeTruthy()
    expect(accessible('complementary', 'Run configuration')).toBeTruthy()
    expect(accessible('region', 'Experiment dispatch')).toBeNull()
    expect(accessible('textbox', 'Checkpoint name')).toBeNull()
    expect(accessible('region', 'Configuration JSON editor')).toBeNull()
    expect(accessible('region', 'Runner jobs')).toBeNull()
    // the header keeps one action; Checkpoints, Import and Export are in Saved versions
    expect(accessible('button', 'Configuration checkpoints')).toBeNull()
    expect(accessible('button', 'Import configuration')).toBeNull()

    showView('Experiments')
    expect(replaceTab).toHaveBeenLastCalledWith('harnesses:view:experiments')
    expect(accessible('textbox', 'Prompt')).toBeNull()
    expect(accessible('region', 'Experiment dispatch')).toBeTruthy()
    // the matrix and paired variants are open here, not collapsed behind a click
    expect(document.querySelector('.rg-matrix-experiments').open).toBe(true)
    expect(document.querySelector('.rg-experiments').open).toBe(true)
    expect(screen.getByRole('button', { name: 'Capture current harness' })).toBeTruthy()
    expect(document.querySelector('[data-view="experiments"] [data-el="current-setup"]').textContent).toContain('Current setup: Custom TraceHarness harness')

    showView('Saved versions')
    expect(replaceTab).toHaveBeenLastCalledWith('harnesses:view:versions')
    expect(accessible('textbox', 'Checkpoint name')).toBeTruthy()
    expect(accessible('button', 'Import configuration')).toBeTruthy()
    expect(accessible('button', 'Export configuration')).toBeTruthy()

    showView('Configuration file')
    expect(replaceTab).toHaveBeenLastCalledWith('harnesses:view:file')
    expect(accessible('region', 'Configuration JSON editor')).toBeTruthy()
    expect(accessible('region', 'Full harness JSON')).toBeTruthy()

    showView('Runner jobs')
    expect(replaceTab).toHaveBeenLastCalledWith('harnesses:view:runs')
    expect(accessible('region', 'Runner jobs')).toBeTruthy()

    showView('One run')
    expect(replaceTab).toHaveBeenLastCalledWith('harnesses')
  })

  it('opens the view the link names', async () => {
    render(<Composer args={['view', 'versions']} />)
    expect(views().getByRole('tab', { selected: true }).firstChild.textContent).toBe('Saved versions')
    expect(await screen.findByRole('textbox', { name: 'Checkpoint name', exact: true })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Prompt', exact: true })).toBeNull()
  })

  it('keeps work in progress when switching views: a captured matrix row survives a trip to One run', async () => {
    render(<Composer />); await ready()
    showView('Experiments')
    fireEvent.click(screen.getByRole('button', { name: 'Capture current harness' }))
    await screen.findByText('1 captured')
    fireEvent.change(prompt(), { target: { value: 'A second harness to compare.' } })
    showView('Experiments')
    expect(screen.getByText('1 captured')).toBeTruthy()
  })

  it('names each harness once: TraceHarness copies and installed apps never share a label', async () => {
    render(<Composer />); await catalogReady()
    fireEvent.click(screen.getByRole('combobox', { name: 'Harness', exact: true }))
    const labels = screen.getAllByRole('option').map((option) => option.getAttribute('aria-label') || option.querySelector('strong')?.textContent)
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels).toContain('Claude Code — TraceHarness copy')
    expect(labels).toContain('Claude Code — your installed app')
    expect(labels.filter((label) => label === 'Claude Code')).toHaveLength(0)
    const list = screen.getByRole('listbox', { name: 'Harness options', exact: true })
    expect(list.textContent).toContain('Fixed starting points')
    expect(list.textContent).toContain('Native agents')
  })

  it('every greyed run button says why right under it', async () => {
    render(<Composer />); await catalogReady()
    const why = (button) => document.getElementById(button.getAttribute('aria-describedby'))?.textContent || ''
    const review = screen.getByRole('button', { name: 'Review run' }), run = screen.getByRole('button', { name: 'Run', exact: true })
    expect(review.disabled && run.disabled).toBe(true)
    expect(why(review)).toContain('Select a model.')
    expect(why(run)).toContain('Select a model.')
    expect(review.compareDocumentPosition(document.getElementById(review.getAttribute('aria-describedby'))) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    choose('Model', 'Model A'); choose('Task', 'Registered task fixture')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review run' }).disabled).toBe(false))
    expect(why(screen.getByRole('button', { name: 'Run', exact: true }))).toContain('Review the configuration with the runner before launching.')
    showView('Experiments')
    for (const name of ['Review matrix experiment', 'Freeze matrix experiment', 'Pair current profile against baseline', 'Capture current variant', 'Review experiment', 'Freeze experiment']) {
      const button = screen.getByRole('button', { name, exact: true })
      expect(button.disabled, name).toBe(true)
      expect(why(button).length, `${name} says why`).toBeGreaterThan(10)
    }
    expect(why(screen.getByRole('button', { name: 'Review matrix experiment', exact: true }))).toContain('Select captured harnesses')
    expect(why(screen.getByRole('button', { name: 'Pair current profile against baseline', exact: true }))).toBe('Enable a native prompt profile to capture variants.')
  })

  it('confirms Apply prompt template under the button, with its Undo', async () => {
    render(<Composer args={['guided']} />); await catalogReady()
    const template = screen.getByRole('group', { name: 'Prompt verification template', exact: true })
    fireEvent.click(within(template).getByRole('button', { name: 'Apply prompt template' }))
    expect(within(template).getByText('Applied the prompt template to the prompt above. Other settings are unchanged.')).toBeTruthy()
    expect(within(template).getByRole('button', { name: 'Undo configuration change' })).toBeTruthy()
    // and only there: the notice is not repeated at the top of the page
    expect(screen.getAllByText(/Applied the prompt template/)).toHaveLength(1)
  })

  it('says a started run beside Run, and opens its details in Runner jobs', async () => {
    render(<Composer />); await ready(); await connect()
    fireEvent.click(screen.getByRole('button', { name: 'Review run' })); await screen.findByText('Configuration verified')
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true }))
    const started = await waitFor(() => { const line = document.querySelector('[data-el="run-started"]'); expect(line).toBeTruthy(); return line })
    expect(started.closest('aside').getAttribute('aria-label')).toBe('Run configuration')
    expect(why(screen.getByRole('button', { name: 'Run again' }))).toBe('')
    fireEvent.click(within(started).getByRole('button', { name: 'Follow it in Runner jobs' }))
    expect(views().getByRole('tab', { selected: true }).firstChild.textContent).toBe('Runner jobs')
    expect(screen.getByRole('region', { name: 'Current job' })).toBeTruthy()
    function why(button) { return document.getElementById(button.getAttribute('aria-describedby'))?.textContent || '' }
  })

  it('a pairing request from the native prompt workbench opens Experiments', async () => {
    render(<Composer />); await catalogReady()
    const profile = { runtime_id: 'native-claude-code', default_action: 'keep', overrides: [] }
    act(() => { requestPairing({ profile, label: 'Edited' }) })
    expect(views().getByRole('tab', { selected: true }).firstChild.textContent).toBe('Experiments')
    takePairing({ version: 2, runtime_id: 'native-claude-code', native_prompt_profile: profile })
  })
})

describe('names and a quiet console', () => {
  let localCalls, library, experiments, localJobs
  async function loadLocal() {
    vi.resetModules()
    delete window.__TRACEHARNESS_DATA__
    vi.doMock('../../environment', () => environmentFor('local', true))
    return (await import('./harness-composer')).HarnessComposer
  }
  beforeEach(() => {
    localCalls = []; library = new Map(); experiments = false; localJobs = []
    vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
      const method = opts.method || 'GET'
      const body = opts.body ? JSON.parse(opts.body) : null
      localCalls.push({ url, method, body })
      if (url === '/api/runner/catalog') return localJson({ ...LOCAL_CATALOG(), experiments_available: experiments })
      if (url === '/api/runner/experiments') return experiments ? localJson({ experiments: [] }) : localJson({ detail: 'Not found.' }, 404)
      if (url === '/api/runner/preflight') return localJson({ ok: true, issues: [], manifest_sha256: 'b'.repeat(64), manifest: { ...body.configuration, runtime_version: '0.5.3', local: { results_dir: 'harness_runs', enforced_limits: ['max_steps'] } } })
      if (url === '/api/runner/jobs' && method === 'GET') return localJson({ jobs: localJobs })
      if (url === '/api/runner/jobs' && method === 'POST') {
        const job = { id: 'd'.repeat(40), status: 'succeeded', created_at: 1794891036, grade: 'passed', manifest_sha256: body.manifest_sha256,
          manifest: { runtime_id: 'traceharness', model_id: 'mock', task_id: body.configuration.task_id }, issues: [], artifacts: [], usage: { input_tokens: 10, output_tokens: 5, cost_usd: 0 } }
        localJobs = [job]
        return localJson({ job })
      }
      if (url === '/api/shallow/catalog') return localJson({ harnesses: catalogCards })
      if (url === '/api/shallow/harnesses' && method === 'GET') return localJson({ harnesses: [...library.values()], loaded: true, unconfirmed: [] })
      if (url === '/api/shallow/compile') return localJson(compiled(body))
      if (url === '/api/shallow/wizard') { const c = compiled(body); library.set(c.harness.id, c.harness); return localJson({ ...c, stored: true }) }
      return localJson({ detail: 'Not found.' }, 404)
    }))
  })
  afterEach(() => { vi.doUnmock('../../environment'); vi.resetModules() })
  const harnessOptions = () => { ensureSetup(); const input = screen.getByRole('combobox', { name: 'Harness', exact: true }); fireEvent.click(input); return within(screen.getByRole('listbox', { name: 'Harness options', exact: true })) }

  it('asks the runner for saved experiments only once its catalog says it keeps them: no 404 for the console', async () => {
    const Local = await loadLocal()
    render(<Local />); await catalogReady()
    showView('Experiments')
    await new Promise((r) => setTimeout(r, 30))
    expect(localCalls.filter((c) => c.url === '/api/runner/experiments')).toEqual([])
    cleanup(); localCalls = []; experiments = true
    render(<Local />); await catalogReady()
    showView('Experiments')
    await waitFor(() => expect(localCalls.some((c) => c.url === '/api/runner/experiments')).toBe(true))
  })
  it('a saved harness gets a name: the field defaults to "Minimal harness · N steps", and the picker lists it by name', async () => {
    const Local = await loadLocal()
    render(<Local />); await catalogReady()
    const field = screen.getByRole('textbox', { name: 'Harness name', exact: true })
    expect(field.getAttribute('placeholder')).toMatch(/^Minimal harness · \d+ steps$/)
    fireEvent.change(field, { target: { value: 'My careful harness' } })
    const save = screen.getByRole('button', { name: 'Save harness', exact: true })
    await waitFor(() => expect(save.disabled).toBe(false))
    fireEvent.click(save)
    await screen.findByText('Harness saved to this computer. Model, task and run limits remain in this tab.')
    const option = harnessOptions().getByRole('option', { name: /My careful harness/ })
    // the prompt and the content ID stay one look away, in the option's description
    expect(option.textContent).toContain(RECOMMENDED_ID)
    expect(option.textContent).toMatch(/You are|prompt/i)
  })
  it('a harness saved without a name is listed by its default name, not by its prompt text', async () => {
    const Local = await loadLocal()
    render(<Local />); await catalogReady()
    const save = screen.getByRole('button', { name: 'Save harness', exact: true })
    await waitFor(() => expect(save.disabled).toBe(false))
    fireEvent.click(save)
    await screen.findByText('Harness saved to this computer. Model, task and run limits remain in this tab.')
    expect(harnessOptions().getByRole('option', { name: /^Minimal harness · \d+ steps/ })).toBeTruthy()
  })
  it('Mock (offline) says it is free, and a run is named in words with its ID kept in its details', async () => {
    const Local = await loadLocal()
    render(<Local />); await catalogReady()
    choose('Model', 'Mock (offline)')
    expect(screen.getByRole('combobox', { name: 'Model', exact: true }).closest('.rg-hp, [data-el], div').parentElement.textContent).toMatch(/free/)
    choose('Task', 'slugify collapses hyphens incorrectly')
    const review = screen.getByRole('button', { name: 'Review run' })
    await waitFor(() => expect(review.disabled).toBe(false))
    fireEvent.click(review)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Run', exact: true }).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Run', exact: true }))
    const started = await waitFor(() => { const e = document.querySelector('[data-el="run-started"]'); expect(e).toBeTruthy(); return e })
    expect(started.textContent).toContain('Custom TraceHarness harness · Mock (offline) · slugify collapses hyphens incorrectly')
    const details = started.querySelector('details')
    expect(details.open).toBe(false)
    expect(details.textContent).toContain('d'.repeat(40))
    expect(started.querySelector(':scope > :not(details) .rg-hash')).toBeNull()
  })
})

describe('logos in the harness and model pickers', () => {
  const logosIn = (node) => [...node.querySelectorAll('.rg-logo')].map((i) => i.dataset.brand)
  it('an installed agent and the TraceHarness copy of one carry the agent\'s logo; the custom harness does not; each option keeps its name', async () => {
    render(<Composer />); await catalogReady()
    ensureSetup()
    fireEvent.click(screen.getByRole('combobox', { name: 'Harness', exact: true }))
    const opt = (name) => screen.getByRole('option', { name, exact: true })
    expect(logosIn(opt(native('Claude Code')))).toEqual(['claudecode'])
    expect(logosIn(opt(native('Codex')))).toEqual(['codex'])
    expect(logosIn(opt(standIn('Claude Code')))).toEqual(['claudecode'])
    expect(logosIn(opt(standIn('Qwen')))).toEqual(['qwen'])
    expect(logosIn(opt(standIn('Antigravity')))).toEqual(['antigravity'])
    expect(logosIn(opt('Custom TraceHarness harness'))).toEqual([])
    for (const i of screen.getByRole('listbox', { name: 'Harness options' }).querySelectorAll('.rg-logo')) expect(i.getAttribute('aria-hidden')).toBe('true')
    expect(opt(native('Claude Code')).querySelector('strong').textContent).toBe(native('Claude Code'))
  })
  it('a model whose name a rule claims has its logo in the model picker; one no rule claims has none', async () => {
    const base = defaultCatalog()
    catalog = { ...base, models: [...base.models, { id: 'qwen/qwen9-1b', name: 'Qwen9 1B' }],
      runtimes: base.runtimes.map((r) => (r.id === 'traceharness' ? { ...r, model_ids: [...r.model_ids, 'qwen/qwen9-1b'] } : r)) }
    render(<Composer />); await catalogReady()
    ensureSetup()
    fireEvent.click(screen.getByRole('combobox', { name: 'Model', exact: true }))
    expect(logosIn(screen.getByRole('option', { name: 'Qwen9 1B', exact: true }))).toEqual(['qwen'])
    expect(logosIn(screen.getByRole('option', { name: 'Model A', exact: true }))).toEqual([])
  })
})
