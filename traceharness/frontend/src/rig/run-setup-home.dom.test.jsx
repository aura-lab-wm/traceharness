// @vitest-environment jsdom
/* Run setup lives in one place: Harnesses › Experiments, first, above the Experiment matrix (which needs the local
   runner). Its old address lands on it: the section brought into view and the focus on its heading, with the old
   address's dataset in focus, and the section plans runs of that dataset. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../test/rig-testing'

afterEach(() => { resetRig(); vi.restoreAllMocks() })
const el = (id) => document.querySelector(`[data-el~="${id}"]`)
const withModels = () => ({ ...rigFixture(), '/models': { models: [{ id: 'acme/alpha-1', price_in: 0.1, price_out: 0.4 }], observed: {} } })
const spyScroll = () => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function () {}
  return vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
}

describe('Run setup in Harnesses › Experiments', () => {
  it('its old address opens Experiments with the dataset as the condition; the section plans runs of it', async () => {
    spyScroll()
    renderRig('#/rig/an:mini:setup:alpha-1:terse', { data: withModels() })
    await waitFor(() => expect(location.hash).toBe('#/rig/harnesses:view:experiments?c=mini:alpha-1:terse'))
    const sec = el('run-setup-section')
    expect(sec.querySelector('h2').textContent).toBe('Run setup · plan runs of mini')
    expect(within(sec).getByRole('checkbox', { name: /alpha-1/ }).checked).toBe(true)
    expect(sec.querySelector('[data-el~="asking-sentence"]').textContent).toContain('under terse')
  })
  it('its old address lands on Run setup itself: the section in view, the focus on its heading', async () => {
    const into = spyScroll()
    renderRig('#/rig/an:mini:setup', { data: withModels() })
    await waitFor(() => expect(document.activeElement).toBe(el('run-setup-section').querySelector('h2')))
    expect(into.mock.instances).toContain(el('run-setup-section'))
  })
  it('a link already on Experiments opens at the top, the focus on the page title', () => {
    const into = spyScroll()
    renderRig('#/rig/harnesses:view:experiments?c=mini', { data: withModels() })
    expect(into.mock.instances).not.toContain(el('run-setup-section'))
    expect(document.activeElement).not.toBe(el('run-setup-section').querySelector('h2'))
  })
  it('sits above the Experiment matrix, which needs the local runner', () => {
    renderRig('#/rig/harnesses:view:experiments?c=mini', { data: withModels() })
    const sec = el('run-setup-section'), matrix = document.querySelector('[data-tour="experiment-matrix"]')
    expect(sec && matrix).toBeTruthy()
    expect(sec.compareDocumentPosition(matrix) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // nothing above it but the current setup line
    const panel = sec.closest('[data-view="experiments"]')
    expect([...panel.children].slice(0, 2).map((c) => c.getAttribute('data-el'))).toEqual(['current-setup', 'run-setup-section'])
  })
  it('the other Harnesses views do not draw it', () => {
    renderRig('#/rig/harnesses:view:runs?c=mini', { data: withModels() })
    expect(el('run-setup-section')).toBeNull()
  })
  it('switching to another view and back does not bring it into view again', async () => {
    const into = spyScroll()
    renderRig('#/rig/an:mini:setup', { data: withModels() })
    await waitFor(() => expect(document.activeElement).toBe(el('run-setup-section').querySelector('h2')))
    const brought = () => into.mock.instances.filter((x) => x.getAttribute && x.getAttribute('data-el') === 'run-setup-section').length
    const n = brought()
    expect(n).toBeGreaterThan(0)
    act(() => { fireEvent.click(document.querySelector('[data-el="harness-pages"] [data-el~="nav-runner-jobs"]')) })
    act(() => { fireEvent.click(document.querySelector('[data-el="harness-pages"] [data-el~="nav-experiments"]')) })
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    expect(brought()).toBe(n)
  })
})
