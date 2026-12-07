/* Rig · views/new/LoadDoor.jsx — "Load existing data": the one list of the datasets on this computer (the Datasets table,
   home.jsx DatasetLibrary, with Use on each row), the Map, and your captured sessions. Use goes to step 2; ↵ on a row
   uses it, A opens the import door. Captured sessions are private: they are offered as one line, read with the private
   opt-in. */
import { useApi, useDatasets, useSettings, fmt } from '../../data'
import { can } from '../../../environment'
import { Go, Empty, Icon } from '../../ui'
import { DatasetBadge } from '../../DatasetBadge'
import { capturedCount } from './flow'
import { DatasetLibrary } from '../home'
import { useState } from 'react'
import { MODE } from '../../../environment'
import { ConnectDialog } from '../../remote/ConnectDialog'
import { onAnotherMachine } from '../../remote/remoteApi'

function CapturedLine({ onUse }) {
  const st = useApi(can('capture.local') ? '/capture/status' : null)
  const runs = useApi(can('capture.local') ? '/capture/runs?limit=25' : null)
  const n = capturedCount(st.data, runs.data && runs.data.rows)
  if (!n) return null
  return (
    <li className="rg-new-ds rg-new-ds-cap" data-el="new-load-captured">
      <div className="rg-new-ds-h"><b className="rg-new-ds-n">Your captured sessions</b><DatasetBadge dir="captured" kind="captured" /></div>
      <p className="rg-small rg-dim">{fmt.plural(n, 'run')} recorded on this computer. Private: kept out of every list and export.</p>
      <div className="rg-new-ds-a"><button type="button" className="rg-btn pri" data-el="new-load-use-captured" onClick={() => onUse('captured')}>Use these sessions</button></div>
    </li>
  )
}

export function LoadDoor({ onUse, onAdd, vs = null }) {
  const [remote, setRemote] = useState(false)
  // a console on another machine does not connect further; an export connects nowhere
  const canConnect = MODE !== 'export' && !onAnotherMachine()
  const ds = useDatasets()
  const st = useSettings()
  const folder = st.data && st.data.results_root
  const all = ds.data || []
  const total = all.reduce((a, r) => a + (r.runs || 0), 0)
  return (
    <section className="rg-new-load" aria-labelledby="rg-new-load-h">
      <div className="rg-new-head">
        <h3 className="sr-only" id="rg-new-load-h">Load existing data</h3>
        {ds.data && <p className="rg-small rg-dim" data-el="new-load-count">{fmt.plural(all.length, 'dataset')} · {fmt.int(total)} runs on this computer{folder && <>, in <span className="rg-mono rg-break">{folder}</span></>} · <Go spec="canvas" className="rg-tlink" el="new-load-map">See them on the Map</Go>
          {canConnect && <> · <button type="button" className="rg-tlink" data-el="new-load-remote" onClick={() => setRemote(true)}>On another machine (SSH)</button></>}</p>}
        <ConnectDialog open={remote} onClose={() => setRemote(false)} />
      </div>
      <DatasetLibrary onUse={onUse} onAdd={onAdd} vs={vs}
        empty={<Empty title="No dataset is on this computer yet." el="new-load-empty">Import a dataset or record your own sessions: the two other doors above.</Empty>}
        after={<ul className="rg-new-dslist"><CapturedLine onUse={onUse} /></ul>} />
      <p className="rg-small rg-mute"><Icon name="info" size={13} /> Using a dataset copies nothing: the workspace points at it, and keeps what you do with it.</p>
    </section>
  )
}
