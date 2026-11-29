// @vitest-environment jsdom
/* From the page the console opens on (My Workspaces), the clicks to what the left list reached before: each counted
   click is a real press, and the thing must be on screen after the last one. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderRig, resetRig } from '../../test/rig-testing'

afterEach(resetRig)

let clicks = 0
const press = (el) => { expect(el).toBeTruthy(); clicks += 1; act(() => { fireEvent.click(el) }) }
const q = (sel) => document.querySelector(sel)
const shown = () => q('.rg-doc').dataset.spec
const start = () => { renderRig('#/rig/'); clicks = 0; expect(shown()).toBe('workspaces') }
const menu = (el) => { press(q('[data-el="nav-new-menu"] button')); press(q(`[data-el="${el}"]`)) }

describe('clicks from My Workspaces', () => {
  it('the dataset list with its pass-rate column: 2 (New workspace, Load existing data)', () => {
    start()
    press(q('[data-el="topbar"] [data-el~="nav-new"]'))
    press(q('[data-el="door-load"]'))
    expect(q('[data-el="dataset-list"] [data-el~="dataset-pass-rate"]')).toBeTruthy()
    expect(clicks).toBe(2)
  })
  it('the dataset list: 2 by the menu too (New workspace ▾, Load existing data)', () => {
    start()
    menu('nav-new-load')
    expect(q('[data-el="dataset-list"] [data-el~="dataset-pass-rate"]')).toBeTruthy()
    expect(clicks).toBe(2)
  })
  it('the Map: 2 (New workspace ▾, Datasets on the Map)', () => {
    start()
    menu('nav-new-map')
    expect(shown()).toBe('canvas')
    expect(clicks).toBe(2)
  })
  it('Import files: 2 (New workspace ▾, Import a file or folder)', () => {
    start()
    menu('nav-new-file')
    expect(shown()).toBe('new:import:file')
    expect(clicks).toBe(2)
  })
  it('Which benchmark?: 2 (New workspace ▾, Which benchmark?)', () => {
    start()
    menu('nav-new-benchmark')
    expect(shown()).toBe('new:import:benchmark')
    expect(clicks).toBe(2)
  })
  it('About TraceHarness (the old Home): 2 (Help, About)', () => {
    start()
    press(screen.getByRole('button', { name: 'Help' }))
    press(screen.getByRole('menuitem', { name: 'About TraceHarness' }))
    expect(shown()).toBe('start')
    expect(clicks).toBe(2)
  })
})
