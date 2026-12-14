/* Rig · remote/ConnectDialog.jsx — Connect to a machine (docs/REMOTE.md): pick a machine of your SSH config and the
   folder TraceHarness may use there, Check what it has, then Connect: each step ticks, and the tab moves to the
   console on that machine, which is then kept (remoteApi.rememberMachine). Opened on one of those (`preset`), it
   connects at once when its folder holds datasets; opened on a machine never connected to (`host`), it is filled in.
   Either way the machine is checked without a click, and the check also names the other folders there that hold
   datasets (Use fills one in), so a first connection lands on the data and not on an empty default folder. */
import { useEffect, useRef, useState } from 'react'
import { fmt } from '../data'
import { Modal } from '../ui'
import { MachineFields, NoHosts, Steps, useMachine } from './Machine'
import * as R from './remoteApi'
import './remote.css'

function CheckLines({ c, host, onUse }) {
  if (c.error) return <p className="rg-rem-err" role="alert">{c.error}</p>
  const n = (c.datasets || []).length
  const found = c.found || []
  return (<>
    <ul className="rg-rem-said">
      <li className={c.ok_python ? 'ok' : 'bad'}>{host} has Python {c.python}{!c.ok_python && <b className="rg-red"> · TraceHarness needs 3.10 or newer</b>}</li>
      <li className={n ? 'ok' : 'none'}><span className="rg-mono rg-break">{c.folder}</span>{' · '}
        {n > 0 ? <>{fmt.plural(n, 'dataset')}<span className="rg-mute">: {c.datasets.slice(0, 6).join(', ')}{n > 6 ? ', …' : ''}</span></>
          : c.exists ? 'No datasets in this folder yet' : 'No datasets in this folder: it is new, and is made when you connect'}
        {!c.writable && <b className="rg-red"> · not writable</b>}</li>
      {c.unsafe ? <li className="bad rg-red">{c.unsafe} can be changed by other users: pick a folder only you can write.</li>
        : <li className="ok">{c.installed ? 'TraceHarness is already there.' : 'TraceHarness will be copied there once (about 4 MB, then its packages from PyPI).'}</li>}
    </ul>
    {n === 0 && found.length > 0 && (
      <div className="rg-rem-found" data-el="connect-found">
        <p className="rg-rem-foundh">Your data on {host} is in:</p>
        <ul>{found.map((f) => (
          <li key={f.folder}><span className="rg-mono rg-break">{f.folder}</span><span className="rg-small rg-dim">{fmt.plural(f.datasets, 'dataset')}</span>
            <button type="button" className="rg-btn sm" aria-label={`Use ${f.folder}`} onClick={() => onUse(f.folder)}>Use</button></li>))}
        </ul>
      </div>)}
  </>)
}

export function ConnectDialog({ open, onClose, onStart, preset = null, host: at = null }) {
  const m = useMachine(open, (preset && preset.host) || at)
  const [folder, setFolder] = useState(preset ? preset.folder : R.DEFAULT_FOLDER)
  const [said, setSaid] = useState(null)
  const [busy, setBusy] = useState(false)
  const [conn, setConn] = useState(null)
  const host = m.host

  // a connection under way: ask for its steps until it is ready (then go there) or failed
  useEffect(() => {
    if (!conn || conn.state !== 'connecting') return undefined
    const t = setTimeout(() => {
      R.connectionStatus(conn.id).then((next) => {
        setConn(next)
        if (next.state === 'ready' && next.url) arrive(next)
      }, (e) => setConn({ ...conn, state: 'failed', error: e.message }))
    }, 500)
    return () => clearTimeout(t)
  }, [conn])

  const checkAt = async (h, f) => {
    setBusy(true); setSaid(null)
    let c
    try { c = await R.checkMachine(h, f.trim()) } catch (e) { c = { error: e.message } }
    setSaid(c); setBusy(false)
    return c
  }
  const check = () => checkAt(host, folder)
  // connected: keep the machine and folder for next time, then go there
  const arrive = (c, f = folder) => { R.rememberMachine(host, f.trim()); R.goTo(R.remoteUrl(c.url, c.id)) }
  const go = async (f = folder) => {
    setBusy(true)
    try {
      const c = await R.connectMachine(host, f.trim())
      R.markUsed()
      if (onStart) onStart()
      setConn(c)
      if (c.state === 'ready' && c.url) arrive(c, f)
    } catch (e) { setConn({ state: 'failed', error: e.message, steps: [] }) }
    setBusy(false)
  }
  // opened on a machine: check it without a click. One connected to before connects at once when its folder holds
  // datasets (or nothing better was found); an empty one stays here, with the folders that hold the data.
  const started = useRef(false)
  useEffect(() => {
    if (!open || started.current || !(preset || at) || !host) return
    started.current = true
    checkAt(host, folder).then((c) => {
      if (!preset || !c || c.error) return
      if ((c.datasets || []).length > 0 || !(c.found || []).length) go()
    })
  })
  const use = (f) => { setFolder(f); checkAt(host, f) }
  // closing while it connects ends that connection: nothing is left to start on the machine afterwards
  const close = () => {
    if (conn && conn.id && conn.state === 'connecting') R.disconnectMachine(conn.id).catch(() => {})
    setConn(null); setSaid(null); onClose()
  }
  const connecting = conn && conn.state === 'connecting'
  const held = busy || connecting
  return (
    <Modal open={open} onClose={close} title={host ? `Connect to ${host}` : 'Connect to a machine'} el="connect-dialog" width="36rem"
      footer={<div className="rg-row rg-rem-foot">
        <button type="button" className="rg-btn ghost" onClick={check} disabled={!host || held}>Check</button>
        <span className="rg-grow" />
        <button type="button" className="rg-btn" onClick={close}>Cancel</button>
        <button type="button" className="rg-btn pri" onClick={() => go()} disabled={!host || held}>{connecting ? 'Connecting…' : 'Connect'}</button>
      </div>}>
      <p className="rg-small rg-dim">Work with the datasets of one folder on a lab machine, over your own SSH connection. Only that folder is read or written; your keys and API key stay on this computer.</p>
      <fieldset className="rg-rem-fields" disabled={!!connecting}>
        <MachineFields m={m} onChange={() => setSaid(null)} />
        <label className="rg-fld rg-rem-span">Folder on that machine
          <input className="rg-inp rg-mono" aria-label="Folder on that machine" value={folder} disabled={!!connecting} onChange={(e) => { setFolder(e.target.value); setSaid(null) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && host && !held) check() }} />
        </label>
      </fieldset>
      <NoHosts m={m} />
      {busy && !said && !conn && <p className="rg-rem-checking" data-el="connect-checking"><span className="rg-rem-spin" aria-hidden="true" />Looking at {host}…</p>}
      {said && !conn && <div className="rg-rem-check" data-el="connect-check"><CheckLines c={said} host={host} onUse={use} /></div>}
      {conn && <Steps steps={conn.steps} el="connect-steps" />}
      {conn && conn.error && <p className="rg-rem-err" role="alert" data-el="connect-error">{conn.error}</p>}
    </Modal>
  )
}
