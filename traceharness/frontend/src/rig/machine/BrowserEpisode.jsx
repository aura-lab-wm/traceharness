/* Rig · machine/BrowserEpisode.jsx — a browser-use run while it goes on: one row per episode, and one episode opened
   to watch. The opened episode lists its steps as the agent takes them and shows the screenshot the agent saw at the
   picked step, with what it thought and did; it follows the newest step until an earlier one is picked. */
import { useEffect, useState } from 'react'
import { SplitEdge, useSplit } from '../split'
import { useApi, fmt } from '../data'
import { Modal } from '../ui'

const POLL_MS = 2000
const SHOWN = 60
const WORD = { running: 'running', pass: 'passed', fail: 'failed', error: 'error', stopped: 'stopped' }
const short = (task) => task.slice(task.indexOf('.') + 1)
const screenUrl = (id, e, n) => `/api/browser/runs/screen?id=${encodeURIComponent(id)}&run=${e.run}&task=${encodeURIComponent(e.task)}&step=${n}`

const STEPS = { min: 180, max: 520 }   // the step list's width, dragged at its edge

function Watch({ id, row, onClose }) {
  const [stepsW, setStepsW, resetStepsW] = useSplit('browser-steps', STEPS)
  const going = row.state === 'running'
  const got = useApi(`/browser/runs/episode?id=${encodeURIComponent(id)}&run=${row.run}&task=${encodeURIComponent(row.task)}`, { poll: going ? POLL_MS : 0 })
  const [picked, setPicked] = useState(null)      // null: follow the newest step
  const [missing, setMissing] = useState(null)    // the step whose screenshot was not on disk when asked for
  // read it afresh when it opens and once more when the episode ends: the last answer of the poll can be two
  // seconds old and lack the last page
  const { reload } = got
  useEffect(() => { reload() }, [going, reload])
  const ep = got.data
  const steps = (ep && ep.steps) || []
  const cur = steps.find((s) => s.n === picked) || steps[steps.length - 1] || null
  const following = picked == null || !steps.some((s) => s.n === picked)
  // a screenshot can land a moment after its step is said: try again when the next step comes
  useEffect(() => { setMissing(null) }, [steps.length])
  return (
    <Modal open onClose={onClose} width="64rem" el="mh-browser-episode"
      title={<>{short(row.task)} <span className="rg-small rg-dim">run {row.run} · {WORD[ep ? ep.state : row.state]}</span></>}>
      <div className="rg-mh-watch" style={stepsW ? { '--rig-mh-steps-w': `${stepsW}px` } : undefined}>
        <div className="rg-mh-watch-steps">
          <p className="rg-small rg-dim" role="status">{fmt.plural(steps.length, 'step')}{going ? ', more as the agent acts' : ''}</p>
          <ul aria-label="Steps" className="rg-mh-rows">{steps.map((s) => (
            <li key={s.n}>
              <button type="button" className={cur === s ? 'rg-mh-row rg-mh-step on' : 'rg-mh-row rg-mh-step'} aria-pressed={cur === s}
                aria-label={`Step ${s.n + 1}: ${s.action || 'the page after the last action'}`} onClick={() => setPicked(s.n)}>
                <span className="rg-mono">{s.n + 1}. {s.action || 'last page'}</span>
                <span className="rg-small rg-dim">{s.input_tokens != null ? `${fmt.int(s.input_tokens)} tok` : ''}</span>
              </button>
            </li>))}</ul>
          {going && !following && <button type="button" className="rg-btn" onClick={() => setPicked(null)}>Follow the newest step</button>}
        </div>
        <SplitEdge side="left" width={stepsW} onWidth={setStepsW} onReset={resetStepsW} {...STEPS} label="Resize the step list" el="mh-steps-resize" />
        <div className="rg-mh-watch-screen">
          {cur ? <>
            {missing === cur.n ? <p className="rg-small rg-dim" role="status">The screenshot of this step is not saved yet.</p>
              : <img src={screenUrl(id, row, cur.n)} alt={`The page at step ${cur.n + 1}`} onError={() => setMissing(cur.n)} />}
            <p className="rg-small"><b>Step {cur.n + 1}</b>{cur.action ? <> · <span className="rg-mono">{cur.action}</span></> : ' · the page after the last action'}
              {cur.url ? <span className="rg-dim"> · {cur.url}</span> : null}</p>
            {cur.error && <p className="rg-new-warn" role="alert">{cur.error}</p>}
            {cur.think && <p className="rg-small rg-mh-think">{cur.think}</p>}
          </> : <p className="rg-small rg-dim" role="status">Waiting for the first step…</p>}
        </div>
      </div>
    </Modal>
  )
}

export function BrowserEpisodes({ id, episodes }) {
  const [open, setOpen] = useState(null)
  const [all, setAll] = useState(false)
  if (!episodes || !episodes.length) return null
  const rows = all ? episodes : episodes.slice(0, SHOWN)
  const watched = open && episodes.find((e) => e.run === open.run && e.task === open.task)
  return (
    <>
      <ul className="rg-mh-rows rg-mh-eps" aria-label="Episodes">{rows.map((e) => (
        <li key={`${e.run}/${e.task}`} className={`rg-mh-row ${e.state}`} data-el="mh-browser-row" data-state={e.state}>
          <span className="rg-mono">{short(e.task)} <span className="rg-dim">· run {e.run}</span></span>
          <span className="rg-small rg-mh-state">{WORD[e.state] || e.state} · {fmt.plural(e.steps, 'step')}</span>
          {e.last && <span className="rg-mono rg-small rg-dim rg-mh-last">{e.last}</span>}
          <button type="button" className="rg-tlink" aria-label={`Watch ${short(e.task)}, run ${e.run}`}
            onClick={() => setOpen({ run: e.run, task: e.task })}>{e.state === 'running' ? 'Watch it live' : 'See its steps'}</button>
        </li>))}</ul>
      {episodes.length > SHOWN && <button type="button" className="rg-tlink" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${fmt.int(episodes.length)}`}</button>}
      {watched && <Watch id={id} row={watched} onClose={() => setOpen(null)} />}
    </>
  )
}
