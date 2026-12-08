// @vitest-environment jsdom
/* A run's recorded harness is shown once, in Analysis, not under every run: the run page names its harness as a
   link to the Model × harness page with the run's cell selected, and says so only when this run's snapshot differs
   from the other runs of its harness under its model. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, miniRuns, MINI } from '../../test/rig-testing'
import { makeSel, parseHash } from './route'
import { harnessDiffers } from './FamilyConfigurations'

afterEach(resetRig)

const ID3 = '20260101-000000-a00003'
const M1 = 'acme/alpha-1'
const HARNESS = { id: 'baseline', tools: ['read_file', 'submit'], max_steps: 20 }
const base = { run_id: ID3, task_id: 't2', harness_id: 'baseline', 'gen_ai.request.model': M1 }
const spans = [
  { ...base, seq: 0, span: 'invoke_agent', status: 'start', harness: HARNESS, harness_hash: 'e2fb4042aa89' },
  { ...base, seq: 1, span: 'chat', tool_calls: [{ name: 'read_file' }] },
  { ...base, seq: 2, span: 'execute_tool', 'gen_ai.tool.name': 'read_file', args: { path: 'a.py' }, status: 'ok' },
  { ...base, seq: 3, span: 'grade', hidden: false },
  { ...base, seq: 4, span: 'invoke_agent', status: 'end', exit_reason: 'submitted' },
]
const summaryOf = (id) => miniRuns().find((r) => r.run_id === id)
const versionsPath = `/harness/versions?dir=${MINI}`
const snapshot = (id, config, runIds, source = 'ledger') => ({ id, config, run_ids: runIds, source, runtime: null })
const ids = (model, harness) => miniRuns().filter((r) => r.model === model && r.harness_id === harness).map((r) => r.run_id)

function data(versions) {
  const d = { ...rigFixture(), [`/results/${MINI}/runs/${ID3}`]: { summary: summaryOf(ID3), spans, patch: '', messages: [], issue: '', replay: [] } }
  if (versions) d[versionsPath] = { versions }
  return d
}
// alpha-1's baseline runs split over two recorded snapshots, ID3 in the second
function split(source = 'ledger') {
  const mine = ids(M1, 'baseline')
  const [first, ...rest] = mine
  return [{ harness_id: 'baseline', hash: 'e2fb4042aa89', runs: mine.length, models: [M1],
    recorded_configurations: [snapshot('one', { ...HARNESS, max_steps: 6 }, [first], source), snapshot('two', HARNESS, rest, source)] }]
}
const link = () => document.querySelector('[data-el="run-harness-link"]')
const differs = () => document.querySelector('[data-el="run-harness-differs"]')

describe('a run page and its recorded harness', () => {
  it('has no recorded harness block', () => {
    renderRig(`#/rig/run:${ID3}`, { data: data() })
    expect(document.querySelector('[aria-label="Recorded harness"]')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Full harness JSON' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Fork recorded harness/ })).toBeNull()
  })

  it('names its harness as a link that opens Analysis with the run\'s cell selected', () => {
    renderRig(`#/rig/run:${ID3}`, { data: data() })
    expect(link().textContent).toContain('baseline')
    act(() => { fireEvent.click(link()) })
    const st = parseHash(location.hash)
    const pane = st.panes[st.focus]
    expect(pane.tabs[pane.active]).toMatch(/^an:mini:family/)
    expect(st.sel).toBe(makeSel('cell', M1, 'baseline'))
    expect(document.querySelector('[data-el="inspector"]')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Agent and harness configuration' })).toBeTruthy()
  })

  it('opens the grid with every model shown, even when the grid last had another model picked', () => {
    renderRig(`#/rig/an:mini:family:::mf.acme/beta-2`, { data: data() })
    expect(document.querySelector('[data-el="family-matrix"]')).toBeTruthy()
    act(() => { location.hash = `#/rig/run:${ID3}`; window.dispatchEvent(new HashChangeEvent('hashchange')) })
    act(() => { fireEvent.click(link()) })
    expect(document.querySelector('[data-el="inspector"]')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Agent and harness configuration' })).toBeTruthy()
  })

  it('links with the cell in its address, so the link can be copied', () => {
    renderRig(`#/rig/run:${ID3}`, { data: data() })
    expect(link().getAttribute('href')).toContain(`sel=${makeSel('cell', M1, 'baseline')}`)
  })

  it('says when this run\'s recorded harness differs from the other runs of its harness under its model', () => {
    renderRig(`#/rig/run:${ID3}`, { data: data(split()) })
    expect(differs().textContent).toBe('This run\'s recorded harness differs from other runs of baseline under alpha-1.')
    expect(differs().querySelector('a').getAttribute('data-spec')).toBe(link().getAttribute('data-spec'))
  })

  it('says nothing when every run of the harness shares one snapshot, or the snapshots are reconstructions', () => {
    const one = [{ harness_id: 'baseline', hash: 'e2fb4042aa89', runs: 4, models: [M1], recorded_configurations: [snapshot('one', HARNESS, ids(M1, 'baseline'))] }]
    renderRig(`#/rig/run:${ID3}`, { data: data(one) })
    expect(link()).toBeTruthy()
    expect(differs()).toBeNull()
    resetRig()
    renderRig(`#/rig/run:${ID3}`, { data: data(split('importer-reconstructed')) })
    expect(differs()).toBeNull()
  })
})

describe('a link to a cell the grid does not show', () => {
  it('opens the page without an inspector or an error, for a model not in the dataset', () => {
    renderRig(`#/rig/an:mini:family?sel=${makeSel('cell', 'acme/gone-9', 'baseline')}`, { data: data() })
    expect(document.querySelector('[data-el="family-matrix"]')).toBeTruthy()
    expect(document.querySelector('[data-el="inspector"]')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('and for a model the model picker filters out', () => {
    renderRig(`#/rig/an:mini:family:::mf.acme/beta-2?sel=${makeSel('cell', M1, 'baseline')}`, { data: data() })
    expect(document.querySelector('[data-el="family-matrix"]')).toBeTruthy()
    expect(document.querySelector('[data-el="inspector"]')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('harnessDiffers', () => {
  it('counts only snapshots TraceHarness recorded', () => {
    expect(harnessDiffers({ variants: [{ source: 'ledger', runIds: ['a'] }, { source: 'ledger', runIds: ['b'] }] }, 'a')).toBe(true)
    expect(harnessDiffers({ variants: [{ source: 'importer-reconstructed', runIds: ['a'] }, { source: 'importer-reconstructed', runIds: ['b'] }] }, 'a')).toBe(false)
    expect(harnessDiffers({ variants: [{ source: 'ledger', runIds: ['a', 'b'] }] }, 'a')).toBe(false)
  })
  it('is false for a run in no snapshot, a reconstructed run beside ledger ones, and no cohort', () => {
    const two = { variants: [{ source: 'ledger', runIds: ['a'] }, { source: 'ledger', runIds: ['b'] }, { source: 'captured', runIds: ['c'] }] }
    expect(harnessDiffers(two, 'z')).toBe(false)
    expect(harnessDiffers(two, 'c')).toBe(false)
    expect(harnessDiffers(null, 'a')).toBe(false)
    expect(harnessDiffers({ variants: [] }, 'a')).toBe(false)
  })
})
