import { describe, expect, it } from 'vitest'
import { normOverview } from './data'

describe('how a dataset got here, on every overview row', () => {
  it('keeps the server’s kind and origin for the badge', () => {
    const ov = normOverview({ results: [
      { name: 'study_v04', models: ['m'], source_kind: 'recorded', source_origin: { via: 'runner' } },
      { name: 'real_swe_agent_500', models: ['m'], source_kind: 'imported', source_origin: { via: 'huggingface', dataset: 'nebius/SWE-agent-trajectories' } },
      { name: 'captured_claude_code', models: ['m'], source_kind: 'captured', source_origin: { via: 'capture', agent: 'claude_code' } },
    ] })
    expect(ov.results.map((r) => [r.sourceKind, r.sourceOrigin])).toEqual([
      ['recorded', { via: 'runner' }],
      ['imported', { via: 'huggingface', dataset: 'nebius/SWE-agent-trajectories' }],
      ['captured', { via: 'capture', agent: 'claude_code' }],
    ])
  })
  it('an older server or an odd value says nothing rather than a guess', () => {
    const ov = normOverview({ results: [{ name: 'a', models: [] }, { name: 'b', models: [], source_kind: 'stolen', source_origin: [1] }] })
    expect(ov.results.map((r) => [r.sourceKind, r.sourceOrigin])).toEqual([[null, null], [null, null]])
  })
})
