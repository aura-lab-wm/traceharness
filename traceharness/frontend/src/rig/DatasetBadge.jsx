/* Rig · DatasetBadge.jsx — a dataset as a two-part ink tag: its folder id on paper, then how it came to be
   (Recorded, Imported, Captured…) in ink with the kind's icon. The " · " between the parts is for a screen reader
   and for copied text; the tag draws the parts apart. */
import { Fragment } from 'react'
import { KINDS } from './datasetInfo'

const cx = (...a) => a.filter(Boolean).join(' ')

/** A dataset's folder id that wraps only after "_" or "-" (llma4se_ / live), never inside a word. */
export function DatasetId({ dir }) {
  const parts = String(dir ?? '').split(/(?<=[_-])(?=.)/)
  return <span className="rg-dsid">{parts.map((p, i) => <Fragment key={i}>{i > 0 && <wbr />}{p}</Fragment>)}</span>
}

/** The kind's icon (rig.css .rg-kdot-<dot>), in the colour of the text around it. */
export function KindIcon({ kind }) {
  const k = KINDS[kind] || KINDS.recorded
  return <span className={`rg-kdot rg-kdot-${k.dot}`} aria-hidden="true" />
}

/** <DatasetBadge dir kind long? el? className?/> — `long` says the kind in full ("Recorded agents"). */
export function DatasetBadge({ dir, kind, long = false, el, className }) {
  const k = KINDS[kind] || KINDS.recorded
  return (
    <span className={cx('rg-dsb', className)} data-el={el} data-kind={KINDS[kind] ? kind : 'recorded'}>
      <span className="rg-dsb-id"><DatasetId dir={dir} /></span>
      <span className="sr-only"> · </span>
      <span className="rg-dsb-how"><KindIcon kind={kind} />{long ? k.label : k.short}</span>
    </span>
  )
}
