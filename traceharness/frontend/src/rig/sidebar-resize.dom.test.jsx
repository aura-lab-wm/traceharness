// @vitest-environment jsdom
/* The left sidebar's right edge can be dragged, as in an editor: wider or narrower, and past its narrowest it folds to
   the icon rail; dragged out of the rail it opens again. Arrows do the same from the keyboard, a double-click puts the
   usual width back, and the width is kept. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, waitFor } from '@testing-library/react'
import { renderRig, resetRig } from '../../test/rig-testing'

afterEach(resetRig)

const root = () => document.querySelector('.rig')
const width = () => root().style.getPropertyValue('--rig-side-w')
const nav = () => document.querySelector('.rg-wsnav')
const edge = async () => waitFor(() => { const e = document.querySelector('[data-el="nav-resize"]'); expect(e).toBeTruthy(); return e })
const drag = (el, from, to) => act(() => {
  fireEvent.pointerDown(el, { clientX: from, button: 0 })
  fireEvent.pointerMove(window, { clientX: to })
  fireEvent.pointerUp(window, { clientX: to })
})

describe('the sidebar edge', () => {
  it('drags the sidebar wider, and the width is kept', async () => {
    renderRig('#/rig/harnesses')
    const e = await edge()
    expect(e.getAttribute('role')).toBe('separator')
    drag(e, 220, 300)
    expect(width()).toBe('300px')
    expect(localStorage.getItem('rig.sideW')).toBe('300')
  })

  it('past its narrowest it folds to the icon rail, and dragged out of the rail it opens again', async () => {
    renderRig('#/rig/harnesses')
    drag(await edge(), 220, 60)
    expect(nav().classList.contains('folded')).toBe(true)
    expect(localStorage.getItem('rig.nav')).toBe('folded')
    drag(await edge(), 76, 260)
    expect(nav().classList.contains('folded')).toBe(false)
    expect(width()).toBe('260px')
  })

  it('arrows resize it, Left at the narrowest folds it, and a double-click puts the usual width back', async () => {
    renderRig('#/rig/harnesses', { storage: { 'rig.sideW': '180' } })
    const e = await edge()
    act(() => { fireEvent.keyDown(e, { key: 'ArrowRight' }) })
    expect(width()).toBe('196px')
    act(() => { fireEvent.keyDown(e, { key: 'ArrowLeft' }) })
    expect(width()).toBe('180px')
    act(() => { fireEvent.keyDown(document.querySelector('[data-el="nav-resize"]'), { key: 'ArrowLeft' }) })
    expect(nav().classList.contains('folded')).toBe(true)
    act(() => { fireEvent.doubleClick(document.querySelector('[data-el="nav-resize"]')) })
    expect(nav().classList.contains('folded')).toBe(false)
    expect(width()).toBe('220px')
  })
})
