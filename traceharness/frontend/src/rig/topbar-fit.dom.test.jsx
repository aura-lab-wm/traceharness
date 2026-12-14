// @vitest-environment jsdom
/* The top bar measures itself: when its places do not fit (large text, a narrow window) it takes the compact form,
   then shows the places as icons with their names on hover, and starts again from the full bar when there is room. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import { renderRig, resetRig } from '../../test/rig-testing'

let room = true
const proto = HTMLElement.prototype
const scrollW = Object.getOwnPropertyDescriptor(proto, 'scrollWidth'), clientW = Object.getOwnPropertyDescriptor(proto, 'clientWidth')
afterEach(() => {
  resetRig(); room = true
  Object.defineProperty(proto, 'scrollWidth', scrollW || { configurable: true, get() { return 0 } })
  Object.defineProperty(proto, 'clientWidth', clientW || { configurable: true, get() { return 0 } })
})
// the places overflow their nav until they are icons: a nav whose items are icons fits
function bar() {
  Object.defineProperty(proto, 'scrollWidth', { configurable: true, get() {
    if (this.getAttribute && this.getAttribute('data-el') === 'main-nav' && !room) return this.querySelector('.rg-top-lbl, .rg-top-it:not(:has(svg))') ? 900 : 300
    return 0 } })
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return this.getAttribute && this.getAttribute('data-el') === 'main-nav' ? 600 : 0 } })
}
const top = () => document.querySelector('[data-el="topbar"]')

describe('the top bar fits itself', () => {
  it('with room it is drawn in full', () => {
    bar(); renderRig('#/rig/workspaces')
    expect(top().className).not.toMatch(/fit-/)
    expect(top().querySelector('[data-el~="nav-harnesses"]').textContent).toBe('Harnesses')
  })
  it('when full it goes compact, then shows the places as icons named on hover, and comes back when there is room', () => {
    room = false; bar(); renderRig('#/rig/workspaces')
    expect(top().classList.contains('fit-2')).toBe(true)
    const h = top().querySelector('[data-el~="nav-harnesses"]')
    expect(h.textContent).toBe('')
    expect(h.querySelector('svg')).toBeTruthy()
    expect(h.getAttribute('data-hint')).toBe('Harnesses')
    expect(h.getAttribute('aria-label')).toBe('Harnesses')
    room = true
    act(() => { fireEvent(window, new Event('resize')) })
    expect(top().className).not.toMatch(/fit-/)
  })
})
