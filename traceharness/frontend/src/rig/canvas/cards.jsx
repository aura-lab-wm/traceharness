/* Rig · canvas/cards.jsx — what a board card holds: the dataset (badge, counts, where it came from, models), a
   pin (its kind, title, the numbers it was pinned with, model × harness, Open), a note (the reader's words in
   Literata, what it is about). The board and the phone stack draw the same bodies. */
import { useEffect, useRef, useState } from 'react'
import { DatasetBadge } from '../DatasetBadge'
import { EntityName } from '../EntityDot'
import { fmt, short } from '../data'
import { sourceKind, sourceParts, whenWords } from './words'

const PIN_WORDS = { run: 'Run', event: 'Step', cell: 'Result cell', figure: 'Figure', answer: 'Answer', pin: 'Pinned' }
const MODELS_SHOWN = 4

/** Where the data came from, ids in the id face. */
export function SourceLine({ source, el = 'workspace-source', className = 'rg-wsl-src' }) {
  const parts = sourceParts(source)
  if (!parts) return null
  return <p className={className} data-el={el}>{parts.map((p, i) => (p.id ? <span key={i} className="rg-mono">{p.id}</span> : <span key={i}>{p.text}</span>))}</p>
}

/** One line naming a card: the dataset id, a pin's label, a note's first words. */
export function cardTitle(info) {
  if (!info) return ''
  if (info.kind === 'dataset') return info.dir
  if (info.pin) return info.pin.label || info.pin.id
  if (info.note) { const t = info.note.text.trim().replace(/\s+/g, ' '); return t.length > 48 ? `${t.slice(0, 47)}…` : t }
  return ''
}

export function DatasetBody({ dir, row, source, actions }) {
  const ms = (row && row.models) || []
  // counts only: the dataset's rates are Results'
  const n = row ? [[row.runs, 'run', 'runs'], [row.tasks.length, 'task', 'tasks'], [ms.length, 'model', 'models'], [row.harnesses.length, 'harness', 'harnesses']] : []
  return (
    <div className="rg-wsc-body" data-el="workspace-dataset-card">
      <div className="rg-wsc-kind"><span>Dataset</span></div>
      <DatasetBadge dir={dir} kind={sourceKind(source)} />
      {row && row.display_name && row.display_name !== dir && <p className="rg-wsc-sub">{row.display_name}</p>}
      <SourceLine source={source} el="card-source" className="rg-wsc-sub" />
      {row ? (
        <dl className="rg-wsc-kv">
          {n.map(([v, w, ws]) => <div key={w}><dt className="sr-only">{ws}</dt><dd><b>{fmt.int(v)}</b> {v === 1 ? w : ws}</dd></div>)}
        </dl>
      ) : <p className="rg-wsc-sub">This dataset is not on this computer any more.</p>}
      {ms.length > 0 && (
        <ul className="rg-wsc-ents" aria-label="Models">
          {ms.slice(0, MODELS_SHOWN).map((m) => <li key={m}><EntityName kind="model" id={m} name={short(m)} /></li>)}
          {ms.length > MODELS_SHOWN && <li className="rg-wsc-more">+{ms.length - MODELS_SHOWN} more</li>}
        </ul>
      )}
      {actions}
    </div>
  )
}

export function PinBody({ pin, from, actions }) {
  return (
    <div className="rg-wsc-body" data-el="workspace-pin" data-id={pin.id}>
      <div className="rg-wsc-kind"><span className="rg-wsc-pinned"><span className="rg-pinmark" aria-hidden="true" />{PIN_WORDS[pin.kind] || PIN_WORDS.pin}</span></div>
      <h3 className="rg-wsc-title">{pin.label || pin.id}</h3>
      {pin.value && <p className="rg-wsc-val">{pin.value}</p>}
      {(pin.model || pin.harness) && (
        <p className="rg-wsc-cond">
          {pin.model && <EntityName kind="model" id={pin.model} name={short(pin.model)} />}
          {pin.model && pin.harness && <span aria-hidden="true">×</span>}
          {pin.harness && <EntityName kind="harness" name={pin.harness} />}
        </p>
      )}
      {pin.note && <p className="rg-wsc-pnote">{pin.note}</p>}
      {from && <p className="rg-wsc-rel" data-el="card-from">Comes from {from}</p>}
      {actions}
    </div>
  )
}

export function NoteBody({ note, about, actions, editing }) {
  const when = whenWords(note.at)
  return (
    <div className="rg-wsc-body rg-wsc-notebody" data-el="workspace-note" data-id={note.id}>
      {editing || <blockquote className="rg-wsc-note">{note.text}</blockquote>}
      {!editing && about && <p className="rg-wsc-rel" data-el="note-about">About {about}</p>}
      {!editing && when && <p className="rg-wsc-who">You wrote this {when}</p>}
      {!editing && actions}
    </div>
  )
}

/** The note form: the words, and the card it is about. `options` [{id, title}]. */
export function NoteForm({ text = '', about = '', options, onSave, onCancel, saveLabel = 'Add note', el = 'workspace-note' }) {
  const [t, setT] = useState(text)
  const [a, setA] = useState(about || '')
  const ref = useRef(null)
  useEffect(() => { if (ref.current) ref.current.focus() }, [])
  useEffect(() => { setA(about || '') }, [about])
  const save = () => { if (t.trim()) onSave(t, a || null) }
  return (
    <form className="rg-wsc-form" data-el={`${el}-form`} onSubmit={(e) => { e.preventDefault(); save() }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onCancel() } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save() } }}>
      <label className="rg-wsc-flabel" htmlFor={`${el}-text`}>Your note</label>
      <textarea ref={ref} id={`${el}-text`} className="rg-inp rg-wsc-ta" data-el={`${el}-input`} rows={4} maxLength={20000} value={t} onChange={(e) => setT(e.target.value)} />
      <label className="rg-wsc-flabel" htmlFor={`${el}-about`}>About</label>
      <select id={`${el}-about`} className="rg-selc" data-el={`${el}-about`} value={a} onChange={(e) => setA(e.target.value)}>
        <option value="">Nothing on the board</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
      </select>
      <div className="rg-wsc-acts">
        <button type="button" className="rg-btn sm ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" className="rg-btn sm pri" data-el={`${el}-add`} disabled={!t.trim()}>{saveLabel}</button>
      </div>
    </form>
  )
}
