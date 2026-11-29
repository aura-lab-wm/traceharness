/* Rig · workspaceSession.js — the shell's side of saved workspaces (workspaces.js): the hash's w= names the
   workspace in focus. A link or a reload that names one brings its state back; a hash without w= is the
   console as it always was. Every route while one is in focus is its layout; leaving the page saves it. */
import { useEffect } from 'react'
import { IS_STATIC } from '../api'
import { activate, deactivate, flushWorkspace, getActive, isOpening, noteRoute, setNavigator, useActiveWorkspace } from './workspaces'
import { recallTab, restoreScrolls, scrollKey } from './navMemory'

export function useWorkspaceSession(route, commit) {
  const ws = useActiveWorkspace()
  useEffect(() => {
    setNavigator((next) => commit(next))
    return () => setNavigator(null)
  }, [commit])
  const w = route.w
  useEffect(() => {
    if (IS_STATIC) return
    const cur = getActive()
    if (w && w !== cur.id && !isOpening(w)) activate(w)
    else if (!w && cur.id) deactivate()
  }, [w])
  useEffect(() => {
    if (ws.status === 'ready' && w && w === ws.id) noteRoute(route)
  }, [route, w, ws.id, ws.status])
  // a workspace just put back: each of its pages returns to where it was scrolled
  useEffect(() => {
    if (ws.gen > 0 && ws.status === 'ready') restoreScrolls((el) => recallTab(scrollKey(el)))
  }, [ws.gen]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const save = () => { flushWorkspace({ keepalive: true }) }
    const hidden = () => { if (document.visibilityState === 'hidden') save() }
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', hidden)
    return () => { window.removeEventListener('pagehide', save); document.removeEventListener('visibilitychange', hidden) }
  }, [])
  return ws
}
