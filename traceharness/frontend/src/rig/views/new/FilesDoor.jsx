/* Rig · views/new/FilesDoor.jsx — "Import files": session files or a folder from another agent harness, with the
   adapter that reads them named before anything is saved (ImportTrace), and beside it what was imported so far, each
   with Use. A finished import goes to step 2. A read-only export says why it cannot import. */
import { useDatasets, fmt } from '../../data'
import { can } from '../../../environment'
import { Unavailable } from '../../unavailable'
import { howOf } from '../../datasetInfo'
import { sourceWords } from '../../WorkspaceBadge'
import { ImportTrace } from '../workspace'
import { FLOW } from './flow'
import { HereList, byName } from './HereList'

function ImportedHere({ rows, onUse }) {
  const items = rows.filter((r) => howOf(r) === 'imported').sort(byName)
    .map((row) => ({ row, from: `from ${sourceWords('imported', row.sourceOrigin) || 'a file'}` }))
  return (
    <aside className="rg-new-imported" aria-labelledby="rg-new-imported-h" data-el="files-imported">
      <h4 id="rg-new-imported-h">Imported so far</h4>
      <p className="rg-small rg-dim">{items.length
        ? `${fmt.plural(items.length, 'dataset')} on this computer came in by an import. Use one to name a workspace on it.`
        : 'Nothing is imported yet. A finished import shows here and goes on to the name.'}</p>
      {items.length > 0 && <HereList items={items} onUse={onUse} el="files-imported-row" short />}
    </aside>
  )
}

export function FilesDoor({ onUse }) {
  const ds = useDatasets()
  return (
    <section className="rg-new-importd" aria-labelledby="rg-new-files-h" data-el="new-import-file">
      <div className="rg-new-head"><h3 className="sr-only" id="rg-new-files-h">Import files</h3>
        <p className="rg-small rg-dim">Imported data is badged Imported, with its source written beside it. For a dataset on Hugging Face, use the Hugging Face door.</p></div>
      {can('data.import')
        ? <div className="rg-new-files">
          <ImportTrace spec={FLOW} datasets={ds.data || []} onUse={onUse} />
          {ds.data && <ImportedHere rows={ds.data} onUse={onUse} />}
        </div>
        : <Unavailable capability="data.import" what="Importing" />}
    </section>
  )
}
