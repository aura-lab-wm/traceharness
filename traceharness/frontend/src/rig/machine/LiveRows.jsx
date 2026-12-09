/* Rig · machine/LiveRows.jsx — one row per task and repeat of a machine's job: queued, running (its tool calls as the
   ledger is written, through the run's own stream), then passed or failed with a link to the run. */
import { useLiveRun } from '../../api'
import { useApi, fmt } from '../data'
import { Go } from '../ui'
import { makeSpec } from '../route'

const ACTIVE = new Set(['queued', 'running'])
const SHOWN_STEPS = 6
const WORD = { queued: 'queued', running: 'running', pass: 'passed', fail: 'failed', none: 'not run' }

function steps(spans) {
  return spans.filter((s) => s.span === 'execute_tool').map((s) => {
    const args = String(s.args || '').replace(/\s+/g, ' ')
    return `${s['gen_ai.tool.name'] || 'tool'}(${args.length > 60 ? `${args.slice(0, 60)}…` : args.replace(/^\{\}$/, '')})`
  })
}

function Steps({ dir, runId }) {
  const live = useLiveRun(dir, runId)
  const all = steps(live.spans)
  const calls = live.spans.filter((s) => s.span === 'chat').length
  return (
    <span className="rg-mh-steps">
      <span className="rg-small rg-dim">{fmt.plural(all.length, 'tool call')} · {fmt.plural(calls, 'model call')}{live.reconnecting ? ' · reconnecting' : ''}</span>
      {all.length > 0 && <ol className="rg-mono rg-small" start={Math.max(1, all.length - SHOWN_STEPS + 1)}>{all.slice(-SHOWN_STEPS).map((x, i) => <li key={i}>{x}</li>)}</ol>}
    </span>
  )
}

export function LiveRows({ job }) {
  const active = ACTIVE.has(job.status)
  const live = useApi(active ? '/live?recent=86400' : null, { poll: 2000 })
  const running = Array.isArray(live.data) ? live.data.filter((x) => x.dir === job.out && x.state === 'running') : []
  const rows = []
  for (const task of job.tasks || []) {
    for (let r = 0; r < (job.repeats || 1); r++) {
      const res = (job.results || []).find((x) => x.task === task && x.repeat === r)
      const now = running.find((x) => x.task_id === task && x.repeat_index === r)
      const state = res ? (res.hidden_pass ? 'pass' : 'fail') : now ? 'running' : active ? 'queued' : 'none'
      rows.push({ key: `${task}|${r}`, task, r, state, res, now })
    }
  }
  return (
    <div className="rg-mh-live" data-el="mh-live">
      <ul className="rg-mh-rows">{rows.map((x) => (
        <li key={x.key} className={`rg-mh-row ${x.state}`} data-el="mh-row" data-state={x.state}>
          <span className="rg-mono">{x.task}{(job.repeats || 1) > 1 ? ` · repeat ${x.r + 1}` : ''}</span>
          <span className="rg-small rg-mh-state">{WORD[x.state]}{x.res ? ` · ${fmt.plural(x.res.steps || 0, 'step')}` : ''}</span>
          {x.state === 'running' && <Steps dir={job.out} runId={x.now.run_id} />}
          {x.res && <Go spec={makeSpec('run', x.res.run_id)} className="rg-tlink">Open the run</Go>}
        </li>))}</ul>
      {(job.errors || []).length > 0 && <p className="rg-new-warn" data-el="mh-run-errors">{fmt.plural(job.errors.length, 'run')} stopped on an error: {job.errors.slice(0, 3).join('; ')}</p>}
    </div>
  )
}
