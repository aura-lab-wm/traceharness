/* Two computer-use runs side by side: at each aligned row of the Compare page (lib/align.js compareLedgers), the
   screenshot of run A's step next to run B's, with one Before/After switch for both. It opens on the first row where
   the runs differ; a strip of all rows shows where the others are, and j / k (or the arrows) step through them. */
import { useMemo, useState } from 'react'
import { makeSpec } from './route'
import { Go, Icon, Seg } from './ui'
import { StepScreen, screenUrl, usePreload } from './StepScreen'
import { screenRow } from './views/console'
import { stepArg } from './views/steps'
import './ScreenPair.css'

const STATE = {
  same: 'same action',
  effect: 'same action, other outcome',
  changed: 'different action',
  'a-only': 'only run A took this step',
  'b-only': 'only run B took this step',
}

const hasScreen = (s) => !!s && s.span === 'execute_tool' && !!s.screen && typeof s.screen === 'object'

/** Does this ledger carry step screenshots (an importer put a `screen` on its calls)? */
export const hasScreens = (spans) => (spans || []).some(hasScreen)

/** seq -> the call's span, for the calls that carry a screen. */
function screensBySeq(spans) {
  const m = new Map()
  for (const s of spans || []) if (hasScreen(s)) m.set(s.seq, s)
  return m
}

/** The calls of one aligned step that carry a screen, in order. */
export function shotsOf(step, bySeq) {
  return step ? step.tools.map((t) => bySeq.get(t.seq)).filter(Boolean) : []
}

function Side({ tag, run, step, no, shots, which }) {
  if (!step) return <div className="rg-sp-side" data-el={`pair-side-${tag}`}><p className="rg-cx-none">Run {tag} took no step here.</p></div>
  const first = shots[0]
  const shown = first ? screenRow(first) : null
  return (
    <div className="rg-sp-side" data-el={`pair-side-${tag}`}>
      <div className="rg-sp-head">
        <span className="rg-sp-tag">{tag}</span>
        <Go link spec={makeSpec('run', run.id, stepArg(no))} className="rg-tlink" tip={`Open step ${no} of this run`}>step {no}</Go>
        {shown && <span className="rg-sp-act"><b>{shown.name}</b> {shown.arg}</span>}
        {shots.length > 1 && <span className="rg-sp-more">+{shots.length - 1} more {shots.length === 2 ? 'action' : 'actions'} in this step</span>}
      </div>
      {first ? <StepScreen dir={run.ds} runId={run.id} screen={first.screen} which={which} />
        : <p className="rg-cx-none">This step has no screenshot (a step with no tool call, or one whose picture was not kept).</p>}
    </div>
  )
}

/** <ScreenPair A B la lb cmp stepNo /> — cmp is compareLedgers(la, lb); stepNo(x, side) gives each side's own step number. */
export function ScreenPair({ A, B, la, lb, cmp, stepNo }) {
  const rows = cmp.rows
  const byA = useMemo(() => screensBySeq(la), [la])
  const byB = useMemo(() => screensBySeq(lb), [lb])
  const start = cmp.firstRow >= 0 ? cmp.firstRow : 0
  const [at, setAt] = useState(start)
  const [which, setWhich] = useState('before')
  const i = Math.min(Math.max(at, 0), Math.max(rows.length - 1, 0))
  const r = rows[i]
  const go = (k) => setAt(Math.min(Math.max(k, 0), rows.length - 1))
  const next = rows[i + 1]
  const ahead = next ? [...shotsOf(next.a, byA).map((s) => [A, s]), ...shotsOf(next.b, byB).map((s) => [B, s])]
    .flatMap(([run, s]) => [s.screen.before, s.screen.after].filter(Boolean).map((f) => screenUrl(run.ds, run.id, f))) : []
  usePreload(ahead)
  if (!r) return <p className="rg-cx-none">Neither run has a step to show.</p>
  const onKey = (e) => {
    if (e.target && e.target.closest && e.target.closest('input, textarea, select')) return
    if (['j', 'ArrowDown', 'ArrowRight'].includes(e.key)) { e.preventDefault(); go(i + 1) }
    if (['k', 'ArrowUp', 'ArrowLeft'].includes(e.key)) { e.preventDefault(); go(i - 1) }
  }
  return (
    <section className="rg-sp" data-el="screen-pair" aria-label="Screens of both runs, side by side" tabIndex={0} onKeyDown={onKey}>
      <div className="rg-sp-bar">
        <button type="button" className="rg-btn ghost ico" aria-label="Previous row" disabled={i === 0} onClick={() => go(i - 1)}><Icon name="chevl" size={14} /></button>
        <span className="rg-sp-row" data-el="pair-row">Row {i + 1} of {rows.length}</span>
        <button type="button" className="rg-btn ghost ico" aria-label="Next row" disabled={i >= rows.length - 1} onClick={() => go(i + 1)}><Icon name="chevr" size={14} /></button>
        <span className={r.state === 'same' ? 'rg-sp-state' : 'rg-sp-state differs'} data-el="pair-state">{STATE[r.state] || r.state}</span>
        {cmp.firstRow >= 0 && i !== cmp.firstRow && <button type="button" className="rg-btn sm" data-el="pair-first" onClick={() => go(cmp.firstRow)}>First difference · row {cmp.firstRow + 1}</button>}
        <span className="rg-grow" />
        <span className="rg-sp-what" data-el="pair-what">{which === 'before' ? 'each screen just before its action ran' : 'each screen after its action ran'}</span>
        <Seg label="Which screenshot of both runs" el="pair-pick" options={[['before', 'Before'], ['after', 'After']]} value={which} onChange={setWhich} />
      </div>
      <div className="rg-sp-strip" role="group" aria-label="Every aligned row">
        {rows.map((x, k) => (
          <button key={k} type="button" className={['rg-sp-cell', x.state !== 'same' && 'differs', k === i && 'on'].filter(Boolean).join(' ')}
            aria-label={`Row ${k + 1}: ${STATE[x.state] || x.state}`} aria-current={k === i ? 'true' : undefined} onClick={() => go(k)} />
        ))}
      </div>
      <div className="rg-sp-sides">
        <Side tag="A" run={A} step={r.a} no={r.a ? stepNo(r.a, 'a') : null} shots={shotsOf(r.a, byA)} which={which} />
        <Side tag="B" run={B} step={r.b} no={r.b ? stepNo(r.b, 'b') : null} shots={shotsOf(r.b, byB)} which={which} />
      </div>
      <p className="rg-tiny rg-mute">Rows are the Aligned steps tab's rows: steps are paired by position up to the first difference, then lined up on matching steps. A click at other pixels counts as a different action. j / k or the arrow keys move between rows.</p>
    </section>
  )
}
