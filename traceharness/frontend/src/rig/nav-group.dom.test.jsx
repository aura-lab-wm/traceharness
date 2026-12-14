// @vitest-environment jsdom
// Overview, Tasks, Runs and My work are a workspace's own pages: they sit in the sidebar beside its pages, under the
// workspace's tab; the top bar holds the shared places.
// Also: the Datasets table's Kind pills fit inside their borders.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import { screen } from '@testing-library/react'
import { renderRig, resetRig } from '../../test/rig-testing'
import { workspaceServer, workspaceFetch } from '../../test/workspace-server'
import { resetWorkspaces } from './workspaces'

afterEach(() => { resetWorkspaces(); resetRig() })
const sectionsIn = (el) => [...el.querySelectorAll('.rg-wsnav-head, .rg-wsnav-sec')].map((s) => s.getAttribute('aria-label'))

describe('a workspace\'s own pages sit in the sidebar, under its tab', () => {
  it('draws Overview, Data, Analysis and My work in the sidebar inside the workspace\'s sheet, beside its pages', async () => {
    const srv = workspaceServer({ mini: { runs: 16 } })
    const w = srv.add('mini', 'Mini study')
    renderRig(`#/rig/ds:mini?w=${w.id}`, { fetchImpl: workspaceFetch(srv) })
    const g = await screen.findByRole('navigation', { name: 'Workspace sections' })
    expect(sectionsIn(g)).toEqual(['Overview', 'Data', 'Analysis', 'My work'])
    const work = document.querySelector('.rg-work')
    expect([...work.children].map((c) => c.getAttribute('data-el') || c.className)).toEqual(['workspace-tabs', 'rg-work-row'])
    expect([...work.querySelector('.rg-work-row').children].map((c) => c.getAttribute('data-el') || c.className)).toEqual(['workspace-sections', 'rg-panes'])
    expect(sectionsIn(document.querySelector('[data-el="topbar"]'))).toEqual([])
  })
  it('no workspace: the bar draws the shared places only; the sidebar holds the dataset\'s pages', () => {
    renderRig('#/rig/ds:mini')
    // My work is the saved workspace's canvas, so a dataset with none has three sections
    expect(sectionsIn(document.querySelector('[data-el="workspace-sections"]'))).toEqual(['Overview', 'Data', 'Analysis'])
    expect([...document.querySelectorAll('[data-el="topbar"] .rg-nav-it')].map((b) => b.getAttribute('data-el'))).toEqual(['nav-workspaces', 'nav-new', 'nav-harnesses', 'nav-machines', 'nav-live', 'nav-learn', 'nav-settings'])
  })
})

describe('the Datasets table\'s Kind pills fit their column', () => {
  const css = readFileSync(join(__dirname, 'views/home.css'), 'utf8')
  it('gives the Kind column room for the widest pill ("Recorded" with its dot)', () => {
    for (const m of css.matchAll(/\.rg-home-c-kind\{width:(\d+)px\}/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(120)
  })
  it('never squeezes a pill below its words', () => {
    expect(css).toMatch(/\.rg-home-kind\{[^}]*flex:none/)
    expect(css).toMatch(/\.rg-home-kind\{[^}]*width:max-content/)
  })
})
