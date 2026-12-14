// @vitest-environment jsdom
/* A menu opens above the page, placed at its button, so no card, table or scrolling box can cut it off; it still
   behaves as part of its button: a click on an item runs it, Escape and a click outside close it, arrows move. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Menu } from './primitives'

afterEach(cleanup)

function Boxed({ onDelete }) {
  return (
    <div className="rig">
      <div data-testid="clip" style={{ overflow: 'hidden', height: 20 }}>
        <Menu label="More" buttonLabel="More for Study" items={[{ label: 'Rename', onClick: () => {} }, { label: 'Delete', onClick: onDelete }]} />
      </div>
      <p data-testid="outside">elsewhere</p>
    </div>
  )
}

describe('a menu in a clipping box', () => {
  it('opens its list outside the box, fixed at its button, and an item still runs', () => {
    const del = vi.fn()
    render(<Boxed onDelete={del} />)
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'More for Study' })) })
    const list = screen.getByRole('menu')
    expect(screen.getByTestId('clip').contains(list)).toBe(false)
    expect(list.closest('.rig')).toBeTruthy()
    expect(list.style.position).toBe('fixed')
    act(() => { fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' })) })
    expect(del).toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })
  it('arrows move between items, Escape closes and returns to the button, a click outside closes', () => {
    render(<Boxed onDelete={() => {}} />)
    const btn = screen.getByRole('button', { name: 'More for Study' })
    act(() => { fireEvent.click(btn) })
    expect(document.activeElement.textContent).toBe('Rename')
    act(() => { fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' }) })
    expect(document.activeElement.textContent).toBe('Delete')
    act(() => { fireEvent.keyDown(document.activeElement, { key: 'Escape' }) })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(btn)
    act(() => { fireEvent.click(btn) })
    act(() => { fireEvent.mouseDown(screen.getByTestId('outside')) })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
