// @vitest-environment jsdom
/* The Record door and Manage capture write the watcher's times the same way: the reader's own clock, labelled
   "local time", with the date when it is not today. */
import { afterEach, describe, expect, it } from 'vitest'
import { waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture } from '../../../../test/rig-testing'
import { localStamp } from './flow'

afterEach(resetRig)
const pad = (n) => String(n).padStart(2, '0')
const allowDoc = { file: '/x/.traceharness/capture.json', paths: [{ path: '~/.claude/projects', exists: true, default: true }], changes: [], terminal: null,
  defaults: [{ source: 'claude_code', path: '~/.claude/projects', exists: true, listed: true }] }
const T = Math.floor(Date.now() / 1000) - 30
const CAPTURE = { runs_indexed: 0, open_runs: 0, open: [], totals: {}, adapters: ['claude_code'], control: { paused: false }, cursors: {},
  sniffer: { state: 'idle', roots: 1, interval_s: 5, errors: 0, last_tick_at: T } }
const data = () => ({ ...rigFixture(), 'private:/capture/status': CAPTURE, 'private:/capture/runs?limit=25': { rows: [], total: 0 }, 'private:/capture/allowlist': allowDoc })

describe('localStamp', () => {
  it('today: the time and the label; another day: the date first; nothing: a dash', () => {
    const d = new Date(T * 1000)
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    expect(localStamp(T, T * 1000)).toBe(`${time} local time`)
    expect(localStamp(T, T * 1000 + 3 * 86400000)).toBe(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${time} local time`)
    expect(localStamp(0)).toBe('—')
    expect(localStamp(null)).toBe('—')
  })
})

describe('one watcher, one way of writing its time', () => {
  it('the Record door says the last pass in local time, labelled', async () => {
    renderRig('#/rig/new:record', { data: data() })
    await waitFor(() => expect(document.body.textContent).toContain(`last pass ${localStamp(T)}`))
  })
  it('Manage capture says the same last pass the same way', async () => {
    renderRig('#/rig/new:record:manage', { data: data() })
    await waitFor(() => expect(document.body.textContent).toContain(`last pass ${localStamp(T)}`))
  })
})
