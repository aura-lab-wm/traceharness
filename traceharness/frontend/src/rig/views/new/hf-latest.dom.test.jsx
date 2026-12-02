// @vitest-environment jsdom
/* Latest on the Hub: the Hugging Face door lists the Hub's trajectory datasets itself (GET /api/hf/latest), newest
   first, with sort, the tagged-only view, the typed words and Show more; a pick opens its preview; an answer of
   another shape lists nothing rather than breaking the door. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../../test/rig-testing'
import { resetWorkspaces } from '../../workspaces'
import { latestPath, PAGE } from './HfLatest'

const ALL = Array.from({ length: 120 }, (_, i) => ({ id: `acme/traj-${String(i).padStart(3, '0')}`, modified: '2026-12-01T10:00:00.000Z',
  downloads: 1000 - i, likes: i, license: 'mit', redistributable: true, gated: i === 2, size: 'n<1K', formats: ['json'], tagged: i % 2 === 0, why: i % 2 ? ['name'] : ['tag', 'name'] }))
const INSPECT = {
  dataset: 'acme/traj-000', url: 'https://huggingface.co/datasets/acme/traj-000', revision: 'abc123', license: 'mit', redistributable: true,
  rows: { available: false, reason: 'no row viewer' }, files: { n_files: 1, total_bytes: 10, by_type: {}, unsafe_paths: 0 },
  detected: null, refused: 'nothing reads it', needs: [], default_name: 'hf_acme_traj_000', local: { downloaded: false, complete: false, folder: 'acme__traj-000' },
}
const ok = (body) => ({ ok: true, status: 200, statusText: 'OK', headers: { get: () => 'application/json' }, json: async () => body })

function stub({ odd = false } = {}) {
  const asked = []
  const fetchImpl = vi.fn(async (url) => {
    const u = String(url).replace(/^\/api/, '')
    if (u.startsWith('/hf/latest')) {
      const p = new URL('http://x' + u).searchParams
      asked.push(Object.fromEntries(p))
      if (odd) return ok({ status: 'idle' })
      const q = (p.get('q') || '').toLowerCase()
      let rows = ALL.filter((d) => d.id.includes(q)).filter((d) => p.get('match') !== 'tag' || d.tagged)
      if (p.get('sort') === 'likes') rows = [...rows].sort((a, b) => b.likes - a.likes)
      const off = +p.get('offset'), lim = +p.get('limit')
      return ok({ total: rows.length, matched: { tag: rows.filter((d) => d.tagged).length, name: rows.length }, refreshed_at: '2026-12-01T10:30:00Z',
        datasets: rows.slice(off, off + lim) })
    }
    if (u.startsWith('/hf/inspect')) return ok(INSPECT)
    if (u === '/hf/catalog') return ok({ refreshed: '2026-11-17', datasets: [] })
    if (u === '/hf/downloads') return ok({ downloads: [] })
    if (u === '/hf/adapters') return ok({ adapters: [] })
    if (u === '/hf/jobs') return ok({ jobs: [] })
    if (u.startsWith('/hf/search')) return ok({ query: '', datasets: [] })
    if (u.startsWith('/workspaces')) return ok({ workspaces: [] })
    if (u === '/overview') return ok(rigFixture()['/overview'])
    return { ok: false, status: 404, statusText: 'Not Found', headers: { get: () => 'application/json' }, json: async () => ({ detail: 'nope' }) }
  })
  return { asked, fetchImpl }
}
const list = () => document.querySelector('[data-el="hf-latest"]')
const picks = () => [...document.querySelectorAll('[data-el="hf-latest-pick"]')]
const open = async (opts) => {
  const s = stub(opts)
  renderRig('#/rig/new:hf', { data: rigFixture(), fetchImpl: s.fetchImpl })
  await waitFor(() => expect(list()).toBeTruthy())
  return s
}

afterEach(() => { resetWorkspaces(); resetRig() })

describe('the address of a page of the list', () => {
  it('names the sort, the view, the words and the page', () => {
    expect(latestPath()).toBe(`/hf/latest?sort=modified&match=all&offset=0&limit=${PAGE}`)
    expect(latestPath({ sort: 'likes', match: 'tag', q: 'swe agent', offset: 50 })).toBe(`/hf/latest?sort=likes&match=tag&offset=50&limit=${PAGE}&q=swe+agent`)
  })
})

describe('Latest on the Hub', () => {
  it('opens with the newest first page, the counts, the agent-traces tag and gated rows marked, and a pick previews it', async () => {
    const s = await open()
    await waitFor(() => expect(picks().length).toBe(PAGE))
    expect(s.asked[0]).toMatchObject({ sort: 'modified', match: 'all', offset: '0', limit: String(PAGE) })
    expect(document.querySelector('[data-el="hf-latest-count"]').textContent).toMatch(/^120 datasets: 60 tagged agent traces by the Hub, 120 named traj or agent-trace\. Read at 10:30\.$/)
    expect(picks()[0].dataset.id).toBe('acme/traj-000')
    expect(picks()[0].querySelector('[data-el~="hf-tagged"]')).toBeTruthy()
    expect(picks()[1].querySelector('[data-el~="hf-tagged"]')).toBeNull()
    expect(picks()[2].disabled).toBe(true)
    fireEvent.click(picks()[0])
    await waitFor(() => expect(document.querySelector('[data-el="hf-preview"]').dataset.dataset).toBe('acme/traj-000'))
  })
  it('Show more adds the next page, and says how many are left', async () => {
    await open()
    const more = await waitFor(() => { const b = document.querySelector('[data-el="hf-latest-more"]'); expect(b).toBeTruthy(); return b })
    expect(more.textContent).toBe('Show 50 more of 70')
    fireEvent.click(more)
    await waitFor(() => expect(picks().length).toBe(100))
    fireEvent.click(document.querySelector('[data-el="hf-latest-more"]'))
    await waitFor(() => expect(picks().length).toBe(120))
    expect(document.querySelector('[data-el="hf-latest-more"]')).toBeNull()
  })
  it('sorts and narrows it: each choice asks the server again', async () => {
    const s = await open()
    await waitFor(() => expect(picks().length).toBe(PAGE))
    fireEvent.change(document.querySelector('[data-el="hf-latest-sort"]'), { target: { value: 'likes' } })
    await waitFor(() => expect(picks()[0].dataset.id).toBe('acme/traj-119'))
    fireEvent.click(within(document.querySelector('[data-el="hf-latest-match"]')).getByRole('button', { name: 'Tagged agent traces' }))
    await waitFor(() => expect(s.asked.some((a) => a.match === 'tag' && a.sort === 'likes')).toBe(true))
    await waitFor(() => expect(picks().every((p) => p.querySelector('[data-el~="hf-tagged"]'))).toBe(true))
  })
  it('typed words narrow it', async () => {
    const s = await open()
    fireEvent.change(document.querySelector('[data-el="hf-search"] input'), { target: { value: 'traj-11' } })
    await waitFor(() => expect(s.asked.some((a) => a.q === 'traj-11')).toBe(true), { timeout: 2000 })
    await waitFor(() => expect(picks().map((p) => p.dataset.id)).toEqual(Array.from({ length: 10 }, (_, i) => `acme/traj-11${i}`)))
    expect(document.querySelector('[data-el="hf-latest-count"]').textContent).toMatch(/with “traj-11” in the name/)
  })
  it('an answer of another shape lists nothing, and the rest of the door still works', async () => {
    await open({ odd: true })
    await waitFor(() => expect(document.querySelector('[data-el="hf-latest-count"]')).toBeTruthy())
    expect(picks()).toEqual([])
    expect(document.querySelector('[data-el="hf-search"]')).toBeTruthy()
    expect(document.querySelector('[data-el="hf-swe-sample"]')).toBeTruthy()
  })
})
