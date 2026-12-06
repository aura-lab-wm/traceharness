/* Rig · canvas/CanvasPage.jsx — a workspace's canvas (ws:<id>): its name, dataset badge, the cell in focus
   and whether it is saved, then the board (CanvasBoard.jsx) or, on a phone, the same cards stacked
   (Stack.jsx). Cards come from the workspace: its dataset, its pins (pinned on any page while it is in
   focus) and its notes. Places and lines are kept in the workspace (saveCanvas). */
import { createContext, useContext, useMemo, useRef, useState, useEffect } from 'react'
import { IS_STATIC } from '../../api'
import { useRig } from '../context'
import { useDataset, short } from '../data'
import { makeSpec } from '../route'
import { PageHeader } from '../primitives'
import { Loading, Empty } from '../ui'
import { MissingWorkspace } from './MissingWorkspace'
import { DatasetBadge } from '../DatasetBadge'
import { EntityName } from '../EntityDot'
import { Board } from './CanvasBoard'
import { Stack } from './Stack'
import { DatasetBody, PinBody, NoteBody, NoteForm, cardTitle } from './cards'
import { DATA_ID, LANES, cardIdOfPin, syncCanvas, moveCard, nudgeCard, setAbout, aboutOf, withHeights, laneOf } from './board'
import { sourceKind, whenWords, plural } from './words'
import {
  useActiveWorkspace, useWorkspace, openWorkspace, addNote, updateNote, removeNote, saveCanvas, getActive, renameWorkspace, pinItem, unpinItem,
} from '../workspaces'
import './canvas.css'

const SNAPSHOT = 'Saved workspaces are kept by the console on your computer; a read-only snapshot has none.'
const NARROW = 640
const Acts = createContext(null)

/** Where a pinned card opens: a result cell on Model × harness with that cell in focus (older pins of a cell kept
 *  its Overview address), anything else at its own address. */
function pinTarget(pin) {
  return pin.kind === 'cell' && pin.dir && pin.model && pin.harness ? makeSpec('an', pin.dir, 'family', short(pin.model), pin.harness) : pin.spec
}

/** The board as the workspace in focus holds it right now, every card placed. */
function current() {
  const d = getActive().doc
  return d ? syncCanvas({ dir: d.dir, pins: d.state.pins, notes: d.state.notes, canvas: d.state.canvas }) : null
}

function CardActs({ children }) { return <div className="rg-wsc-acts">{children}</div> }

/** A card's body, by kind. Actions come from the page (Acts) so the card itself can stay as it was drawn. */
function Body({ id, info, live, stacked }) {
  const a = useContext(Acts)
  if (!info) return null
  if (info.kind === 'dataset') {
    return <DatasetBody dir={info.dir} row={info.row} source={info.source} actions={(
      <CardActs>
        <button type="button" className="rg-btn sm" onClick={() => a.go('tasks:' + info.dir)}>Tasks</button>
        <button type="button" className="rg-btn sm" onClick={() => a.go('field:' + info.dir)}>All runs</button>
      </CardActs>)} />
  }
  if (info.note) {
    if (info.editing) {
      return <div className="rg-wsc-body" data-el="workspace-note" data-id={id}><NoteForm text={info.note.text} about={info.aboutId || ''} options={a.options()} saveLabel="Save note" el="note-edit"
        onSave={(t, about) => a.saveEdit(id, t, about)} onCancel={a.stopEdit} /></div>
    }
    return <NoteBody note={info.note} about={info.about} actions={live && (
      <CardActs>
        <button type="button" className="rg-btn sm ghost" onClick={() => a.edit(id)}>Edit</button>
        <button type="button" className="rg-btn sm ghost" onClick={() => a.removeNote(id)}>Remove</button>
      </CardActs>)} />
  }
  if (info.pin) {
    return <PinBody pin={info.pin} from={stacked ? info.from : null} actions={(
      <CardActs>
        {info.pin.spec && <button type="button" className="rg-btn sm" onClick={() => a.open(id)}>Open</button>}
        {live && <button type="button" className="rg-btn sm ghost" aria-label="Note" data-hint="Write a note about this card" onClick={() => a.noteAbout(id)}>Note</button>}
        {live && <button type="button" className="rg-btn sm ghost" onClick={() => a.unpin(id)}>Unpin</button>}
      </CardActs>)} />
  }
  return null
}

function EmptyHint({ dir, go }) {
  return (
    <div className="rg-wsc-empty" data-el="workspace-board-empty">
      <h3>Nothing pinned yet</h3>
      <p>Pin a figure, a result cell, a run, a step or an answer with its Pin button on any page of this workspace. It lands here, joined to the data it comes from.</p>
      <div className="rg-wsc-acts">
        <button type="button" className="rg-btn sm" onClick={() => go(makeSpec('an', dir, 'family'))}>See the results</button>
        <button type="button" className="rg-btn sm" onClick={() => go('field:' + dir)}>See the runs</button>
      </div>
    </div>
  )
}

/** The analysis lane before anything is written in it: where notes go, and the two ways to start one. */
function NoteHint({ onNote, onAsk }) {
  return (
    <div className="rg-wsc-empty" data-el="workspace-notes-empty">
      <h3>Nothing written yet</h3>
      <p>What you make of the data goes here. A note can point at any card on the board, so the reasoning stays next to the evidence.</p>
      <div className="rg-wsc-acts">
        <button type="button" className="rg-btn sm" onClick={onNote}>Add a note</button>
        <button type="button" className="rg-btn sm" onClick={onAsk}>Ask a question</button>
      </div>
    </div>
  )
}

function SaveState({ live, active, doc }) {
  const at = whenWords(active.savedAt || doc.updated_at)
  const words = !live ? 'Not open: open it to change it' : active.saving ? 'Saving…' : active.error ? `Not saved: ${active.error.message}` : active.dirty ? 'Unsaved changes' : `Saved on this computer${at ? `, ${at}` : ''}`
  return <span className={`rg-wsc-saved${live && !active.error && !active.dirty && !active.saving ? ' ok' : ''}${active.error && live ? ' bad' : ''}`} data-el="workspace-save-state" role="status">{words}</span>
}

function NameInput({ name, onDone }) {
  const [v, setV] = useState(name)
  const ref = useRef(null)
  useEffect(() => { if (ref.current) { ref.current.focus(); ref.current.select() } }, [])
  const save = () => { renameWorkspace(v); onDone() }
  return <input ref={ref} className="rg-inp rg-wsc-name" aria-label="Workspace name" maxLength={120} value={v} onChange={(e) => setV(e.target.value)} onBlur={save}
    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save() } else if (e.key === 'Escape') { e.preventDefault(); onDone() } }} />
}

export function CanvasPage({ args, spec }) {
  const id = args[0]
  const rig = useRig()
  const active = useActiveWorkspace()
  const ws = useWorkspace(id)
  const live = active.id === id && active.status === 'ready'
  const doc = ws.data
  const dir = doc ? doc.dir : null
  const row = useDataset(dir).data
  const [composer, setComposer] = useState(null)
  const [editing, setEditing] = useState(null)
  const [selected, setSelected] = useState(null)
  const [renaming, setRenaming] = useState(false)
  const jumpRef = useRef(null)
  // a pane narrower than a phone (a split view) stacks the cards as a phone does
  const [narrow, setNarrow] = useState(false)
  const [root, setRoot] = useState(null)
  useEffect(() => {
    if (!root || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width <= NARROW))
    ro.observe(root)
    return () => ro.disconnect()
  }, [root])
  const st = doc ? doc.state : null
  const canvas = useMemo(() => (st ? syncCanvas({ dir, pins: st.pins, notes: st.notes, canvas: st.canvas }) : null), [dir, st])
  const idsKey = canvas ? canvas.cards.map((c) => c.id).join('|') : ''
  const linkKey = canvas ? JSON.stringify(canvas.links) : ''
  const infos = useMemo(() => {
    const m = new Map()
    if (!canvas) return m
    const pins = new Map(st.pins.map((p) => [cardIdOfPin(p.id), p]))
    const notes = new Map(st.notes.map((n) => [n.id, n]))
    const base = new Map(canvas.cards.map((c) => [c.id, c.kind === 'dataset' ? { kind: 'dataset', dir } : pins.has(c.id) ? { kind: c.kind, pin: pins.get(c.id) } : { kind: 'note', note: notes.get(c.id) }]))
    for (const c of canvas.cards) {
      const info = { ...base.get(c.id), row, source: doc.source, dir }
      const from = canvas.links.filter((l) => l.kind === 'from' && l.from === c.id).map((l) => cardTitle(base.get(l.to)))
      if (from.length) info.from = from.join(', ')
      const about = aboutOf(canvas, c.id)
      if (about) { info.aboutId = about; info.about = cardTitle(base.get(about)) }
      if (c.kind === 'note' && editing === c.id) info.editing = true
      m.set(c.id, info)
    }
    return m
  }, [idsKey, linkKey, st && st.pins, st && st.notes, row, dir, editing, doc && doc.source]) // eslint-disable-line react-hooks/exhaustive-deps

  // the page's actions, read by every card through one stable object
  const latest = useRef(null)
  latest.current = { infos, canvas, dir }
  const acts = useMemo(() => {
    const info = (cid) => latest.current.infos.get(cid)
    const go = (s) => rig.openTab(s)
    return {
      go,
      open: (cid) => {
        const i = info(cid)
        if (!i) return
        if (i.kind === 'dataset') go('ds:' + i.dir)
        else if (i.pin && i.pin.spec) go(pinTarget(i.pin))
        else if (i.note && getActive().id === id) setEditing(cid)
      },
      noteAbout: (cid) => setComposer({ about: cid }),
      unpin: (cid) => {
        const i = info(cid)
        if (!i || !i.pin) return
        unpinItem(i.pin.id)
        rig.toast(`Unpinned ${i.pin.label}`, { label: 'Undo', onClick: () => pinItem(i.pin) })
      },
      edit: (cid) => setEditing(cid),
      stopEdit: () => setEditing(null),
      saveEdit: (cid, text, about) => {
        updateNote(cid, text.trim())
        const c = current()
        if (c && aboutOf(c, cid) !== about) saveCanvas(setAbout(c, cid, about))
        setEditing(null)
      },
      removeNote: (cid) => {
        const i = info(cid)
        removeNote(cid)
        if (i && i.note) rig.toast('Removed the note', { label: 'Undo', onClick: () => addNote(i.note.text) })
      },
      options: () => {
        const c = latest.current.canvas
        return c ? c.cards.filter((x) => x.kind !== 'note').map((x) => ({ id: x.id, title: x.id === DATA_ID ? `The dataset ${latest.current.dir}` : cardTitle(info(x.id)) })) : []
      },
    }
  }, [id, rig.openTab, rig.toast]) // eslint-disable-line react-hooks/exhaustive-deps

  if (IS_STATIC) return <div className="rg-dpad" data-el="workspace-canvas"><Empty title={SNAPSHOT} /></div>
  if (ws.error) return <MissingWorkspace id={id} error={ws.error} onRetry={ws.reload} />
  if (!doc || !canvas) return <Loading label="Opening the workspace…" />

  const add = (text, about) => {
    const note = addNote(text)
    if (!note) return
    const c = current()
    if (c) saveCanvas(about ? setAbout(c, note.id, about) : c)
    setComposer(null)
    setSelected(note.id)
  }
  const move = (cid, x, y) => { const c = current(); if (c) saveCanvas(moveCard(c, cid, x, y)) }
  const nudge = (cid, dx, dy) => { const c = current(); if (c) saveCanvas(nudgeCard(c, cid, dx, dy)) }
  const heights = (h) => { const c = current(); if (!c) return; const n = withHeights(c, h); if (n !== c) saveCanvas(n) }
  const labelOf = (cid) => { const i = infos.get(cid); const k = i && i.kind === 'dataset' ? 'Dataset' : i && i.note ? 'Note' : 'Pinned'; return `${k}: ${cardTitle(i)}` }
  const startNote = () => {
    const about = selected && infos.get(selected) && !infos.get(selected).note ? selected : ''
    setComposer({ about })
  }
  const nPins = st.pins.length, nNotes = st.notes.length
  const extras = []
  if (!nPins && !nNotes) extras.push({ key: 'empty', lane: 'results', node: <EmptyHint dir={dir} go={(s) => rig.openTab(s)} />, h: 240 })
  if (!nNotes && !composer && live) extras.push({ key: 'empty-notes', lane: 'analysis', node: <NoteHint onNote={startNote} onAsk={() => rig.openTab('q:' + dir)} />, h: 220 })
  if (composer && live) {
    extras.push({ key: 'form', lane: 'analysis', className: 'k-form', h: 280,
      node: <NoteForm about={composer.about || ''} options={acts.options()} onSave={add} onCancel={() => setComposer(null)} /> })
  }
  const cond = rig.conditionFor ? rig.conditionFor(dir) : null
  const perLane = Object.fromEntries(LANES.map((l) => [l.id, canvas.cards.filter((c) => laneOf(c.kind).id === l.id).length]))
  const phone = rig.isMobile || narrow
  // a lane button brings its lane into view and puts the focus on its first card, which a board selects
  const jump = (laneId) => {
    if (phone) { const el = root && root.querySelector(`[data-el="workspace-stack"] [data-lane="${laneId}"]`); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' }) } else if (jumpRef.current) jumpRef.current(laneId)
    const first = canvas.cards.find((c) => laneOf(c.kind).id === laneId)
    const card = first && root && root.querySelector(`[data-el="board-card"][data-card-id="${first.id}"]`)
    if (card) { card.focus({ preventScroll: !phone }); setSelected(first.id) }
  }
  return (
    <Acts.Provider value={acts}>
      <div ref={setRoot} className={`rg-wsc-page${phone ? ' stacked' : ''}`} data-el="workspace-canvas" data-id={id}>
        <div className="rg-dpad rg-wsc-head">
          <PageHeader title={renaming && live ? <NameInput name={doc.name} onDone={() => setRenaming(false)} /> : doc.name}
            context={(
              <div className="rg-wsc-state">
                <DatasetBadge dir={dir} kind={sourceKind(doc.source)} el="workspace-badge" />
                {cond && cond.model && (
                  <span className="rg-wsc-focus" data-el="workspace-cell"><b>Cell in focus</b> <EntityName kind="model" id={cond.model} name={short(cond.model)} />
                    {cond.harness && <><span aria-hidden="true"> × </span><EntityName kind="harness" name={cond.harness} /></>}</span>
                )}
                <SaveState live={live} active={active} doc={doc} />
              </div>
            )}
            primary={live ? { label: 'Add a note', onClick: startNote, el: 'workspace-add-note' } : { label: 'Open this workspace', onClick: () => openWorkspace(id), el: 'workspace-open' }}
            secondary={[{ label: 'Ask a question', spec: 'q:' + dir, el: 'workspace-ask' }, live && { label: 'Rename', onClick: () => setRenaming(true), el: 'workspace-rename' }]} />
          <nav className="rg-wsc-jump" aria-label="Lanes of the board">
            {LANES.map((l) => (
              <button key={l.id} type="button" data-el="board-lane-jump" data-lane={l.id} onClick={() => jump(l.id)} disabled={!perLane[l.id]}
                data-hint={perLane[l.id] ? `Go to ${l.label}` : `No card in ${l.label} yet: pin from a ${l.label} page to fill it`}>
                <b>{l.label}</b> <span>{plural(perLane[l.id], l.id === 'analysis' ? 'card' : 'card')}</span>
              </button>
            ))}
          </nav>
        </div>
        {phone
          ? <Stack cards={canvas.cards} infos={infos} Body={Body} live={live} onOpen={acts.open} labelOf={labelOf} extras={extras} />
          : <Board spec={spec || 'ws:' + id} cards={canvas.cards} links={canvas.links} infos={infos} Body={Body} live={live} onMove={move} onNudge={nudge} onOpen={acts.open}
              onSelect={setSelected} onHeights={heights} extras={extras} selected={selected} labelOf={labelOf} jumpRef={jumpRef} />}
      </div>
    </Acts.Provider>
  )
}
