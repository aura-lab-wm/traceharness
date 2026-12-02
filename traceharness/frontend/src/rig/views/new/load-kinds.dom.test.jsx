// @vitest-environment jsdom
/* The load door and the name step say a dataset's kind the way its badge does: the load door keeps each dataset's
   own badge (Recorded, Imported or Captured), the kind chips count by one definition on Datasets and on the load
   door, and the name step's badge says "Recorded", not "Recorded agents". */
import { afterEach, describe, expect, it } from 'vitest'
import { renderRig, resetRig, rigFixture, MINI } from '../../../../test/rig-testing'

afterEach(resetRig)

/** mini (recorded), mock_ctl (recorded, mock) and one imported from Hugging Face */
function data() {
  const f = rigFixture()
  f['/overview'] = { ...f['/overview'], results: [...f['/overview'].results,
    { name: 'hf_some_set', runs: 3, harnesses: ['baseline'], models: ['acme/alpha-1'], tasks: ['t1'], pass_rate: null, updated: '2026-01-03T00:00:00Z',
      source_kind: 'imported', source_origin: { via: 'huggingface', dataset: 'some/set' } }] }
  return f
}
const chips = (c, el) => [...c.querySelectorAll(`[data-el="${el}"] .rg-filt`)].map((b) => b.textContent.replace(/\s+/g, ' ').trim())

describe('the load door', () => {
  it('says each dataset keeps its own badge, naming the kinds that are here', () => {
    const { container } = renderRig('#/rig/new', { data: data() })
    const b = container.querySelector('[data-el="door-load"] .rg-new-badge')
    expect(b.textContent).toContain('Recorded')
    expect(b.textContent).toContain('Imported')
    expect(b.textContent).not.toMatch(/^Badged Recorded$/)
    // the other two doors make one kind each
    expect(container.querySelector('[data-el="door-files"] .rg-new-badge').textContent).toBe('Badged Imported')
    expect(container.querySelector('[data-el="door-hf"] .rg-new-badge').textContent).toBe('Badged Imported')
    expect(container.querySelector('[data-el="door-record"] .rg-new-badge').textContent).toBe('Badged Captured or Recorded')
  })
  it('counts the kinds as Datasets does: the same chips, the same numbers', () => {
    const home = renderRig('#/rig/home', { data: data() })
    const onHome = chips(home.container, 'dataset-filter')
    resetRig()
    const load = renderRig('#/rig/new:load', { data: data() })
    const onLoad = chips(load.container, 'dataset-filter')
    expect(onHome).toContain('Recorded 2')
    expect(onHome).toContain('Imported 1')
    expect(onLoad).toEqual(onHome)
  })
})

describe('the name step', () => {
  it.each([[MINI], ['mock_ctl']])('%s is badged Recorded', (dir) => {
    const { container } = renderRig(`#/rig/new:name:${dir}:load`, { data: data() })
    const b = container.querySelector('[data-el="new-name-badge"]')
    expect(b.querySelector('.rg-dsb-how').textContent).toBe('Recorded')
  })
  it('an imported dataset is badged Imported', () => {
    const { container } = renderRig('#/rig/new:name:hf_some_set:import', { data: data() })
    expect(container.querySelector('[data-el="new-name-badge"] .rg-dsb-how').textContent).toBe('Imported')
  })
})
