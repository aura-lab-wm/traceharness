/* Rig · views/new/HfHere.jsx — the Hugging Face door before a pick: the datasets on this computer that came from
   Hugging Face (flow.js fromHub), each with Use, and what loading one does, in three steps. */
import { BrandName } from '../../brand/BrandMark'
import { HereList, byName } from './HereList'

const HOW = [
  ['Preview', 'Pick a dataset in the list: its rows, size, licence and format, before anything is saved.'],
  ['Download or load', 'A copy is kept on this computer with its licence, read through its format, and badged Imported with its source.'],
  ['Name it', 'The workspace opens with the data loaded.'],
]

function From({ hub, adapter }) {
  const name = hub ? <span className="rg-mono"><BrandName kind="dataset" name={hub} /></span> : 'Hugging Face'
  return adapter ? <>{name}, imported from its files with the <span className="rg-mono">{adapter}</span> adapter</> : <>{name}, loaded from the Hub</>
}

export function HfHere({ here, onUse }) {
  const items = here.map((x) => ({ row: x.row, from: <From hub={x.hub} adapter={x.adapter} /> })).sort((a, b) => byName(a.row, b.row))
  return (
    <div className="rg-new-here" data-el="hf-pick-one">
      {items.length > 0 && <section className="rg-new-sidesec" aria-labelledby="rg-new-hf-here-h" data-el="hf-here">
        <h4 id="rg-new-hf-here-h">On this computer, from Hugging Face</h4>
        <p className="rg-small rg-dim">Their own record names the Hugging Face dataset. Use one to name a workspace on it; nothing is downloaded again.</p>
        <HereList items={items} onUse={onUse} el="hf-here-row" />
      </section>}
      <section className="rg-new-sidesec" aria-labelledby="rg-new-hf-how-h" data-el="hf-how">
        <h4 id="rg-new-hf-how-h">What happens when you load one</h4>
        <ol className="rg-new-how">{HOW.map(([t, d], i) => (
          <li key={t}><span className="rg-new-n" aria-hidden="true">{i + 1}</span><div><b>{t}</b><p className="rg-small rg-dim">{d}</p></div></li>))}</ol>
      </section>
    </div>
  )
}
