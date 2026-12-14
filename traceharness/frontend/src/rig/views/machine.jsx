/* Rig · views/machine.jsx — a machine's page (machine/MachinePage.jsx): `machine:here` is this computer, `machine:<name>`
   a machine of your SSH config. A static export has no machine to reach. */
import { useEffect } from 'react'
import { can } from '../../environment'
import { useApi } from '../data'
import { Unavailable } from '../unavailable'
import { MachinePage } from '../machine/MachinePage'
import * as R from '../remote/remoteApi'

/* The console on another machine reads and adds datasets only: its GPUs and runs are driven from this computer's
   console, so Machines opens that machine's page there. */
function Away({ host }) {
  const here = useApi('/remote/here')
  const remote = here.data && here.data.remote
  const name = host && host !== 'here' ? host : remote && remote.label
  const url = remote && remote.back && name ? R.machineUrl(remote.back, name) : null
  useEffect(() => { if (url) R.goTo(url) }, [url])
  if (!remote) return null
  return <p className="rg-dpad rg-small" data-el="machine-away">{url
    ? <>Opening {name}'s GPUs and runs in your own computer's console… <a className="rg-tlink" href={url}>Open it</a></>
    : <>{name}'s GPUs and runs are on your own computer's console: open it there, then Machines › {name}.</>}</p>
}

function MachineView({ args }) {
  if (R.onAnotherMachine()) return <Away host={args[0] || null} />
  if (!can('run.local')) return <Unavailable capability="run.local" what="A machine's page" />
  return <MachinePage key={args[0] || ''} host={args[0] || null} />
}

const titleOf = (args) => (!args[0] ? 'Run on a machine' : args[0] === 'here' ? 'This computer' : args[0])

export const views = {
  machine: { tag: 'Machine', title: titleOf, render: MachineView,
    crumbs: (args) => [['New workspace', 'new'], [titleOf(args)]],
    palette: () => [{ title: 'Run on a machine', detail: "a machine's GPUs, the models that fit, and runs on it", spec: 'machine:here',
      keywords: 'machine gpu ssh serve model ollama llama llmfit run fit' }] },
}
