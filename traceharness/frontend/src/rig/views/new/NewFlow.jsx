/* Rig · views/new/NewFlow.jsx — the new-workspace flow: the progress bar, the three doors and the open door's
   panel, or step 2 (the name). Every choice is kept under one tab-state key ('new'), so Back, a door switch or a
   step back finds what was typed and picked. */
import { useState } from 'react'
import { IS_STATIC } from '../../../api'
import { useRig, useTabState } from '../../context'
import { useDatasets } from '../../data'
import { PageHeader, Icon, Note } from '../../ui'
import { KindIcon } from '../../DatasetBadge'
import { BrandMark } from '../../brand/BrandMark'
import { KINDS, kindsHere } from '../../datasetInfo'
import { FLOW, STEPS, DOORS, parseFlow, flowSpec, stepIndex } from './flow'
import { LoadDoor } from './LoadDoor'
import { FilesDoor } from './FilesDoor'
import { HfDoor } from './HfDoor'
import { RecordDoor } from './RecordDoor'
import { NameStep } from './NameStep'
import './new.css'

const cx = (...a) => a.filter(Boolean).join(' ')
const SNAPSHOT = 'Saved workspaces are kept by the console on your computer; a read-only snapshot has none. The doors below show what each one reads here.'

function Steps({ current, onStep, picked }) {
  const at = stepIndex(current)
  return (
    <ol className="rg-new-steps" data-el="new-steps" aria-label="Steps">
      {STEPS.map((s, i) => {
        const reach = i < at || (i === 1 && picked && at === 0)
        const body = <><span className="rg-new-k" aria-hidden="true">{i < at ? <Icon name="check" size={14} /> : i + 1}</span><span>{s.label}</span></>
        return (
          <li key={s.id} aria-current={i === at ? 'step' : undefined} className={cx(i < at && 'done')} data-step={s.id}>
            {reach && i < 2 ? <button type="button" className="rg-new-stepb" onClick={() => onStep(s.id)}>{body}</button> : body}
          </li>
        )
      })}
    </ol>
  )
}

/** What a door's workspace is badged: the load door keeps each dataset's own badge, of the kinds here. */
const solo = (kind) => <span key={kind} className="rg-dsb solo"><span className="rg-dsb-how"><KindIcon kind={kind} />{KINDS[kind].short}</span></span>
function DoorBadge({ door, rows }) {
  if (door.kinds) return <small className="rg-new-badge">Badged {door.kinds.map((k, i) => <span key={k}>{i ? ' or ' : ''}{solo(k)}</span>)}</small>
  if (door.id !== 'load') return <small className="rg-new-badge">Badged {solo(door.kind)}</small>
  return <small className="rg-new-badge" data-el="door-load-kinds">Each keeps its own badge {kindsHere(rows).map(solo)}</small>
}

function Doors({ door, onPick, loadHint, rows }) {
  return (
    <div className="rg-new-doors" role="group" aria-label="Where is your data?" data-el="new-doors">
      {DOORS.map((d) => (
        <button key={d.id} type="button" className="rg-new-door" aria-pressed={door === d.id} data-el={d.el} onClick={() => onPick(d.id)}>
          <span className="rg-new-art" aria-hidden="true">{d.brand ? <BrandMark kind="source" name={d.brand} /> : <Icon name={d.icon} size={26} />}</span>
          <strong>{d.title}</strong>
          <span className="rg-new-lead">{d.lead}</span>
          {d.id === 'load' && loadHint && <small className="rg-new-hint">{loadHint}</small>}
          <DoorBadge door={d} rows={rows} />
        </button>
      ))}
    </div>
  )
}

const hintOf = (rows) => {
  const names = (rows || []).map((r) => r.name)
  if (!names.length) return null
  const shown = names.slice(0, 2).map((n, i) => <span key={n}>{i ? ', ' : ''}<span className="rg-mono">{n}</span></span>)
  return <>{shown}{names.length > 2 ? ` and ${names.length - 2} more` : ''}</>
}

export function NewFlow({ args }) {
  const { openTab } = useRig()
  const f = parseFlow(args)
  const ds = useDatasets()
  // the dataset step 2 last named, so the progress bar can step forward again after a Back
  const [picked, setPicked] = useTabState(FLOW, 'picked', null)
  const [creating, setCreating] = useState(false)
  const go = (next) => openTab(flowSpec(next), { replace: true })
  const toName = (dir, door) => { setPicked({ dir, door }); go({ step: 'name', dir, door }) }
  const onStep = (id) => {
    if (id === 'where') go({ door: f.door || (picked && picked.door) })
    else if (id === 'name' && picked) go({ step: 'name', dir: picked.dir, door: picked.door })
  }
  const step = creating ? 'open' : f.step
  // the plain address opens on the data already here, so the page is never empty under the doors
  const door = f.door || (f.step === 'where' ? 'load' : null)
  return (
    <div className="rg-dpad rg-new" data-el="new-workspace" data-door={door || undefined} data-step={f.step}>
      <PageHeader title="New workspace" el="new-head"
        subtitle={f.step === 'name' ? 'Name it, and the workspace opens with the data loaded.' : 'Load data that is here, import session files, take a dataset from Hugging Face, or record new runs.'} />
      {IS_STATIC && <Note el="new-snapshot"><div>{SNAPSHOT}</div></Note>}
      <div className="rg-new-board">
        <Steps current={step} onStep={onStep} picked={!!picked && f.step === 'where'} />
        {f.step === 'name'
          ? <NameStep dir={f.dir} door={f.door} onBack={() => go({ door: f.door })} onCreating={setCreating} />
          : <>
            <Doors door={door} onPick={(d) => go({ door: d })} loadHint={hintOf(ds.data)} rows={ds.data} />
            <div className="rg-new-panel" data-el={`new-${door}`}>
              {door === 'load' && <LoadDoor vs={args[1] || null} onUse={IS_STATIC ? null : (dir) => toName(dir, 'load')} onAdd={IS_STATIC ? null : () => go({ door: 'hf' })} />}
              {door === 'files' && <FilesDoor onUse={(dir) => toName(dir, 'files')} />}
              {door === 'hf' && <HfDoor tab={f.tab} onTab={(tab) => go({ door: 'hf', tab })} onUse={(dir) => toName(dir, 'hf')} />}
              {door === 'record' && <RecordDoor tab={f.tab} onTab={(tab) => go({ door: 'record', tab })} onUse={(dir) => toName(dir, 'record')} />}
            </div>
          </>}
      </div>
    </div>
  )
}
