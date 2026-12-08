// @vitest-environment jsdom
/* The screenshot of a computer-use step: the marker sits where the importer says the click was (no rescaling here),
   Before/After switch files, the close-up stays inside the picture, and a missing file says so. */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen as dom } from '@testing-library/react'
import { StepScreen, closeBox, elementCaption, screenUrl, verbOf, whatOf, usePreload } from './StepScreen'
import { renderHook } from '@testing-library/react'

afterEach(cleanup)

const SHOT = { before: 'step0003.png', after: 'step0004.png', click: { x: 1890, y: 139.5 }, drag_from: null, image: [1920, 1080], target: 'LICENSES & IDS menu item', action: 'click' }
const view = (s = SHOT) => render(<div className="rig"><StepScreen dir="osw sample" runId="r/1" screen={s} /></div>)
const files = (c) => [...c.querySelectorAll('image')].map((i) => i.getAttribute('href'))

describe('StepScreen', () => {
  it('shows the before picture first, with the marker at the recorded pixel', () => {
    const { container } = view()
    expect(files(container)[0]).toBe(screenUrl('osw sample', 'r/1', 'step0003.png'))
    expect(files(container)[0]).toBe('/api/results/osw%20sample/runs/r%2F1/screens/step0003.png')
    const ring = container.querySelector('.rg-ss-svg:not(.close) .dot')
    expect([ring.getAttribute('cx'), ring.getAttribute('cy')]).toEqual(['1890', '139.5'])
    expect(container.querySelector('.rg-ss-svg:not(.close)').getAttribute('viewBox')).toBe('0 0 1920 1080')
    expect(dom.getByText(/Clicked at/).textContent).toMatch('(1,890, 139.5) in a 1920 × 1080 picture')
    expect(container.querySelector('[data-el="step-screen-target"]').textContent).toBe('LICENSES & IDS menu item')
  })

  it('switches to the after picture', () => {
    const { container } = view()
    fireEvent.click(dom.getByRole('button', { name: 'After' }))
    expect(files(container).every((f) => f.endsWith('step0004.png'))).toBe(true)
    expect(dom.getByText(/After: the screen after this action ran/)).toBeTruthy()
  })

  it('has no switch when only one picture exists (the first OSWorld step has no before), and says why', () => {
    const { container } = view({ ...SHOT, before: null })
    expect(dom.queryByRole('group', { name: 'Which screenshot' })).toBeNull()
    expect(files(container)[0]).toMatch(/step0004\.png$/)
    expect(container.querySelector('[data-el="step-screen-what"]').textContent).toBe('After: the screen after this action ran. No Before picture: the recording did not keep the screen from just before this action.')
  })

  it('names the call when a step shows more than one picture', () => {
    render(<div className="rig"><StepScreen dir="d" runId="r" screen={SHOT} label="click OK button" /></div>)
    expect(dom.getByText('· click OK button')).toBeTruthy()
  })

  it('draws no marker and no close-up for an action without a position', () => {
    const { container } = view({ ...SHOT, click: null, target: null })
    expect(container.querySelector('.dot')).toBeNull()
    expect(container.querySelector('[data-el="step-screen-zoom"]')).toBeNull()
    expect(dom.getByText(/has no screen position/)).toBeTruthy()
  })

  it('falls back to a plain image without a marker when the size is unknown', () => {
    const { container } = view({ ...SHOT, image: null })
    expect(container.querySelector('img.rg-ss-img')).toBeTruthy()
    expect(container.querySelector('.dot')).toBeNull()
    expect(dom.getByText(/picture size unknown/)).toBeTruthy()
  })

  it('says so when the file is missing', () => {
    const { container } = view()
    fireEvent.error(container.querySelector('image'))
    expect(container.querySelector('[data-el="step-screen-lost"]').textContent).toBe("The picture step0003.png is not in this run's screens folder.")
  })

  it('shows the point as the agent wrote it when it was converted', () => {
    const { container } = view({ ...SHOT, click: { x: 128, y: 36 }, image: [1280, 720], recorded: { x: 100, y: 50, space: '0-1000 grid' } })
    expect(container.querySelector('[data-el="step-screen-recorded"]').textContent).toBe(" The agent wrote (100, 50) on its own scale (0-1000 grid); shown here in the picture's pixels.")
    const ring = container.querySelector('.rg-ss-svg:not(.close) .dot')
    expect([ring.getAttribute('cx'), ring.getAttribute('cy')]).toEqual(['128', '36'])
  })

  it('says nothing about conversion when there was none', () => {
    const { container } = view()
    expect(container.querySelector('[data-el="step-screen-recorded"]')).toBeNull()
  })

  it('names the action, and never claims a click it does not know', () => {
    view({ ...SHOT, action: 'scroll' })
    expect(dom.getByText(/Scrolled at/)).toBeTruthy()
    cleanup()
    view({ ...SHOT, action: undefined })
    expect(dom.getByText(/Pointed at/)).toBeTruthy()
    expect(dom.queryByText(/Clicked at/)).toBeNull()
    expect([verbOf('drag'), verbOf('type'), verbOf('right-click'), verbOf('nonsense'), verbOf('constructor')]).toEqual(['Dragged to', 'Typed at', 'Right-clicked at', 'Pointed at', 'Pointed at'])
  })

  it('treats a malformed click as no click', () => {
    const { container } = view({ ...SHOT, click: { x: 'left', y: 5 } })
    expect(container.querySelector('.dot')).toBeNull()
    expect(dom.getByText(/has no screen position/)).toBeTruthy()
  })

  it('encodes the file name in the URL', () => {
    expect(screenUrl('d', 'r', 'a#b.png')).toBe('/api/results/d/runs/r/screens/a%23b.png')
  })

  it('draws the drag start and line', () => {
    const { container } = view({ ...SHOT, action: 'drag', drag_from: { x: 100, y: 200 } })
    expect(container.querySelector('.rg-ss-svg:not(.close) .drag').getAttribute('x1')).toBe('100')
    expect(container.querySelector('[data-el="step-screen-cap"]').textContent).toMatch(/^Dragged from \(100, 200\) to \(1,890, 139\.5\) in a 1920 × 1080 picture\. /)
  })
})

describe('a browser click on an element', () => {
  it('names the element a browser click hit', () => {
    expect(elementCaption('click', "click('149')")).toBe('Clicked element 149; the recording gives no screen position for it.')
    expect(elementCaption('dblclick', 'dblclick("a12")')).toMatch(/^Clicked element a12;/)
    expect(elementCaption('click', "click('#submit > span')")).toBe(null)
    expect(elementCaption('mouse_click', 'mouse_click(10, 20)')).toBe(null)
    expect(elementCaption('fill', "fill('149', 'x')")).toBe(null)
    expect(elementCaption('click', undefined)).toBe(null)
  })
  it('takes only an element id (a number, a frame\'s letters before it), never a bare word such as a button\'s label', () => {
    expect(elementCaption('click', "click('aa5')")).toMatch(/^Clicked element aa5;/)
    expect(elementCaption('click', "click('Submit')")).toBe(null)
    expect(elementCaption('click', "click('submit_button')")).toBe(null)
  })
  it('captions it by its element, not as typing or a key', () => {
    const { container } = render(<div className="rig"><StepScreen dir="d" runId="r" screen={{ ...SHOT, click: null, action: null, target: null }} call={{ name: 'click', args: { code: "click('149')" } }} /></div>)
    expect(container.querySelector('[data-el="step-screen-cap"]').textContent).toBe('Clicked element 149; the recording gives no screen position for it.')
  })
  it('keeps the plain caption for a key with no position', () => {
    const { container } = render(<div className="rig"><StepScreen dir="d" runId="r" screen={{ ...SHOT, click: null, action: null, target: null }} call={{ name: 'press', args: { code: "press('Enter')" } }} /></div>)
    expect(container.querySelector('[data-el="step-screen-cap"]').textContent).toMatch(/has no screen position/)
  })
})

describe('fit', () => {
  it('the picture is never drawn wider than its own pixels', () => {
    const { container } = view()
    const svg = container.querySelector('.rg-ss-svg:not(.close)')
    expect(svg.style.getPropertyValue('--ss-w')).toBe('1920px')
    expect(svg.style.aspectRatio).toBe('1920 / 1080')
  })
  it('the close-up is a thumbnail that opens full size on click, never past its crop', () => {
    const { container } = view()
    const zoom = container.querySelector('[data-el="step-screen-zoom"]')
    expect(zoom.tagName).toBe('BUTTON')
    expect(zoom.getAttribute('aria-expanded')).toBe('false')
    expect(zoom.querySelector('.rg-ss-svg.close').style.getPropertyValue('--ss-w')).toBe('320px')
    fireEvent.click(zoom)
    expect(zoom.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(zoom)
    expect(zoom.getAttribute('aria-expanded')).toBe('false')
  })
})

describe('whatOf', () => {
  it('says what Before and After show, and when After came only later', () => {
    expect(whatOf('before', SHOT)).toBe('the screen just before this action ran')
    expect(whatOf('before', { ...SHOT, before_step: 4 })).toBe('the last screenshot taken, at step 4: no new one was taken for this step, so this is the newest screen the recording has')
    expect(whatOf('before', { ...SHOT, before_step: null })).toBe('the screen just before this action ran')
    expect(whatOf('after', SHOT)).toBe('the screen after this action ran')
    expect(whatOf('after', { ...SHOT, after_later_steps: 1 })).toBe('the next screenshot taken, only after 1 more step also ran')
    expect(whatOf('after', { ...SHOT, after_later_steps: 3, step_calls: 2 })).toBe('the next screenshot taken, only after 3 more steps also ran')
    expect(whatOf('after', { ...SHOT, step_calls: 3 })).toBe('the screen after all 3 actions of this step ran')
    expect(whatOf('after', { ...SHOT, after_later_steps: 'x', step_calls: null })).toBe('the screen after this action ran')
  })
})

describe('usePreload', () => {
  it('starts loading each picture once and lets go of them when the step changes', () => {
    const made = []
    const Real = globalThis.Image
    globalThis.Image = class { constructor() { made.push(this) } }
    try {
      const { rerender, unmount } = renderHook(({ u }) => usePreload(u), { initialProps: { u: ['/a.png', '/b.png'] } })
      expect(made.map((i) => i.src)).toEqual(['/a.png', '/b.png'])
      rerender({ u: ['/a.png', '/b.png'] })
      expect(made).toHaveLength(2)
      rerender({ u: ['/c.png'] })
      expect(made.map((i) => i.src)).toEqual(['', '', '/c.png'])
      unmount()
      expect(made[2].src).toBe('')
      renderHook(() => usePreload([]))
      expect(made).toHaveLength(3)
    } finally { globalThis.Image = Real }
  })
})

describe('closeBox', () => {
  it('centres on the click and keeps the picture shape', () => {
    expect(closeBox({ x: 960, y: 540 }, [1920, 1080])).toEqual({ x: 800, y: 450, w: 320, h: 180 })
  })
  it('stays inside the picture at the edges', () => {
    expect(closeBox({ x: 1910, y: 5 }, [1920, 1080])).toEqual({ x: 1600, y: 0, w: 320, h: 180 })
    expect(closeBox({ x: 0, y: 1080 }, [1920, 1080])).toEqual({ x: 0, y: 900, w: 320, h: 180 })
  })
  it('shows the whole picture when it is narrower than the close-up', () => {
    expect(closeBox({ x: 50, y: 50 }, [200, 100])).toEqual({ x: 0, y: 0, w: 200, h: 100 })
  })
})
