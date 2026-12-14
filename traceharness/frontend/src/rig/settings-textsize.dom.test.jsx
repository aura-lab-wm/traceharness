// @vitest-environment jsdom
/* Settings › Appearance › Text size: a choice for this browser, kept, and put on the page root. */
import { afterEach, describe, expect, it } from 'vitest'
import { act, fireEvent, within } from '@testing-library/react'
import { renderRig, resetRig } from '../../test/rig-testing'

afterEach(resetRig)

describe('Text size in Settings', () => {
  it('sets the size for the whole console, keeps it, and starts at 100%', () => {
    renderRig('#/rig/settings')
    const seg = document.querySelector('[data-el="text-size"]')
    expect(within(seg).getByRole('button', { name: '100%', pressed: true })).toBeTruthy()
    act(() => { fireEvent.click(within(seg).getByRole('button', { name: '125%' })) })
    expect(localStorage.getItem('rig.textSize')).toBe('125')
    expect(document.querySelector('.rig').getAttribute('data-rig-text')).toBe('125')
    resetRig()
    renderRig('#/rig/settings', { storage: { 'rig.textSize': '150' } })
    expect(document.querySelector('.rig').getAttribute('data-rig-text')).toBe('150')
  })
})
