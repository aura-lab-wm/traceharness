// @vitest-environment jsdom
/* The dataset badge on every workspace page: one run, a step of it and each answer page carry it too; the Sentinel
   says which data its numbers come from; a dataset's name breaks only after "_" or "-", never inside a word. */
import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, waitFor } from '@testing-library/react'
import { renderRig, resetRig, rigFixture, MINI } from '../../test/rig-testing'
import { workspaceServer } from '../../test/workspace-server'
import { getActive, resetWorkspaces } from './workspaces'
import { resetOpen } from './openWorkspaces'
import { DatasetBadge, DatasetId } from './DatasetBadge'

afterEach(() => { resetWorkspaces(); resetRig(); resetOpen() })

const ID = '20260101-000000-a00000'
const badge = () => document.querySelector('#rig-doc-main [data-el="page-dataset-badge"]')
function runData() {
  const d = rigFixture()
  d[`/results/${MINI}/runs/${ID}`] = { spans: [{ seq: 0, span: 'invoke_agent', status: 'start' }, { seq: 1, span: 'chat', step: 0, tool_calls: [{ name: 'bash', arguments: { command: 'ls' } }] },
    { seq: 2, span: 'execute_tool', 'gen_ai.tool.name': 'bash', status: 'ok' }, { seq: 3, span: 'grade', visible: true, hidden: true, strong: true }], summary: {} }
  return d
}

describe('the badge on the pages that draw their own header', () => {
  it.each([[`run:${ID}`], [`run:${ID}:s1`]])('%s', async (spec) => {
    renderRig(`#/rig/${spec}`, { data: runData() })
    const b = await waitFor(() => { const x = badge(); expect(x).toBeTruthy(); return x })
    expect(b.querySelector('.rg-dsb').textContent).toContain(MINI)
  })
  it.each(['variable', 'grader', 'repeats', 'outcomes', 'leak', 'run', 'sentinel', 'report', 'next'])('q:mini:%s', (qid) => {
    renderRig(`#/rig/q:${MINI}:${qid}`)
    expect(badge(), qid).toBeTruthy()
    expect(badge().querySelector('.rg-dsb').textContent).toContain(MINI)
  })
})

describe('the Sentinel page', () => {
  it('names the data its numbers come from, not the workspace\'s', async () => {
    const server = workspaceServer({ mock_ctl: { runs: 2, tasks: 1, models: 1, harnesses: 1, source: { kind: 'recorded', via: 'runner' } } })
    const doc = server.add('mock_ctl', 'Mock board', { pins: [], notes: [] })
    const data = rigFixture()
    // the trained model the page reads, as /api/sentinel gives it
    data['/sentinel'] = { ...data['/sentinel'], model: { names: [], w: [], b: 0, meta: { name: 'mini_model', trained: true, sources: [`data/runs/${MINI}`], n_runs: 16, n_examples: 40, folds: 5, fail_rate: 0.25, operating_points: [] } } }
    renderRig(`#/rig/sentinel?w=${doc.id}`, { data, fetchImpl: server.fetch })
    await waitFor(() => expect(getActive().status).toBe('ready'))
    const b = await waitFor(() => { const x = badge(); expect(x).toBeTruthy(); return x })
    expect(b.querySelector('.rg-dsb').textContent).toContain(MINI)
    expect(b.textContent).not.toContain('mock_ctl ·')
    expect(b.querySelector('[data-el="badge-numbers-from"]').textContent).toMatch(/numbers here come from/i)
    expect(b.textContent).toContain('mini_model')
    expect(b.textContent).toContain('not mock_ctl')
  })
})

describe('dataset names break only after _ or -', () => {
  it('the id carries a break chance after each _ and - and nowhere else', () => {
    const { container } = render(<DatasetId dir="llma4se_live-v2" />)
    const html = container.innerHTML
    expect(html).toBe('<span class="rg-dsid">llma4se_<wbr>live-<wbr>v2</span>')
  })
  it('the badge uses it', () => {
    const { container } = render(<DatasetBadge dir="llma4se_live" kind="recorded" />)
    expect(container.querySelector('.rg-dsb-id .rg-dsid wbr')).toBeTruthy()
  })
  it('no stylesheet lets a dataset id break anywhere', () => {
    const css = readFileSync(join(__dirname, 'rig.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = (css.match(/\.rg-dsb-id\{([^}]*)\}/) || [])[1] || ''
    expect(rule).not.toMatch(/overflow-wrap:anywhere|word-break:break-all/)
    expect(css).toMatch(/\.rg-dsid\{[^}]*overflow-wrap:normal/)
    // a part too long to sit beside the kind moves the kind under the name instead of cutting it
    expect((css.match(/\.rg-dsb\{([^}]*)\}/) || [])[1]).toMatch(/flex-wrap:wrap/)
    expect(rule).toMatch(/min-width:min-content/)
  })
})
