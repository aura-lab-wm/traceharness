/* Rig · tours/words.js — what the page tours share. PURE.
   HEAD is the page header (PageHeader, level 1); q is the page reader Tour.pageQuery() hands a step's body. */
export const HEAD = '[data-tour="page-header"]'

/** The fix marker's own words on a run page ("the fix" or "the last edit"), from its Jump button. */
export const jumpWords = (q) => q.text('[data-el="jump-to-fix"]').replace(/^Jump to\s+/, '').split(' · ')[0]

/** The marks of a value the source did not record that a part of the page shows, in words. */
export function unrecorded(q, sel) {
  const t = q.text(sel)
  // "not recorded" says so itself; the other two marks are named
  const marks = [/—/.test(t) && '“—”', /\bunknown\b/.test(t) && '“unknown”'].filter(Boolean)
  return marks.length ? ` ${marks.join(' and ')} mean${marks.length > 1 ? '' : 's'} not recorded.` : ''
}

/** A clause said only where the page draws `sel`. */
export const when = (q, sel, words) => (q.has(sel) ? words : '')

/** What sits above a workspace page's title (the workspace, its dataset and how the data got here), said only where
 *  the page draws it. */
export function aboveTitle(q) {
  if (q.has('[data-el="page-workspace-name"]')) return ' Above the title, the workspace and its dataset badge.'
  if (q.has('[data-el="page-dataset-badge"]')) return ' Above the title, the dataset badge.'
  return ''
}

/** Where a pin goes, in the words of the page in view: the canvas of the workspace in focus, else the case file. */
export const pinPlace = (q) => (q.exists('[data-el="nav-workspace"]') || q.exists('[data-el="page-workspace-name"]') ? 'this workspace’s canvas' : 'the case file')
