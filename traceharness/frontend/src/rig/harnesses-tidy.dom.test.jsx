// @vitest-environment jsdom
/* The Harnesses section tidied (Dec 2026): Build a harness is the one way in to make a harness (six questions, an
   app's copy, a preset or a blank stack), the early-warning model is named for what it does, and One run and
   Machines each say where their model runs. Every value here is invented. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../test/rig-testing'
import { parseHash } from './route'

afterEach(resetRig)
const tabs = () => parseHash(location.hash).panes.flatMap((p) => p.tabs)

describe('the Harnesses section', () => {
  it('Build a harness offers six questions and an app\'s copy as starts, and each opens its page', async () => {
    const answers = { '/api/blocks/catalog': { harnesses: [] }, '/api/blocks/palette': { tools: [], types: [], blank: [{ type: 'model' }] } }
    const fetchImpl = async (url) => {
      const body = answers[String(url).split('?')[0]]
      return { ok: !!body, status: body ? 200 : 404, statusText: '', headers: { get: () => 'application/json' }, json: async () => body || { detail: 'not primed' } }
    }
    renderRig('#/rig/blocks', { data: rigFixture(), fetchImpl })
    const starts = await waitFor(() => { const s = document.querySelector('[data-el="harness-starts"]'); expect(s).toBeTruthy(); return s })
    const links = [...starts.querySelectorAll('a, button')].map((x) => x.textContent)
    expect(links).toEqual(['Answer six questions', 'Change only an app\'s prompt'])
    act(() => { fireEvent.click([...starts.querySelectorAll('a, button')][0]) })
    await waitFor(() => expect(tabs()).toContain('shallowWizard'))
  })

  it('the early-warning model is named for what it does', async () => {
    renderRig('#/rig/sentinel')
    await waitFor(() => expect(document.querySelector('h1').textContent).toContain('Early warning (Sentinel)'))
  })

  it('One run says its model is a cloud one with your key, and points to Machines for one on your own GPU', async () => {
    renderRig('#/rig/harnesses')
    const line = await waitFor(() => { const l = document.querySelector('[data-el="harness-where"]'); expect(l).toBeTruthy(); return l })
    expect(line.textContent).toContain('a cloud model')
    expect(line.textContent).toContain('your own GPU')
    act(() => { fireEvent.click(line.querySelector('a, button')) })
    await waitFor(() => expect(tabs().some((t) => t.startsWith('machine'))).toBe(true))
  })
})
