/* The screen a computer-use step acted on, with where it clicked.

   An importer that had the step images (importers/screens.py) puts a `screen` on the tool call:
     { before, after, click: {x, y} | null, drag_from: {x, y} | null, image: [w, h] | null, target, recorded, action }
   `click` is already in the image's own pixels, so the marker sits at x / w, y / h with no scaling here;
   `recorded` is the point as the agent wrote it when the importer had to convert it (a 0-1000 grid, 1280 x 720).
   The files are served from the run's screens/ folder: GET /api/results/<dir>/runs/<id>/screens/<file>.
   Before = the picture the agent was looking at when it chose this action; After = the picture once it ran. */
import { useEffect, useState } from 'react'
import { IS_STATIC } from '../api'
import { Seg } from './ui'
import './StepScreen.css'

const CLOSE_W = 320   // the close-up shows this many image pixels across (a 1920-wide screen: 6x)
const PICK = { before: 'Before', after: 'After' }
// screen.action (importers/screens.py pointer_action) -> the caption's verb; anything else only says where it pointed
const VERB = {
  click: 'Clicked at', 'double-click': 'Double-clicked at', 'triple-click': 'Triple-clicked at', 'right-click': 'Right-clicked at',
  'middle-click': 'Middle-clicked at', scroll: 'Scrolled at', move: 'Moved the pointer to', drag: 'Dragged to', type: 'Typed at',
  zoom: 'Zoomed in at', press: 'Pressed the mouse button at', release: 'Released the mouse button at',
}
const at = (p) => <b className="rg-mono">({num(p.x)}, {num(p.y)})</b>
/** "Clicked at (x, y)", or for a drag with a known start "Dragged from (a) to (b)". */
function place(action, click, from) {
  if (action === 'drag' && isPoint(from)) return <>Dragged from {at(from)} to {at(click)}</>
  return <>{verbOf(action)} {at(click)}{isPoint(from) ? <>, starting from {at(from)}</> : null}</>
}
export const verbOf = (action) => (Object.hasOwn(VERB, action) ? VERB[action] : 'Pointed at')

// BrowserGym's click('149') / dblclick("a12"): the first argument is the element's id in the page, not a selector
// an element id: a number, with the letters of the frame it sits in before it (149, a12); a bare word is a label
const ELEMENT_CALL = /^(?:click|dblclick)\(\s*(['"])([a-z]*\d+)\1/
/** The caption of a browser click on an element id, which the recording gives no screen position for; else null. */
export function elementCaption(name, code) {
  if (name !== 'click' && name !== 'dblclick') return null
  const m = ELEMENT_CALL.exec(String(code || '').trim())
  return m ? `Clicked element ${m[2]}; the recording gives no screen position for it.` : null
}

export const screenUrl = (dir, runId, file) =>
  `/api/results/${encodeURIComponent(dir)}/runs/${encodeURIComponent(runId)}/screens/${encodeURIComponent(file)}`

const isPoint = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y)
const sizeOf = (s) => (Array.isArray(s.image) && s.image[0] > 0 && s.image[1] > 0 ? [s.image[0], s.image[1]] : null)
const num = (v) => (Math.round(v * 10) / 10).toLocaleString('en-US')

/** The part of the picture the close-up shows: CLOSE_W wide, the picture's own shape, kept inside the picture. */
export function closeBox(click, [w, h]) {
  const cw = Math.min(CLOSE_W, w)
  const ch = Math.min(Math.round(cw * h / w), h)
  const x = Math.min(Math.max(click.x - cw / 2, 0), w - cw)
  const y = Math.min(Math.max(click.y - ch / 2, 0), h - ch)
  return { x, y, w: cw, h: ch }
}

function Marker({ click, from, r }) {
  return (
    <g className="rg-ss-mark" aria-hidden="true">
      {isPoint(from) && <line x1={from.x} y1={from.y} x2={click.x} y2={click.y} className="drag" vectorEffect="non-scaling-stroke" />}
      {isPoint(from) && <circle cx={from.x} cy={from.y} r={r * 0.5} className="from" vectorEffect="non-scaling-stroke" />}
      <circle cx={click.x} cy={click.y} r={r} className="halo" vectorEffect="non-scaling-stroke" />
      <circle cx={click.x} cy={click.y} r={r} className="dot" vectorEffect="non-scaling-stroke" />
      <line x1={click.x - r * 1.8} y1={click.y} x2={click.x + r * 1.8} y2={click.y} className="hair" vectorEffect="non-scaling-stroke" />
      <line x1={click.x} y1={click.y - r * 1.8} x2={click.x} y2={click.y + r * 1.8} className="hair" vectorEffect="non-scaling-stroke" />
    </g>
  )
}

function Picture({ href, size, click, from, box, label, onError }) {
  const [w, h] = size
  const vb = box ? `${box.x} ${box.y} ${box.w} ${box.h}` : `0 0 ${w} ${h}`
  const r = (box ? box.w : w) * (box ? 0.035 : 0.012)
  // drawn at most at its own pixels: --ss-w caps the width, the aspect ratio keeps the box on the picture
  const fit = box ? { '--ss-w': `${box.w}px`, aspectRatio: `${box.w} / ${box.h}` } : { '--ss-w': `${w}px`, '--ss-ar': w / h, aspectRatio: `${w} / ${h}` }
  return (
    <svg className={box ? 'rg-ss-svg close' : 'rg-ss-svg'} viewBox={vb} role="img" aria-label={label} preserveAspectRatio="xMidYMid meet" style={fit}>
      <image href={href} x="0" y="0" width={w} height={h} onError={onError} />
      {isPoint(click) && <Marker click={click} from={from} r={r} />}
    </svg>
  )
}

/** What the picture on show is. Before is the screen just before the action ran (for OSWorld's later lines of one
    model step that is the screen after the line before, not the one the model chose from). After is the next
    screenshot taken, which for Holo can come only after later steps ran, or after several actions of one step. */
export function whatOf(which, screen) {
  if (which === 'before') {
    return Number.isInteger(screen.before_step)
      ? `the last screenshot taken, at step ${screen.before_step}: no new one was taken for this step, so this is the newest screen the recording has`
      : 'the screen just before this action ran'
  }
  const later = Number.isInteger(screen.after_later_steps) ? screen.after_later_steps : 0
  const calls = Number.isInteger(screen.step_calls) ? screen.step_calls : 1
  if (later > 0) return `the next screenshot taken, only after ${later === 1 ? '1 more step' : `${later} more steps`} also ran`
  if (calls > 1) return `the screen after all ${calls} actions of this step ran`
  return 'the screen after this action ran'
}

/** Fetch these pictures in the background (the neighbouring steps'), so moving to the next step shows at once. */
export function usePreload(urls) {
  const key = (urls || []).join('\n')
  useEffect(() => {
    if (!key || IS_STATIC) return undefined
    const imgs = key.split('\n').map((u) => { const i = new Image(); i.decoding = 'async'; i.src = u; return i })
    return () => imgs.forEach((i) => { i.src = '' })
  }, [key])
}

/** <StepScreen dir runId screen label? which? call? /> — the step's screenshot, a Before/After switch, the marker and
    a close-up. Given `which`, the picture follows it (two runs side by side share one switch) and shows no switch.
    `call` ({ name, args }) is the tool call the picture belongs to: a browser click on an element says which. */
export function StepScreen({ dir, runId, screen, label, which: shared, call = null }) {
  const has = { before: !!screen.before, after: !!screen.after }
  const [own, setWhich] = useState(has.before ? 'before' : 'after')
  const wanted = shared || own
  const which = has[wanted] ? wanted : has.before ? 'before' : 'after'
  const [broken, setBroken] = useState({})
  const [big, setBig] = useState(false)
  if (IS_STATIC) return <p className="rg-cx-none" data-el="step-screen-none">Screenshots are not part of an export; open the run in TraceHarness to see them.</p>
  const file = screen[which]
  const size = sizeOf(screen)
  const click = isPoint(screen.click) ? screen.click : null
  const rec = screen.recorded
  const href = screenUrl(dir, runId, file)
  const options = ['before', 'after'].filter((k) => has[k]).map((k) => [k, PICK[k]])
  const lost = () => setBroken((b) => ({ ...b, [file]: true }))
  const missing = !has.before ? 'No Before picture: the recording did not keep the screen from just before this action.' : null
  // beside another run the shared switch says what the pictures are; a side speaks up only when its own differs
  const note = (!shared || missing || which !== wanted || whatOf(which, screen) !== whatOf(which, {})) &&
    <p className="rg-ss-what" data-el="step-screen-what">{PICK[which]}: {whatOf(which, screen)}.{missing && <> {missing}</>}</p>
  return (
    <div className="rg-ss" data-el="step-screen">
      <div className="rg-cx-h rg-ss-top">{!shared && <span className="t">Screen{label ? <span className="rg-ss-of"> · {label}</span> : null}</span>}
        {!shared && options.length > 1 && <Seg label="Which screenshot" el="step-screen-pick" options={options} value={which} onChange={setWhich} />}
        <span className="rg-grow" />
        <a className="rg-ss-full" href={href} target="_blank" rel="noopener noreferrer" data-el="step-screen-full">Full size</a>
      </div>
      {!shared && note}
      {broken[file] ? <p className="rg-cx-none" data-el="step-screen-lost">The picture {file} is not in this run's screens folder.</p>
        : size ? <Picture href={href} size={size} click={click} from={screen.drag_from} label={`${PICK[which]} screenshot of this step`} onError={lost} />
          : <img className="rg-ss-img" src={href} alt={`${PICK[which]} screenshot of this step`} onError={lost} />}
      {/* beside another run the note goes under the picture, so both pictures start on one line */}
      {shared && note}
      <p className="rg-ss-cap" data-el="step-screen-cap">
        {click
          ? <>{place(screen.action, click, screen.drag_from)}{size ? <> in a {size[0]} × {size[1]} picture</> : ' (picture size unknown, so no marker)'}.
            {isPoint(rec) && <span data-el="step-screen-recorded"> The agent wrote <span className="rg-mono">({num(rec.x)}, {num(rec.y)})</span> on its own scale ({rec.space || 'not stated'}); shown here in the picture's pixels.</span>}</>
          : (call && elementCaption(call.name, call.args && call.args.code)) || 'This action has no screen position (typing, a key, a wait, a shell command, or a script without coordinates).'}
        {screen.target && <> The agent named its target: <q data-el="step-screen-target">{screen.target}</q>.</>}
      </p>
      {click && size && !broken[file] && (
        <figure className="rg-ss-zoom">
          <button type="button" className={big ? 'rg-ss-zoomb big' : 'rg-ss-zoomb'} data-el="step-screen-zoom" aria-expanded={big}
            style={{ '--ss-w': `${closeBox(click, size).w}px` }}
            data-hint={big ? 'Show the close-up small' : 'Show the close-up at its full size'} onClick={() => setBig(!big)}>
            <Picture href={href} size={size} click={click} from={screen.drag_from} box={closeBox(click, size)} label={`Close-up around the click, ${PICK[which].toLowerCase()} the action`} />
          </button>
          <figcaption>Close-up: {Math.min(CLOSE_W, size[0])} of the picture's {size[0]} pixels across, around the click.</figcaption>
        </figure>
      )}
    </div>
  )
}
