import { describe, expect, it } from 'vitest'
import {
  DOORS, STEPS, parseFlow, flowSpec, suggestName, captureCommand, loadLimit, bytesText, jobWords, licenceWords, stepIndex,
  agentWords, MAX_ROWS, capturedCount, fromHub,
} from './flow'

describe('the flow address', () => {
  it('reads every step and door from the spec args, and anything else as step 1 with no door', () => {
    expect(parseFlow([])).toEqual({ step: 'where', door: null, tab: null, dir: null })
    expect(parseFlow(['load'])).toEqual({ step: 'where', door: 'load', tab: null, dir: null })
    expect(parseFlow(['files'])).toEqual({ step: 'where', door: 'files', tab: null, dir: null })
    expect(parseFlow(['hf'])).toEqual({ step: 'where', door: 'hf', tab: 'hub', dir: null })
    expect(parseFlow(['hf', 'benchmark'])).toEqual({ step: 'where', door: 'hf', tab: 'benchmark', dir: null })
    expect(parseFlow(['hf', 'nonsense'])).toEqual({ step: 'where', door: 'hf', tab: 'hub', dir: null })
    // the import door before Hugging Face got its own: each of its tabs is read as its new home
    expect(parseFlow(['import'])).toEqual({ step: 'where', door: 'hf', tab: 'hub', dir: null })
    expect(parseFlow(['import', 'file'])).toEqual({ step: 'where', door: 'files', tab: null, dir: null })
    expect(parseFlow(['import', 'benchmark'])).toEqual({ step: 'where', door: 'hf', tab: 'benchmark', dir: null })
    expect(parseFlow(['import', 'nonsense'])).toEqual({ step: 'where', door: 'hf', tab: 'hub', dir: null })
    expect(parseFlow(['name', 'hf_a_b', 'import'])).toEqual({ step: 'name', door: 'hf', tab: null, dir: 'hf_a_b' })
    expect(parseFlow(['name', 'claude_sessions', 'import'])).toEqual({ step: 'name', door: 'files', tab: null, dir: 'claude_sessions' })
    expect(parseFlow(['record'])).toEqual({ step: 'where', door: 'record', tab: 'now', dir: null })
    expect(parseFlow(['record', 'manage'])).toEqual({ step: 'where', door: 'record', tab: 'manage', dir: null })
    expect(parseFlow(['name', 'study_v04', 'load'])).toEqual({ step: 'name', door: 'load', tab: null, dir: 'study_v04' })
    expect(parseFlow(['name', 'x', 'bogus'])).toEqual({ step: 'name', door: null, tab: null, dir: 'x' })
    expect(parseFlow(['name'])).toEqual({ step: 'where', door: null, tab: null, dir: null })
    expect(parseFlow(['bogus'])).toEqual({ step: 'where', door: null, tab: null, dir: null })
  })

  it('writes the shortest spec for each place, and parseFlow reads it back', () => {
    const cases = [
      [{}, 'new'], [{ door: 'load' }, 'new:load'], [{ door: 'files' }, 'new:files'], [{ door: 'hf' }, 'new:hf'], [{ door: 'hf', tab: 'hub' }, 'new:hf'],
      [{ door: 'hf', tab: 'benchmark' }, 'new:hf:benchmark'], [{ door: 'record' }, 'new:record'], [{ door: 'record', tab: 'manage' }, 'new:record:manage'],
      [{ step: 'name', dir: 'hf_a_b', door: 'hf' }, 'new:name:hf_a_b:hf'], [{ step: 'name', dir: 'claude', door: 'files' }, 'new:name:claude:files'],
    ]
    for (const [f, spec] of cases) {
      expect(flowSpec(f)).toBe(spec)
      const back = parseFlow(spec.split(':').slice(1))
      expect(flowSpec(back)).toBe(spec)
    }
  })

  it('escapes a folder name with grammar characters, so it reads back whole', () => {
    const spec = flowSpec({ step: 'name', dir: 'odd:name', door: 'load' })
    expect(spec).toBe('new:name:odd%3Aname:load')
  })

  it('numbers the progress bar: naming is step 2', () => {
    expect(STEPS.map((s) => s.label)).toEqual(['Where is your data?', 'Name it', 'Open the workspace'])
    expect(stepIndex('where')).toBe(0)
    expect(stepIndex('name')).toBe(1)
    expect(stepIndex('open')).toBe(2)
  })

  it('gives each door the badge its data gets', () => {
    expect(DOORS.map((d) => [d.id, d.kind])).toEqual([['load', 'recorded'], ['files', 'imported'], ['hf', 'imported'], ['record', 'captured']])
  })
})

describe('the suggested name', () => {
  it('takes a dataset\'s plain name, else makes one from its folder', () => {
    expect(suggestName({ dir: 'study_v04', row: { name: 'study_v04', display_name: 'Harness study v04' } })).toBe('Harness study v04')
    expect(suggestName({ dir: 'demo_mock', row: { name: 'demo_mock' } })).toBe('Demo mock')
    expect(suggestName({ dir: 'hf_xhochy_conda_forge_agent_traces', hf: 'xhochy/conda-forge-agent-traces' })).toBe('conda-forge-agent-traces')
  })
  it('names captured sessions after the agents that wrote them', () => {
    expect(suggestName({ dir: 'captured', agents: ['claude_code'] })).toBe('Claude Code sessions')
    expect(suggestName({ dir: 'captured', agents: ['claude_code', 'codex'] })).toBe('Claude Code and Codex sessions')
    expect(suggestName({ dir: 'captured', agents: ['claude_code', 'codex', 'cursor'] })).toBe('Claude Code, Codex and Cursor sessions')
    expect(suggestName({ dir: 'captured', agents: [] })).toBe('My captured sessions')
  })
  it('is never longer than a workspace name may be', () => {
    expect(suggestName({ dir: 'x'.repeat(300) }).length).toBeLessThanOrEqual(120)
  })
  it('says agents as people do', () => {
    expect(agentWords(['qwen_code', 'agy', 'mystery'])).toEqual(['Qwen Code', 'agy', 'mystery'])
  })
})

describe('the capture command', () => {
  it('adds --allow-defaults only while nothing is allow-listed', () => {
    expect(captureCommand('watch', { paths: [] })).toBe('python -m traceharness.capture --allow-defaults --watch --interval 5')
    expect(captureCommand('backfill', { paths: [] })).toBe('python -m traceharness.capture --allow-defaults --backfill')
    expect(captureCommand('watch', { paths: [{ path: '~/.codex/sessions' }] })).toBe('python -m traceharness.capture --watch --interval 5')
    expect(captureCommand('watch', null)).toBe('python -m traceharness.capture --allow-defaults --watch --interval 5')
  })
  it('names this console\'s Python and lab in the exact form, quoted for a shell', () => {
    expect(captureCommand('watch', { paths: [] }, { python: '/opt/my env/bin/python', lab: '/labs/one' }))
      .toBe("'/opt/my env/bin/python' -m traceharness.capture --lab /labs/one --allow-defaults --watch --interval 5")
    expect(captureCommand('watch', { paths: [] }, { python: "/a'b/python", lab: '/l' }))
      .toBe("'/a'\\''b/python' -m traceharness.capture --lab /l --allow-defaults --watch --interval 5")
  })
  it('starts in the console\'s code folder when it runs from a checkout', () => {
    expect(captureCommand('watch', { paths: [] }, { python: '/v/bin/python', lab: '/l', cwd: '/src/my th' }))
      .toBe("cd '/src/my th' && /v/bin/python -m traceharness.capture --lab /l --allow-defaults --watch --interval 5")
    expect(captureCommand('watch', { paths: [] }, { python: '/v/bin/python', lab: '/l', cwd: null }))
      .toBe('/v/bin/python -m traceharness.capture --lab /l --allow-defaults --watch --interval 5')
  })
  it('leaves the pass interval to the CLI when asked', () => {
    expect(captureCommand('watch', { paths: [] }, null, null)).toBe('python -m traceharness.capture --allow-defaults --watch')
  })
})

describe('rows to use', () => {
  it('sends no limit for all rows, and a whole number for the first N', () => {
    expect(loadLimit('all', 500)).toBe(null)
    expect(loadLimit('first', 500)).toBe(500)
    expect(loadLimit('first', '20.7')).toBe(20)
    expect(loadLimit('first', 0)).toBe(1)
    expect(loadLimit('first', 1e12)).toBe(MAX_ROWS)
    expect(loadLimit('first', 'abc')).toBe(1)
  })
})

describe('job and size words', () => {
  it('says sizes in bytes, KB, MB and GB', () => {
    expect(bytesText(0)).toBe('0 B')
    expect(bytesText(1536)).toBe('1.5 KB')
    expect(bytesText(15516058)).toBe('15.5 MB')
    expect(bytesText(1.1e9)).toBe('1.1 GB')
    expect(bytesText(null)).toBe('size not stated')
  })
  it('says a job\'s progress and its counts', () => {
    expect(jobWords({ status: 'running', kind: 'download', progress: { done: 1048576, total: 4194304, unit: 'bytes' }, counts: {} })).toBe('1.0 of 4.2 MB')
    expect(jobWords({ status: 'running', kind: 'load', progress: { done: 10, total: 100, unit: 'bytes' }, counts: { imported: 12, skipped: 1, duplicates: 0 } }))
      .toBe('10 of 100 B · 12 runs loaded · 1 skipped')
    expect(jobWords({ status: 'running', kind: 'load', progress: { done: 0, total: null, unit: '' }, counts: {} })).toBe('starting')
  })
  it('says whether a licence lets the data travel', () => {
    expect(licenceWords('mit', true)).toMatch(/may be shared/)
    expect(licenceWords('cc-by-nc-4.0', false)).toMatch(/kept on this computer/)
    expect(licenceWords(null, false)).toMatch(/No licence is stated/)
  })
})

describe('how many captured runs there are', () => {
  it('counts an open run once, whether or not the index already lists it', () => {
    expect(capturedCount({ runs_indexed: 2, open_runs: 1 }, [{ run_id: 'a', open: true }, { run_id: 'b' }])).toBe(2)
    expect(capturedCount({ runs_indexed: 1, open_runs: 1 }, [{ run_id: 'b' }])).toBe(2)
    expect(capturedCount({ runs_indexed: 0, open_runs: 0 }, [])).toBe(0)
    expect(capturedCount(null, null)).toBe(0)
  })
})

describe('which datasets here came from Hugging Face', () => {
  const row = (name, o) => ({ name, sourceOrigin: o })
  const sources = [{ name: 'hcompany', hub: 'Hcompany/trajectories' }, { name: 'osworld' }, { name: 'odd', hub: 7 }]
  it('a Hub load, or an import by an adapter made for one Hub dataset; nothing else', () => {
    const rows = [row('a', { via: 'huggingface', dataset: 'x/y' }), row('b', { via: 'file', adapter: 'hcompany' }), row('c', { via: 'file', adapter: 'osworld' }),
      row('d', { via: 'runner' }), row('e', { via: 'huggingface' }), row('f', { via: 'file', adapter: 'odd' }), row('g', null), null]
    expect(fromHub(rows, sources).map((x) => [x.row.name, x.hub, x.adapter])).toEqual([['a', 'x/y', null], ['b', 'Hcompany/trajectories', 'hcompany'], ['e', null, null]])
  })
  it('without the adapter list only Hub loads count', () => {
    expect(fromHub([row('b', { via: 'file', adapter: 'hcompany' })], null)).toEqual([])
    expect(fromHub(null, sources)).toEqual([])
  })
})
