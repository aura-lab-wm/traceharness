// @vitest-environment jsdom
/* The name step suggests a name no workspace has yet, by the rule the server uses when it names one itself
   ("Save as a workspace"): the name, else the name with " 2", " 3", … */
import { afterEach, describe, expect, it } from 'vitest'
import { waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../../../test/rig-testing'
import { workspaceServer, workspaceFetch } from '../../../../test/workspace-server'
import { resetWorkspaces } from '../../workspaces'
import { freeName, NAME_MAX } from './flow'

afterEach(() => { resetWorkspaces(); resetRig() })
const nameBox = () => document.querySelector('[data-el="new-workspace-name"]')

describe('freeName', () => {
  it('keeps a free name, else adds the first free number from 2', () => {
    expect(freeName('Mini', [])).toBe('Mini')
    expect(freeName('Mini', ['Other'])).toBe('Mini')
    expect(freeName('Mini', ['Mini'])).toBe('Mini 2')
    expect(freeName('Mini', ['Mini', 'Mini 2', 'Mini 3'])).toBe('Mini 4')
    expect(freeName('Mini', ['Mini 2'])).toBe('Mini')
  })
  it('cuts a long name so its number still fits, and always ends', () => {
    const long = 'x'.repeat(NAME_MAX)
    expect(freeName(long, [long])).toBe(`${'x'.repeat(NAME_MAX - 2)} 2`)
    expect(freeName(long, [long, `${'x'.repeat(NAME_MAX - 2)} 2`])).toBe(`${'x'.repeat(NAME_MAX - 2)} 3`)
    expect(freeName(long, [long]).length).toBe(NAME_MAX)
  })
})

describe('the name step', () => {
  it('suggests a name that is not taken yet', async () => {
    const srv = workspaceServer({ [MINI]: { runs: 16 } })
    srv.add(MINI, 'Mini')
    srv.add(MINI, 'Mini 2')
    renderRig(`#/rig/new:name:${MINI}:load`, { data: rigFixture(), fetchImpl: workspaceFetch(srv) })
    await waitFor(() => expect(nameBox().value).toBe('Mini 3'))
  })
  it('keeps the plain name when no workspace has it', async () => {
    const srv = workspaceServer({ [MINI]: { runs: 16 } })
    srv.add(MINI, 'Something else')
    renderRig(`#/rig/new:name:${MINI}:load`, { data: rigFixture(), fetchImpl: workspaceFetch(srv) })
    await waitFor(() => expect(srv.requests.some((r) => r.url === '/workspaces' && r.method === 'GET')).toBe(true))
    await waitFor(() => expect(nameBox().value).toBe('Mini'))
  })
})
