// @vitest-environment jsdom
/* The Record door's "Run a model": what it sends to POST /api/jobs, when it refuses, and the step to the name once a
   run is written. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../../test/rig-testing'
import { runOutName, isFree, cleanOut } from './flow'

const reply = (status, body) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body })
const MODELS = { models: [{ id: 'mock', available: true, supports_tools: true }, { id: 'openai/gpt-5-mini', available: true, supports_tools: true, price_in: 0.25, price_out: 2 }], observed: {} }

function server({ key = false } = {}) {
  const posts = []
  let job = null
  const fetch = vi.fn(async (url, o = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const method = (o.method || 'GET').toUpperCase()
    if (u === '/jobs' && method === 'POST') {
      const body = JSON.parse(o.body)
      posts.push(body)
      job = { id: 'j1', status: 'running', out: body.out, total: 2, done: 0, running: ['r1'], results: [], errors: [] }
      return reply(200, job)
    }
    if (u === '/jobs') return reply(200, job ? [job] : [])
    if (u === '/settings') return reply(200, { key_present: key })
    if (u === '/models') return reply(200, MODELS)
    if (u === '/overview') {
      if (landed) overviewAfter++
      const ov = rigFixture()['/overview']
      return reply(200, landed ? { ...ov, results: [...ov.results, { name: job.out, runs: 1, harnesses: ['baseline'], models: ['mock'], tasks: ['t1'] }] } : ov)
    }
    return reply(404, { detail: `not served: ${u}` })
  })
  let landed = false
  let overviewAfter = 0
  return { fetch, posts, read: () => overviewAfter, land: () => { landed = true; job = { ...job, done: 1, results: [{ run_id: 'r1', task: 't1', harness: 'baseline', model: 'mock', hidden_pass: true, steps: 7 }] } } }
}
const data = (key = false) => ({ ...rigFixture(), '/models': MODELS, '/settings': { key_present: key }, '/jobs': [] })
const q = (el) => document.querySelector(`[data-el="${el}"]`)
const ready = () => waitFor(() => { expect(q('run-model')).toBeTruthy(); return q('run-model') })
const start = async () => {
  fireEvent.click(q('run-start'))
  const yes = await waitFor(() => { const b = [...document.querySelectorAll('[data-el="run-start"] button')].find((x) => x.textContent.startsWith('Yes, start')); expect(b).toBeTruthy(); return b })
  fireEvent.click(yes)
}

afterEach(resetRig)

describe('names and prices', () => {
  it('names the dataset after the model, never one already here', () => {
    expect(runOutName(['mock'], [])).toBe('mock_runs')
    expect(runOutName(['anthropic/claude-haiku-4.5'], [])).toBe('claude-haiku-4-5_runs')
    expect(runOutName(['mock'], ['mock_runs', 'mock_runs2'])).toBe('mock_runs3')
    expect(runOutName(['mock', 'openai/gpt-5-mini'], [])).toBe('models_runs')
    expect(runOutName([], [])).toBe('model_runs')
    expect(cleanOut('../a b/c')).toBe('abc')
  })
  it('only the mock models are free', () => {
    expect(isFree('mock')).toBe(true)
    expect(isFree('mock-b')).toBe(true)
    expect(isFree('openai/gpt-5-mini')).toBe(false)
  })
})

describe('Run a model', () => {
  it('starts the mock model on the core tasks with one run each, into a new dataset', async () => {
    const srv = server()
    renderRig('#/rig/new:record:run', { data: data(), fetchImpl: srv.fetch })
    await ready()
    expect(q('run-cost').textContent).toMatch(/nothing is billed/)
    await start()
    await waitFor(() => expect(srv.posts).toHaveLength(1))
    expect(srv.posts[0]).toMatchObject({ out: 'mock_runs', models: ['mock'], harnesses: ['baseline'], tasks: ['t1', 't2'], repeats: 1 })
    expect(srv.posts[0].max_cost_usd).toBeUndefined()
  })

  it('starts on the core tasks only, and the suite buttons switch the set', async () => {
    const srv = server()
    const d = data()
    d['/overview'] = { ...d['/overview'], tasks: [{ id: 't1', suite: 'core' }, { id: 't2', suite: 'extended' }] }
    renderRig('#/rig/new:record:run', { data: d, fetchImpl: srv.fetch })
    await ready()
    expect(q('run-sum').textContent).toMatch(/^1 run = 1 × 1 × 1 × 1/)
    fireEvent.click(q('run-suite-full'))
    await waitFor(() => expect(q('run-sum').textContent).toMatch(/^2 runs = 1 × 1 × 2 × 1/))
    await start()
    await waitFor(() => expect(srv.posts).toHaveLength(1))
    expect(srv.posts[0].tasks).toEqual(['t1', 't2'])
  })

  it('a paid model is locked until the key is in Settings', async () => {
    const srv = server()
    renderRig('#/rig/new:record:run', { data: data(false), fetchImpl: srv.fetch })
    await ready()
    const paid = document.querySelector('[data-model="openai/gpt-5-mini"] input')
    expect(paid.disabled).toBe(true)
    expect(q('run-key')).toBeTruthy()
  })

  it('with the key, a paid model sends the spend cap', async () => {
    const srv = server({ key: true })
    renderRig('#/rig/new:record:run', { data: data(true), fetchImpl: srv.fetch })
    await ready()
    fireEvent.click(document.querySelector('[data-model="mock"] input'))
    fireEvent.click(document.querySelector('[data-model="openai/gpt-5-mini"] input'))
    await waitFor(() => expect(q('run-cap')).toBeTruthy())
    expect(q('run-cost').textContent).toMatch(/stops once the runs' cost reaches \$2\.00/)
    await start()
    await waitFor(() => expect(srv.posts).toHaveLength(1))
    expect(srv.posts[0]).toMatchObject({ models: ['openai/gpt-5-mini'], max_cost_usd: 2, out: 'gpt-5-mini_runs' })
  })

  it('a model served on a machine runs with no key and no spend cap', async () => {
    const srv = server()
    const d = data(false)
    const served = { id: 'gpu1/qwen2.5-coder:7b', tier: 'served', available: true, supports_tools: true, price_in: 0, price_out: 0 }
    d['/models'] = { ...MODELS, models: [...MODELS.models, served] }
    renderRig('#/rig/new:record:run', { data: d, fetchImpl: srv.fetch })
    await ready()
    const row = document.querySelector('[data-model="gpu1/qwen2.5-coder:7b"]')
    expect(row.textContent).toContain('$0 · on gpu1, no key')
    expect(row.querySelector('input').disabled).toBe(false)
    fireEvent.click(document.querySelector('[data-model="mock"] input'))
    fireEvent.click(row.querySelector('input'))
    await waitFor(() => expect(q('run-cost').textContent).toMatch(/runs on gpu1/))
    expect(q('run-cap')).toBeNull()
    await start()
    await waitFor(() => expect(srv.posts).toHaveLength(1))
    expect(srv.posts[0].models).toEqual(['gpu1/qwen2.5-coder:7b'])
    expect(srv.posts[0].max_cost_usd).toBeUndefined()
  })

  it('a Sentinel that asks an LLM with the lab key is named as the one thing billed', async () => {
    const d = data(true)
    const served = { id: 'gpu1/qwen2.5-coder:7b', tier: 'served', available: true, supports_tools: true, price_in: 0, price_out: 0 }
    d['/models'] = { ...MODELS, models: [...MODELS.models, served] }
    const sentinel = { enabled: true, llm: { enabled: true, model: 'openai/gpt-5-mini', max_calls: 4 } }
    d['/overview'] = { ...d['/overview'], harnesses: d['/overview'].harnesses.map((h) => (h.id === 'baseline' ? { ...h, sentinel } : h)) }
    renderRig('#/rig/new:record:run', { data: d, fetchImpl: server({ key: true }).fetch })
    await ready()
    fireEvent.click(document.querySelector('[data-model="mock"] input'))
    fireEvent.click(document.querySelector('[data-model="gpu1/qwen2.5-coder:7b"] input'))
    await waitFor(() => expect(q('run-cost').textContent).toMatch(/runs on gpu1/))
    expect(q('run-cost').textContent).not.toContain('Nothing is billed')
    expect(q('run-cost').textContent).toContain("baseline's Sentinel asks openai/gpt-5-mini, with the lab key, up to 4 times a run")
  })

  it('refuses a dataset name that is already here', async () => {
    const srv = server()
    renderRig('#/rig/new:record:run', { data: data(), fetchImpl: srv.fetch })
    await ready()
    fireEvent.change(q('run-out'), { target: { value: 'mock_ctl' } })
    await waitFor(() => expect(q('run-out-exists')).toBeTruthy())
    expect(document.querySelector('[data-el="run-start"]').disabled).toBe(true)
  })

  it('once started, the choices are locked and the field keeps the dataset the runs go to', async () => {
    const srv = server()
    renderRig('#/rig/new:record:run', { data: data(), fetchImpl: srv.fetch })
    await ready()
    await start()
    await waitFor(() => expect(q('run-state')).toBeTruthy())
    expect(document.querySelector('[data-model="mock"] input').disabled).toBe(true)
    expect(document.querySelector('[data-harness="baseline"] input').disabled).toBe(true)
    expect(document.querySelector('[data-el="run-task"] input').disabled).toBe(true)
    srv.land()
    await waitFor(() => expect(q('run-use').disabled).toBe(false), { timeout: 5000 })
    await waitFor(() => expect(srv.read()).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 50))
    expect(q('run-out').value).toBe('mock_runs')
  })

  it('names the workspace once a run is written, and not before', async () => {
    const srv = server()
    renderRig('#/rig/new:record:run', { data: data(), fetchImpl: srv.fetch })
    await ready()
    await start()
    await waitFor(() => expect(q('run-state')).toBeTruthy())
    expect(q('run-use').disabled).toBe(true)
    srv.land()
    await waitFor(() => expect(q('run-use').disabled).toBe(false), { timeout: 5000 })
    expect(q('run-result').dataset.pass).toBe('1')
    fireEvent.click(q('run-use'))
    await waitFor(() => expect(location.hash).toBe('#/rig/new:name:mock_runs:record'))
  })
})
