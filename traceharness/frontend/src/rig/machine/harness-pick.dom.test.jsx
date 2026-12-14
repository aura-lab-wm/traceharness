// @vitest-environment jsdom
/* The harness picker on a machine's page: the catalog's loops, Edit, and Import from a file or a link. Every value
   here is invented. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { prime, resetCache } from '../data'
import { HarnessPick } from './HarnessPick'

const B = (n) => [{ type: 'prompt', text: `loop ${n}` }]
const CATALOG = { harnesses: [['claude_code', 'Claude Code', 'h1'], ['codex', 'Codex', 'h2'], ['agy', 'agy', 'h2'], ['openhands', 'OpenHands', 'h3'], ['cline', 'Cline', 'h2']]
  .map(([id, name, hash]) => ({ id, name, hash, blocks: B(hash), summary: `${name} summary` })) }
const reply = (status, body) => ({ ok: status < 400, status, statusText: String(status), headers: { get: () => 'application/json' }, json: async () => body })

function server() {
  const posts = []
  vi.stubGlobal('fetch', vi.fn(async (url, o = {}) => {
    const u = String(url).replace(/^\/api/, '')
    const body = o.body ? JSON.parse(o.body) : null
    posts.push([u, body])
    if (u === '/blocks/compile') {
      if (body.blocks.some((b) => b.type === 'bogus')) return reply(400, { detail: 'unknown block type: bogus' })
      const h = `built_${String(JSON.stringify(body.blocks).length).padStart(12, '0')}`
      return reply(200, { ok: true, hash: h.slice(6), harness: { id: h, notes: `started from ${body.preset_id}` }, warnings: [] })
    }
    if (u === '/blocks/fetch') return reply(200, { name: 'shared-swe', blocks: B('linked') })
    return reply(404, { detail: 'not primed' })
  }))
  return posts
}

function mount() {
  const got = []
  function Holder() {
    const [v, setV] = useStateShim(null)
    return <HarnessPick value={v} onChange={(x) => { got.push(x); setV(x) }} />
  }
  render(<Holder />)
  return got
}
import { useState as useStateShim } from 'react'

afterEach(() => { resetCache(); vi.unstubAllGlobals(); localStorage.clear(); document.body.innerHTML = '' })

describe('HarnessPick', () => {
  it('lists each loop once and picks the first, compiled for runs', async () => {
    prime({ '/blocks/catalog': CATALOG })
    const posts = server()
    const got = mount()
    const group = await screen.findByRole('radiogroup', { name: 'Harness' })
    expect(within(group).getAllByRole('radio').map((r) => r.closest('label').querySelector('b').textContent))
      .toEqual(['Claude Code', 'Codex · agy · Cline', 'OpenHands'])
    await waitFor(() => expect(got).toHaveLength(1))
    expect(got[0]).toMatchObject({ label: 'Claude Code', preset_id: 'claude_code' })
    expect(got[0].harness_id).toMatch(/^built_/)
    act(() => { fireEvent.click(within(group).getAllByRole('radio')[1]) })
    await waitFor(() => expect(got).toHaveLength(2))
    expect(posts.at(-1)).toEqual(['/blocks/compile', { blocks: B('h2'), preset_id: 'codex' }])
  })

  it('each name on a card has its own logo, once; a name with no logo of its own has none', async () => {
    prime({ '/blocks/catalog': CATALOG })
    server()
    mount()
    const group = await screen.findByRole('radiogroup', { name: 'Harness' })
    const logos = (i) => [...within(group).getAllByRole('radio')[i].closest('label').querySelectorAll('.rg-logo')].map((x) => x.dataset.brand)
    expect(logos(0)).toEqual(['claudecode'])
    expect(logos(1)).toEqual(['codex', 'antigravity', 'cline'])
    expect(logos(2)).toEqual(['openhands'])
  })

  it('Edit refuses text that is not JSON or not blocks, then keeps a good copy and picks it', async () => {
    prime({ '/blocks/catalog': CATALOG })
    server()
    const got = mount()
    await waitFor(() => expect(got).toHaveLength(1))
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Edit' })) })
    const box = screen.getByRole('textbox', { name: 'Harness blocks (JSON)' })
    act(() => { fireEvent.change(box, { target: { value: '[{' } }) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check and keep' })) })
    expect(document.querySelector('[data-el="mh-edit-error"]').textContent).toContain('not JSON')
    act(() => { fireEvent.change(box, { target: { value: '[{"type": "bogus"}]' } }) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check and keep' })) })
    await waitFor(() => expect(document.querySelector('[data-el="mh-edit-error"]').textContent).toContain('unknown block type: bogus'))
    act(() => { fireEvent.change(screen.getByRole('textbox', { name: 'Name of your copy' }), { target: { value: 'my short loop' } }) })
    act(() => { fireEvent.change(box, { target: { value: JSON.stringify(B('mine')) } }) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check and keep' })) })
    await waitFor(() => expect(got.at(-1)).toMatchObject({ label: 'my short loop', blocks: B('mine') }))
    expect(screen.getByRole('radio', { name: /my short loop/ }).checked).toBe(true)
  })

  it('imports from a link and from a file', async () => {
    prime({ '/blocks/catalog': CATALOG })
    const posts = server()
    const got = mount()
    await waitFor(() => expect(got).toHaveLength(1))
    act(() => { fireEvent.change(screen.getByRole('textbox', { name: 'Link to a harness on Hugging Face or GitHub' }), { target: { value: 'https://huggingface.co/datasets/acme/h/blob/main/swe.json' } }) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Import link' })) })
    await waitFor(() => expect(got.at(-1)).toMatchObject({ label: 'shared-swe' }))
    expect(posts.find(([u]) => u === '/blocks/fetch')[1]).toEqual({ url: 'https://huggingface.co/datasets/acme/h/blob/main/swe.json' })
    const file = new File([JSON.stringify({ blocks: B('file') })], 'from-disk.json', { type: 'application/json' })
    await act(async () => { fireEvent.change(screen.getByLabelText('Import a harness file'), { target: { files: [file] } }) })
    await waitFor(() => expect(got.at(-1)).toMatchObject({ label: 'from-disk', blocks: B('file') }))
  })
})
