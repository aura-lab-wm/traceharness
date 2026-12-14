/* Rig · remote/here.js — the machine this console runs on, by name: null on this computer, the machine's name when the
   tab shows a console on another machine (docs/REMOTE.md), so a page can say where its workspaces and data are kept. */
import { useApi } from '../data'
import { MODE } from '../../environment'
import { onAnotherMachine } from './remoteApi'

export function useMachineName() {
  const away = MODE !== 'export' && onAnotherMachine()
  const here = useApi(away ? '/remote/here' : null)
  return away && here.data && here.data.remote ? here.data.remote.label : null
}
