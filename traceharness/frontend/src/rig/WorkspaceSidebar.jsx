/* Rig · WorkspaceSidebar.jsx — the left sidebar of a workspace's pages: Overview · Data · Analysis · My work, each
   with all its pages; on a Harnesses page the Harnesses pages in their groups. Folded, it is the 76 px rail: an icon
   and a short word for each, and a section with pages opens a menu of them. ⌘B folds it or opens it (RigApp). */
import { Icon, MOD, Menu } from './ui'
import { useRig } from './context'
import { NoWorkspace, Place, harnessGroups } from './TopBar'
import './sidebar.css'

const cx = (...a) => a.filter(Boolean).join(' ')

const GROUP_ICON = { Run: 'play', 'Make a harness': 'sliders' }
const GROUP_WORD = { 'Make a harness': 'Make' }

function OpenGroup({ g, onGo }) {
  return (
    <div className={cx('rg-wsnav-g', (g.has || g.on) && 'has')} role="group" aria-label={g.label} data-section={g.id} data-kids={g.id}>
      {g.el
        ? <Place s={g} onGo={onGo} className="rg-wsnav-head" icon={g.icon} />
        : <span className="rg-wsnav-gname">{g.label}</span>}
      {g.children.map((c) => <Place key={c.id} s={c} onGo={onGo} className="rg-wsnav-it" />)}
    </div>
  )
}

/** Folded: a section with no pages is a place; one with pages, or a group of Harnesses pages, a menu of them. */
function FoldedGroup({ g, onGo }) {
  const { isHere } = useRig()
  const word = g.short || GROUP_WORD[g.label] || g.label
  const icon = g.icon || GROUP_ICON[g.label] || 'list'
  const cur = g.has || g.on
  if (!g.children.length) {
    return (
      <div className={cx('rg-wsnav-g', cur && 'has')} data-section={g.id}>
        <Place s={g} onGo={onGo} className="rg-wsnav-rail" icon={icon} text={word} />
      </div>
    )
  }
  // the page in view is marked; Cmd- or Ctrl-click opens a page beside, as in the open sidebar
  const items = g.children.map((c) => ({ label: c.label, el: c.el, disabled: !c.spec || undefined,
    current: c.spec && isHere(c.spec) ? 'page' : undefined, onClick: (e) => onGo(c.spec, { side: !!(e && (e.metaKey || e.ctrlKey)) }) }))
  return (
    <div className={cx('rg-wsnav-g', cur && 'has')} data-section={g.id} data-kids={g.id} data-tour={g.tour || undefined}>
      <Menu el={g.el} align="start" caret={false} items={items} buttonLabel={g.label} current={cur ? 'location' : undefined}
        buttonClassName={cx('rg-nav-it rg-wsnav-rail', cur && 'on')}
        label={<><Icon name={icon} size={16} /><span className="rg-top-lbl">{word}</span></>} />
    </div>
  )
}

/** `sections` of the workspace in focus, else `strip` (the Harnesses section) on a Harnesses page. `loose` says the
 *  page is a workspace's, opened with none (NoWorkspace at the top). */
export function WorkspaceSidebar({ sections, strip, loose, dir, onSaved, onGo, folded, onFold }) {
  const harness = !sections.length && !!strip
  const groups = harness ? harnessGroups(strip) : sections
  if (!groups.length) return null
  const Group = folded ? FoldedGroup : OpenGroup
  const fold = folded ? 'Open the sidebar' : 'Fold the sidebar'
  return (
    <nav className={cx('rg-wsnav', folded && 'folded')} data-el={harness ? 'harness-pages' : 'workspace-sections'}
      aria-label={harness ? 'Harnesses pages' : 'Workspace sections'}>
      {loose && <NoWorkspace dir={dir} onSaved={onSaved} compact={folded} />}
      <div className="rg-wsnav-list">
        {groups.map((g) => <Group key={g.id} g={g} onGo={onGo} />)}
      </div>
      <button type="button" className="rg-wsnav-fold" data-el="nav-fold" aria-expanded={!folded} aria-label={fold}
        data-hint={`${fold} (${MOD === '⌘' ? '⌘B' : 'Ctrl B'})`} onClick={onFold}>
        <Icon name={folded ? 'right' : 'chevl'} size={14} />{!folded && <span>Fold</span>}
      </button>
    </nav>
  )
}
