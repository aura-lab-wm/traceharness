/* Rig · canvas/BoardMap.jsx — a board drawn small: My Workspaces' thumbnail of each workspace and the board's
   mini-map. Cards are boxes (with a title bar and two text lines where there is room), notes carry their pin,
   lines are drawn as on the board. */
import { boundsOf, linkPath, projectCards } from './board'

const TIGHT_PAD = 24
/** The box around the cards alone (a thumbnail leaves out the empty ground and the lane heads). */
function tightBounds(rows) {
  if (!rows.length) return { minX: 0, minY: 0, maxX: 1, maxY: 1 }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [, x, y, w, h] of rows) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h) }
  return { minX: minX - TIGHT_PAD, minY: minY - TIGHT_PAD, maxX: maxX + TIGHT_PAD, maxY: maxY + TIGHT_PAD }
}

/** <BoardMap rows links? box view? onJump? el label? tight?/> — rows [kind, x, y, w, h]; links [[i, j, kind]];
 *  view {x, y, w, h} in board units draws the part in sight; onJump({x, y}) gets the board point clicked;
 *  `tight` frames the cards alone. */
export function BoardMap({ rows, links = [], box = { w: 240, h: 150 }, view, onJump, el, label, bounds, tight = false }) {
  const b = bounds || (tight ? tightBounds(rows) : boundsOf(rows.map(([kind, x, y, w, h]) => ({ kind, x, y, w, h }))))
  const rects = projectCards(rows, box, b)
  const s = rects.length ? rects[0].s : Math.min(box.w / (b.maxX - b.minX), box.h / (b.maxY - b.minY))
  const ox = (box.w - (b.maxX - b.minX) * s) / 2, oy = (box.h - (b.maxY - b.minY) * s) / 2
  const jump = onJump ? (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - r.left) / (r.width || box.w)) * box.w, py = ((e.clientY - r.top) / (r.height || box.h)) * box.h
    onJump({ x: b.minX + (px - ox) / s, y: b.minY + (py - oy) / s })
  } : undefined
  return (
    <svg className="rg-bmap" viewBox={`0 0 ${box.w} ${box.h}`} preserveAspectRatio="xMidYMid meet" data-el={el} aria-hidden={label ? undefined : 'true'}
      role={label ? 'img' : undefined} aria-label={label} onClick={jump}>
      {links.map(([i, j, kind], k) => rects[i] && rects[j] && (
        <path key={k} d={linkPath(rects[i], rects[j]).d} className={kind === 'about' ? 'about' : 'from'} data-link={kind} />
      ))}
      {rects.map((r, i) => {
        const roomy = r.w >= 28 && r.h >= 16
        const p = Math.max(2, r.w * 0.1)
        return (
          <g key={i}>
            <rect x={r.x} y={r.y} width={Math.max(1, r.w)} height={Math.max(1, r.h)} rx={Math.min(3, r.w / 6)} className={`k-${r.kind}`} data-kind={r.kind} />
            {roomy && <rect className="bar" x={r.x + p} y={r.y + p} width={r.w * 0.45} height={Math.max(1.5, r.h * 0.06)} rx="0.8" />}
            {roomy && [0, 1].map((n) => <rect key={n} className="ln" x={r.x + p} y={r.y + p + r.h * (0.16 + n * 0.1)} width={r.w * (n ? 0.5 : 0.7)} height={Math.max(1, r.h * 0.04)} rx="0.6" />)}
            {r.kind === 'note' && <circle cx={r.x + Math.min(8, r.w / 4)} cy={r.y} r={Math.max(1.6, Math.min(3, r.w / 12))} className="pin" />}
          </g>
        )
      })}
      {view && <rect className="view" x={ox + (view.x - b.minX) * s} y={oy + (view.y - b.minY) * s} width={Math.max(2, view.w * s)} height={Math.max(2, view.h * s)} />}
    </svg>
  )
}
