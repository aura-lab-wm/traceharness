/* Rig · remote/Machine.jsx — what the Connect and Serve dialogs share: the machine picker (a Host of ~/.ssh/config, or
   a name one of its patterns takes) and the list of steps a start walks through. */
import { useState } from 'react'
import { useApi } from '../data'

const MARK = { todo: '', doing: '', done: '✓', failed: '✗' }

/** `start`: a machine to begin on (one connected to before); a name no Host of the config has goes in the typed field. */
export function useMachine(open, start = null) {
  const hosts = useApi(open ? '/remote/hosts' : null)
  const aliases = (hosts.data && hosts.data.aliases) || []
  const patterns = (hosts.data && hosts.data.patterns) || []
  const [pick, setPick] = useState(start)
  const [typed, setTyped] = useState(start || '')
  const unlisted = pick !== null && pick !== '' && !!hosts.data && !aliases.includes(pick)
  const chosen = pick === null ? aliases[0] || '' : unlisted ? '' : pick
  return { loaded: !!hosts.data, aliases, patterns, chosen, typed, host: chosen || typed.trim(), setPick, setTyped }
}

export function MachineFields({ m, onChange }) {
  return (<>
    <label className="rg-fld">Machine
      <select className="rg-selc" aria-label="Machine" value={m.chosen} onChange={(e) => { m.setPick(e.target.value); onChange() }}>
        {m.aliases.map((h) => <option key={h} value={h}>{h}</option>)}
        <option value="">Another machine…</option>
      </select>
    </label>
    {m.chosen === '' && (
      <label className="rg-fld">Machine name
        <input className="rg-inp" aria-label="Machine name" value={m.typed} placeholder={m.patterns.length ? `e.g. a name like ${m.patterns.join(', ')}` : 'a Host of your ~/.ssh/config'}
          onChange={(e) => { m.setTyped(e.target.value); onChange() }} />
      </label>
    )}
  </>)
}

export function NoHosts({ m }) {
  if (!m.loaded || m.aliases.length || m.patterns.length) return null
  return <p className="rg-small rg-amb" data-el="connect-no-hosts">No machine is in ~/.ssh/config yet: add a Host there, connect once in a terminal, then come back.</p>
}

export function Steps({ steps, el }) {
  if (!steps || !steps.length) return null
  return (
    <ol className="rg-rem-steps" data-el={el}>{steps.map((s) => (
      <li key={s.id} className={`rg-rem-step ${s.state}`} aria-current={s.state === 'doing' ? 'step' : undefined}><span className="rg-rem-mark" aria-hidden="true">{MARK[s.state] || ''}</span>
        <span>{s.label}{s.detail && <span className="rg-mute"> · {s.detail}</span>}</span></li>))}</ol>
  )
}
