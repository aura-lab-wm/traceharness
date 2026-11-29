// @vitest-environment jsdom
/* Enter in the Hugging Face box does what "Preview owner/name" does; search words are left to the search. */
import { afterEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../../test/rig-testing'
import { resetWorkspaces } from '../../workspaces'

const HF = 'acme/tiny-traces'
const INSPECT = {
  dataset: HF, url: `https://huggingface.co/datasets/${HF}`, revision: 'abc123def4567890', license: 'mit', redistributable: true,
  rows: { available: true, total: 10, config: 'default', split: 'train', splits: ['train'], columns: [{ name: 'messages', type: 'list' }], first_rows: [] },
  files: { n_files: 1, total_bytes: 2000, by_type: { '.json': { files: 1, bytes: 2000 } }, unsafe_paths: 0 },
  detected: null, needs: [], default_name: 'hf_acme_tiny_traces', local: { downloaded: false, complete: false, folder: 'acme__tiny-traces' },
}
const data = () => ({ ...rigFixture(), '/hf/catalog': { refreshed: '2026-11-17', datasets: [] }, [`/hf/inspect?dataset=${encodeURIComponent(HF)}`]: INSPECT,
  '/hf/downloads': { downloads: [] }, '/hf/adapters': { adapters: [] }, '/hf/jobs': { jobs: [] } })
const box = () => document.querySelector('[data-el="hf-search"] input')
const preview = () => document.querySelector('[data-el="hf-preview"]')

afterEach(() => { resetWorkspaces(); resetRig() })

describe('Enter in the Hugging Face box', () => {
  it('previews a typed owner/name, as the Preview button does', async () => {
    renderRig('#/rig/new:import', { data: data() })
    await waitFor(() => expect(box()).toBeTruthy())
    fireEvent.change(box(), { target: { value: HF } })
    expect(screen.getByRole('button', { name: `Preview ${HF}` })).toBeTruthy()
    expect(preview()).toBeNull()
    fireEvent.keyDown(box(), { key: 'Enter' })
    await waitFor(() => expect(preview()).toBeTruthy())
  })
  it('does nothing more for search words, which search on their own', async () => {
    renderRig('#/rig/new:import', { data: data() })
    await waitFor(() => expect(box()).toBeTruthy())
    fireEvent.change(box(), { target: { value: 'swe agent' } })
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(preview()).toBeNull()
    expect(document.querySelector('[data-el="hf-pick-one"]')).toBeTruthy()
  })
})
