/* Rig · views/new/HereList.jsx — datasets already on this computer: the badge, the plain name, where they came from,
   the counts and Use (step 2). The Hugging Face door lists the ones from the Hub as cards, Import files the ones
   imported so far as short rows beside its form. */
import { fmt } from '../../data'
import { DatasetBadge } from '../../DatasetBadge'
import { datasetFacts, datasetName, kindNote } from '../../datasetInfo'

export const byName = (a, b) => String(a.name).localeCompare(String(b.name))
const cap = (s) => (typeof s === 'string' ? s.charAt(0).toUpperCase() + s.slice(1) : s)

/** items: [{ row, from }], `from` a line saying where the data came from. `short` draws one row each. */
export function HereList({ items, onUse, el, short = false }) {
  return (
    <ul className={short ? 'rg-new-herel short' : 'rg-new-herel'}>
      {items.map(({ row, from }) => {
        const name = datasetName(row)
        const use = <button type="button" className="rg-btn pri sm" onClick={() => onUse(row.name)} aria-label={`Use ${name} in the new workspace`}>Use</button>
        const badge = <div className="rg-new-ds-h"><DatasetBadge dir={row.name} kind="imported" />{kindNote(row) && <span className="rg-kind-note">{kindNote(row)}</span>}</div>
        if (short) return (
          <li key={row.name} className="rg-new-ds rg-new-ds-short" data-el={el} data-dir={row.name}>
            {badge}{use}
            <p className="rg-small rg-dim rg-new-ds-m">{name !== row.name ? <>{name} · {from}</> : cap(from)} · {fmt.plural(row.runs || 0, 'run')}</p>
          </li>
        )
        return (
          <li key={row.name} className="rg-new-ds" data-el={el} data-dir={row.name}>
            {badge}
            {name !== row.name && <b className="rg-new-ds-n">{name}</b>}
            <p className="rg-small rg-dim rg-new-ds-m">{from}</p>
            <p className="rg-small rg-new-ds-m">{datasetFacts(row).join(' · ')}</p>
            <div className="rg-new-ds-a">{use}</div>
          </li>
        )
      })}
    </ul>
  )
}
