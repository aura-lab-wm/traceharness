/* Rig · canvas/Stack.jsx — the board on a phone: the same cards, lane by lane in reading order (board.js
   readingOrder), each line written inside its card ("Comes from …", "About …"). Enter opens a card. */
import { useId } from 'react'
import { readingOrder } from './board'

/** <Stack cards infos Body live onOpen labelOf extras/> — extras: [{key, lane, node}] at the end of their lane. */
export function Stack({ cards, infos, Body, live, onOpen, labelOf, extras = [] }) {
  const uid = useId()
  return (
    <div className="rg-wsc-stack" data-el="workspace-stack">
      {readingOrder(cards).map(({ lane, cards: cs }) => (
        <section key={lane.id} className="rg-wsc-slane" data-el="board-lane" data-lane={lane.id} aria-labelledby={`${uid}-${lane.id}`}>
          <h2 id={`${uid}-${lane.id}`}>{lane.label}</h2>
          <p>{lane.ask}</p>
          {cs.map((c) => (
            <article key={c.id} className={`rg-wsc-card k-${c.kind}`} data-el="board-card" data-card-id={c.id} data-kind={c.kind} tabIndex={0} aria-label={labelOf(c.id)}
              onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); onOpen(c.id) } }}>
              {c.kind === 'note' && <span className="rg-pinmark rg-wsc-notepin" aria-hidden="true" />}
              <Body id={c.id} info={infos.get(c.id)} live={live} stacked />
            </article>
          ))}
          {extras.filter((x) => x.lane === lane.id).map((x) => <div key={x.key} className={`rg-wsc-extra ${x.className || ''}`}>{x.node}</div>)}
        </section>
      ))}
    </div>
  )
}
