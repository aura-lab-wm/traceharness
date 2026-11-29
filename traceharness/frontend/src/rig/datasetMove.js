/* Rig · datasetMove.js — where a page for another dataset opens. PURE.
   A workspace keeps its own dataset. With no workspace in focus, or for the dataset of the one in focus, the page
   changes in place; for another dataset it opens in that dataset's workspace when one is open as a tab, else outside
   the workspace (its tab stays, one click away). */

/** { how: 'here' } | { how: 'workspace', id, name } | { how: 'outside' }. `w` is the workspace in focus, `wsDir` its
 *  dataset, `open` the workspaces open as tabs ({ id, name, dir }). */
export function switchPlan(dir, { w = null, wsDir = null, open = [] } = {}) {
  if (!w || dir === wsDir) return { how: 'here' }
  const tab = open.find((x) => x.id !== w && x.dir === dir)
  return tab ? { how: 'workspace', id: tab.id, name: tab.name || tab.dir } : { how: 'outside' }
}

/** The plan in a few words under a dataset's name in a menu, or null when it changes in place. */
export function planWords(plan) {
  if (plan.how === 'workspace') return `opens in the workspace ${plan.name}`
  if (plan.how === 'outside') return 'opens outside this workspace'
  return null
}
