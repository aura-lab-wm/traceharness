// @vitest-environment jsdom
/* A list or panel beside the page can be dragged wider or narrower, the same on every page: the width is kept per
   place, arrows do the same from the keyboard, and a double-click puts the usual width back. A panel on the right
   widens as its edge is dragged left. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { SplitEdge, useSplit } from './split'

afterEach(() => { cleanup(); localStorage.clear() })

function Panes({ side = 'left' }) {
  const [w, setW, reset] = useSplit('demo', { min: 200, max: 500 })
  const edge = <SplitEdge side={side} width={w} onWidth={setW} onReset={reset} min={200} max={500} label="Resize the list" />
  return <div data-testid="box" style={w ? { '--w': `${w}px` } : undefined}>{side === 'left' ? <><nav /> {edge}<main /></> : <><main />{edge}<aside /></>}</div>
}
const box = () => document.querySelector('[data-testid="box"]')
const edge = () => document.querySelector('[role="separator"]')
const drag = (from, to) => act(() => {
  fireEvent.pointerDown(edge(), { clientX: from, button: 0 })
  fireEvent.pointerMove(window, { clientX: to })
  fireEvent.pointerUp(window, { clientX: to })
})

describe('the edge between a list and its page', () => {
  it('drags a list on the left wider, keeps the width, and stays within its bounds', () => {
    localStorage.setItem('rig.split.demo', '300')
    render(<Panes />)
    drag(300, 380)
    expect(box().style.getPropertyValue('--w')).toBe('380px')
    expect(localStorage.getItem('rig.split.demo')).toBe('380')
    drag(380, 900)
    expect(box().style.getPropertyValue('--w')).toBe('500px')
  })
  it('a panel on the right widens as its edge is dragged left', () => {
    localStorage.setItem('rig.split.demo', '300')
    render(<Panes side="right" />)
    drag(900, 840)
    expect(box().style.getPropertyValue('--w')).toBe('360px')
  })
  it('arrows resize it, and a double-click puts the page\'s usual width back', () => {
    localStorage.setItem('rig.split.demo', '300')
    render(<Panes />)
    act(() => { fireEvent.keyDown(edge(), { key: 'ArrowRight' }) })
    expect(box().style.getPropertyValue('--w')).toBe('316px')
    act(() => { fireEvent.doubleClick(edge()) })
    expect(box().style.getPropertyValue('--w')).toBe('')
    expect(localStorage.getItem('rig.split.demo')).toBeNull()
    expect(edge().getAttribute('aria-label')).toBe('Resize the list')
  })

  // .rg-split is the shared two-column layout (primitives.jsx Split): an edge styled under that name made it
  // zero wide on every page built on it
  it('never borrows the shared two-column layout class', () => {
    const { container } = render(<Panes />)
    const wrap = container.querySelector('[role="separator"]').parentElement
    expect(wrap.classList.contains('rg-split')).toBe(false)
    const css = readFileSync(join(process.cwd(), 'src/rig/split.css'), 'utf8')
    expect(css).toContain('.rg-resize')
    expect(css).not.toMatch(/\.rg-split(?![-\w])/)
    // nor does any stylesheet hide the shared layout where it means to hide an edge
    const sheets = readdirSync(join(process.cwd(), 'src/rig'), { recursive: true }).filter((f) => String(f).endsWith('.css'))
    const hiding = sheets.filter((f) => /\.rg-split\{display:none\}/.test(readFileSync(join(process.cwd(), 'src/rig', String(f)), 'utf8')))
    expect(hiding).toEqual([])
  })
})
