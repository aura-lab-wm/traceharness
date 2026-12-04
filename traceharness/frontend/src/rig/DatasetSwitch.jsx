/* Rig · DatasetSwitch.jsx — the dataset badge of a page header as a switch: its menu lists every dataset grouped by
   task type when there is more than one (coding, computer use, browser use), else by kind (DatasetOption), and one click shows the same page for another dataset (the shell's switchDataset). Inside a
   workspace, which keeps its dataset, the menu says where each other dataset opens: in its own open workspace, or
   outside this one. ↑ ↓ Home End move between the options, Esc closes. */
import { useEffect, useRef, useState } from 'react'
import { useRig } from './context'
import { Icon } from './ui'
import { DatasetBadge } from './DatasetBadge'
import { DatasetOption } from './DatasetOption'
import { KINDS, TASK_TYPES, datasetName, groupDatasets } from './datasetInfo'
import { Term } from './Term'
import { useActiveWorkspace } from './workspaces'
import { useOpenWorkspaces } from './openWorkspaces'
import { switchPlan, planWords } from './datasetMove'

const cx = (...a) => a.filter(Boolean).join(' ')

export function DatasetSwitch({ dir, kind }) {
  const rig = useRig()
  const active = useActiveWorkspace()
  const open = useOpenWorkspaces()
  const [shown, setShown] = useState(false)
  const ref = useRef(null)
  const w = rig.state && rig.state.w
  const ws = w && active.id === w && active.doc ? active.doc : null
  useEffect(() => {
    if (!shown) return undefined
    const off = (e) => { if (ref.current && !ref.current.contains(e.target)) setShown(false) }
    document.addEventListener('mousedown', off)
    // the dataset in view first, for the arrows
    const cur = ref.current && (ref.current.querySelector('[role="option"][aria-selected="true"]') || ref.current.querySelector('[role="option"]'))
    if (cur) cur.focus({ preventScroll: true })
    return () => document.removeEventListener('mousedown', off)
  }, [shown])
  const datasets = rig.datasets || []
  const close = () => { setShown(false); const b = ref.current && ref.current.querySelector('.rg-dsw-bb'); if (b) b.focus() }
  const keys = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return }
    const opts = [...ref.current.querySelectorAll('[role="option"]')]
    const i = opts.indexOf(document.activeElement)
    const to = { ArrowDown: Math.min(opts.length - 1, i + 1), ArrowUp: Math.max(0, i - 1), Home: 0, End: opts.length - 1 }[e.key]
    if (to == null || !opts.length) return
    e.preventDefault(); opts[to].focus()
  }
  const pick = (name) => { setShown(false); if (name !== dir && rig.switchDataset) rig.switchDataset(name) }
  return (
    <span className="rg-dsw rg-dsw-badge" ref={ref} data-el="dataset-switch">
      <button type="button" className="rg-dsw-bb" aria-haspopup="listbox" aria-expanded={shown} aria-label={`Dataset ${dir}. Switch dataset`}
        data-hint="Switch dataset: the same page for another one" onClick={() => setShown(!shown)}>
        <DatasetBadge dir={dir} kind={kind} /><Icon name="chevrons" size={14} />
      </button>
      {shown && (
        <div className="rg-dsw-m" onKeyDown={keys}>
          <p className="rg-dsw-what" data-el="what-is-a-dataset">What is a <Term slug="dataset">dataset</Term>? One folder of runs under data/runs. The page stays; its dataset changes.</p>
          {ws && <p className="rg-dsw-what" data-el="dataset-switch-note">{ws.name} keeps {ws.dir}: another dataset opens in its own open workspace, else outside this one.</p>}
          <div role="listbox" aria-label="Datasets" className="rg-dsw-l">
            {groupDatasets(datasets).map((g) => (
              <div key={g.kind} role="group" aria-label={`${g.label} · ${g.count}`} className="rg-dsw-g">
                <span className="rg-dsw-gh" aria-hidden="true">{g.type ? <Icon name={TASK_TYPES[g.kind].icon} size={13} /> : <span className={`rg-kdot rg-kdot-${KINDS[g.kind].dot}`} />}{g.label}<span className="rg-dsw-gn">{g.count}</span></span>
                {g.rows.map((r) => {
                  const here = r.name === dir
                  const words = here ? null : planWords(switchPlan(r.name, { w, wsDir: ws ? ws.dir : null, open }))
                  return (
                    <button key={r.name} type="button" role="option" data-dir={r.name} aria-selected={here} className={cx('rg-dsw-o', here && 'on')}
                      aria-label={`${datasetName(r)}${datasetName(r) !== r.name ? `, folder ${r.name}` : ''}${words ? `, ${words}` : ''}`}
                      aria-disabled={here || undefined} data-here={here ? '' : undefined} data-hint={here ? `${datasetName(r)} · in view` : undefined}
                      onClick={() => pick(r.name)}>
                      <span className="rg-dsw-ot"><DatasetOption row={r} badge={!!g.type} />{words && <small className="rg-dsw-ow" data-el="dataset-switch-where">{words}</small>}</span>
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          <button type="button" className="rg-dsw-o all" data-el="nav-datasets" onClick={() => { setShown(false); rig.openTab('new:load') }}>All datasets<Icon name="right" size={13} /></button>
        </div>
      )}
    </span>
  )
}
