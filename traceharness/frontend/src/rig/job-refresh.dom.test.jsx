// @vitest-environment jsdom
/* A Run setup job changes what is on disk. The shell watches every job it sees in /jobs; once one ends, the
   dataset list and that dataset's answers are read again, so the new dataset and its runs show without a reload.
   Nothing is listed when a job starts (a dataset is listed once its index.jsonl exists). */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../test/rig-testing'
import { invalidate } from './data'

afterEach(() => resetRig())
const M1 = 'acme/alpha-1'
const el = (c, name) => c.querySelector(`[data-el~="${name}"]`)
const fixture = () => ({ ...rigFixture(), '/models': { models: [{ id: M1, price_in: 1, price_out: 2 }], observed: {} } })
const newRow = { name: 'mini_new', runs: 6, harnesses: ['baseline'], models: [M1], tasks: ['t1', 't2'], pass_rate: 1, updated: '2026-01-03T00:00:00Z' }

/** A small server: POST /jobs starts job-7, /jobs and /overview answer whatever the test set last. */
function server(f) {
  const s = { jobs: [], overview: f['/overview'], runs: {}, requests: [] }
  const ok = (body) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => body })
  s.fetch = vi.fn(async (url, opts) => {
    const method = (opts && opts.method) || 'GET'
    const path = String(url).replace(/^\/api/, '')
    s.requests.push({ path, method })
    if (method === 'POST' && path === '/jobs') { s.jobs = [{ id: 'job-7', out: 'mini_new', status: 'queued', done: 0, total: 6, running: [] }]; return ok(s.jobs[0]) }
    if (path === '/jobs') return ok(s.jobs)
    if (path === '/overview') return ok(s.overview)
    if (s.runs[path]) return ok(s.runs[path])
    return { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'not here' }) }
  })
  return s
}
const reads = (s, path) => s.requests.filter((r) => r.method === 'GET' && r.path === path).length
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })

describe('a launched job refreshes what lists datasets and runs', () => {
  it('reads the overview again once the launched job finishes, then offers the new dataset', async () => {
    const f = fixture()
    const s = server(f)
    const { container } = renderRig('#/rig/an:mini:setup', { data: f, fetchImpl: s.fetch })
    fireEvent.click(screen.getByRole('button', { name: 'Launch 6 runs' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start 6 runs' })) })
    await settle()
    expect(reads(s, '/overview')).toBe(0)
    // the job runs, then ends; the next /jobs answer says so
    s.jobs = [{ ...s.jobs[0], status: 'running', done: 2 }]
    await act(async () => { invalidate('/jobs') }); await settle()
    expect(reads(s, '/overview')).toBe(0)                     // still running: nothing is read yet
    s.jobs = [{ ...s.jobs[0], status: 'finished', done: 6 }]
    s.overview = { ...f['/overview'], results: [...f['/overview'].results, newRow] }
    await act(async () => { invalidate('/jobs') }); await settle()
    expect(reads(s, '/overview')).toBe(1)                     // finished
    expect(within(el(container, 'launch-result')).getByRole('button', { name: 'Open mini_new' })).toBeTruthy()
  })

  it('a job that adds runs to a dataset already open drops that dataset\'s runs too', async () => {
    const f = fixture()
    const s = server(f)
    s.runs['/results/mini/runs'] = f['/results/mini/runs']
    renderRig('#/rig/an:mini:setup', { data: f, fetchImpl: s.fetch })
    await settle()
    s.jobs = [{ id: 'job-9', out: 'mini', status: 'running', done: 0, total: 2, running: [] }]
    await act(async () => { invalidate('/jobs') }); await settle()
    const before = reads(s, '/results/mini/runs')
    s.jobs = [{ ...s.jobs[0], status: 'finished', done: 2 }]
    await act(async () => { invalidate('/jobs') }); await settle()
    expect(reads(s, '/results/mini/runs')).toBe(before + 1)
  })

  it('a job that ended between two answers (never seen running) still refreshes its dataset', async () => {
    const f = fixture()
    const s = server(f)
    renderRig('#/rig/an:mini:setup', { data: f, fetchImpl: s.fetch })
    await settle()
    s.jobs = [{ id: 'job-3', out: 'mini_new', status: 'finished', done: 2, total: 2, running: [] }]
    s.overview = { ...f['/overview'], results: [...f['/overview'].results, newRow] }
    await act(async () => { invalidate('/jobs') }); await settle()
    expect(reads(s, '/overview')).toBe(1)
  })

  it('jobs that had ended before the page opened read nothing again', async () => {
    const f = fixture()
    const s = server(f)
    s.jobs = [{ id: 'job-1', out: 'mini', status: 'finished', done: 2, total: 2, running: [] }]
    const unprimed = Object.fromEntries(Object.entries(f).filter(([k]) => k !== '/jobs'))
    renderRig('#/rig/an:mini:setup', { data: unprimed, fetchImpl: s.fetch })
    await settle()
    expect(reads(s, '/jobs')).toBeGreaterThan(0)
    expect(reads(s, '/overview')).toBe(0)
  })
})
