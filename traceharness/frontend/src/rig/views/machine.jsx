/* Rig · views/machine.jsx — a machine's page (machine/MachinePage.jsx): `machine:here` is this computer, `machine:<name>`
   a machine of your SSH config. A static export has no machine to reach. */
import { can } from '../../environment'
import { Unavailable } from '../unavailable'
import { MachinePage } from '../machine/MachinePage'

function MachineView({ args }) {
  if (!can('run.local')) return <Unavailable capability="run.local" what="A machine's page" />
  return <MachinePage key={args[0] || ''} host={args[0] || null} />
}

const titleOf = (args) => (!args[0] ? 'Run on a machine' : args[0] === 'here' ? 'This computer' : args[0])

export const views = {
  machine: { tag: 'Machine', title: titleOf, render: MachineView,
    crumbs: (args) => [['New workspace', 'new'], [titleOf(args)]],
    palette: () => [{ title: 'Run on a machine', detail: "a machine's GPUs, the models that fit, and runs on it", spec: 'machine:here',
      keywords: 'machine gpu bg ssh serve model ollama llama llmfit run fit' }] },
}
