/* Rig · canvas/words.js — the words My Workspaces and the board share: where a dataset came from, when a
   workspace was opened, counts. PURE. */
import { fmt } from '../data'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export const plural = (n, one, many = one + 's') => `${fmt.int(n)} ${n === 1 ? one : many}`

/** The kind word of a workspace's data: recorded, imported or captured. */
export const sourceKind = (source) => (source && ['recorded', 'imported', 'captured'].includes(source.kind) ? source.kind : 'recorded')

/** Where the data came from, as parts: [{text} | {id}] so ids can be set in the id face. Null when not known. */
export function sourceParts(source) {
  if (!source || !source.kind) return null
  if (source.kind === 'captured') {
    return source.agent ? [{ text: 'Your own ' }, { id: source.agent }, { text: ' sessions, recorded on this computer' }] : [{ text: 'Your own sessions, recorded on this computer' }]
  }
  if (source.kind === 'imported') {
    if (source.via === 'huggingface') {
      return [{ text: 'From Hugging Face: ' }, source.dataset ? { id: source.dataset } : { text: 'a public dataset' }, ...(source.license ? [{ text: `, ${source.license}` }] : [])]
    }
    return source.adapter ? [{ text: 'Imported from files with the ' }, { id: source.adapter }, { text: ' adapter' }] : [{ text: 'Imported from files' }]
  }
  return [{ text: source.mock ? 'Runs of a scripted mock agent, made by the TraceHarness runner' : 'Runs made by the TraceHarness runner' }]
}
export const sourceText = (source) => (sourceParts(source) || []).map((p) => p.text || p.id).join('')

const dayOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
/** "today, 09:40", "yesterday, 16:05", "21 Nov", "21 Nov 2025"; null for no date. */
export function whenWords(iso, now = new Date()) {
  const d = iso ? new Date(iso) : null
  if (!d || Number.isNaN(d.getTime())) return null
  const days = Math.round((dayOf(now) - dayOf(d)) / 86400000)
  if (days === 0) return `today, ${hhmm(d)}`
  if (days === 1) return `yesterday, ${hhmm(d)}`
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === now.getFullYear() ? '' : ' ' + d.getFullYear()}`
}
export const openedWords = (iso, now) => { const w = whenWords(iso, now); return w ? `Opened ${w}` : 'Not opened yet' }

/** "2 pins, 1 note" · "Nothing pinned yet, no notes". */
/** What a workspace keeps, in words: "2 pins, 1 note", "1 pin"; nothing where it keeps nothing. */
export function keptWords(pins, notes) {
  return [pins > 0 && plural(pins, 'pin'), notes > 0 && plural(notes, 'note')].filter(Boolean).join(', ')
}

/** The pass rate of an overview row where runs were graded, else null. */
export const passOf = (row) => (row && row.pass_rate != null && row.graded !== 0 ? row.pass_rate : null)
