/* Rig · harnessSections.jsx — Build a harness's settings, in the order someone programs a harness: how the model
   is called, what the agent is told, its tools, what it may do, what it sees again, and when it stops. Each section
   says what it decides, and a note says where a setting does less than its name suggests. Every setting of the stack
   is shown; nothing can be reordered, since the order of blocks never changes the harness. */
import { NUMBER_FIELDS } from './harnessFields'
import { NumericField } from './harnessWorkspace'

/** The page's own default for each block, used where a preset leaves one out. */
export function freshBlock(type) {
  if (type === 'prompt') return { type, text: 'You are an autonomous software engineer. Inspect, edit, verify, then call submit.' }
  if (type === 'tools') return { type, names: ['list_files', 'read_file', 'edit_file', 'run_tests', 'submit'] }
  if (type === 'policy') return { type, mode: 'strict' }
  if (type === 'context') return { type, window: 0, observation_chars: 6000 }
  if (type === 'stop') return { type, max_steps: 12, max_total_tokens: 400000 }
  if (type === 'sampling') return { type, temperature: 0, max_tokens_per_call: 2048 }
  return { type: 'listing', include: true }
}

export const BLOCK_ORDER = ['sampling', 'prompt', 'listing', 'tools', 'policy', 'context', 'stop']

/** One block of each type, in the page's order: a later block of a type wins, as it does when compiled. */
export function fullStack(blocks, defaults = {}) {
  return BLOCK_ORDER.map((type) => blocks.findLast((b) => b.type === type) || defaults[type] || freshBlock(type))
}

// models that take no temperature (as providers.accepts_temperature says)
const NO_TEMPERATURE = /^(o1|o3|o4|gpt-5|claude-(haiku|opus|sonnet)-5[-.]5)/i
export const takesTemperature = (model) => !NO_TEMPERATURE.test(String(model || '').split('/').pop())

const field = (type, key, over) => ({ ...NUMBER_FIELDS[type].find((f) => f.key === key), ...over })

function Section({ id, heading, what, note, children }) {
  return (
    <section className="rg-build-sec" data-el={`hb-${id}`} aria-labelledby={`hb-${id}-h`}>
      <header className="rg-build-head"><h2 id={`hb-${id}-h`}>{heading}</h2><p>{what}</p></header>
      <div className="rg-build-body">{children}</div>
      {note && <p className="rg-build-note" data-el={`hb-${id}-note`}>{note}</p>}
    </section>
  )
}

function ToolTable({ defs, names, onChange }) {
  const on = new Set(names)
  const toggle = (name, checked) => {
    const next = new Set(on)
    if (checked) next.add(name)
    else next.delete(name)
    onChange(defs.map((d) => d.name).filter((n) => next.has(n)))
  }
  return (
    <table className="rg-build-tools" data-el="hb-tool-table">
      <thead><tr><th scope="col">Offer</th><th scope="col">Tool</th><th scope="col">What it does</th><th scope="col">Inputs</th></tr></thead>
      <tbody>{defs.map((d) => (
        <tr key={d.name} className={on.has(d.name) ? 'on' : undefined}>
          <td><input type="checkbox" checked={on.has(d.name)} aria-label={`Offer ${d.name}`} onChange={(e) => toggle(d.name, e.target.checked)} /></td>
          <th scope="row" className="rg-mono">{d.name}</th>
          <td>{d.description}</td>
          <td>{d.inputs == null ? null : d.inputs.length ? d.inputs.map((i) => (
            <span key={i.name} className="rg-build-input"><span className="rg-mono">{i.name}</span> {i.type}{i.required ? '' : ', optional'}</span>))
            : <span className="rg-dim">none</span>}</td>
        </tr>))}</tbody>
    </table>
  )
}

// the two tool settings: each, when on, sends another definition of one tool (palette.tool_variants)
const TOOL_SETTINGS = [
  { key: 'edit_match', on: 'unique', variant: ['edit_unique', 'edit_file'], label: 'Refuse an edit whose text appears more than once',
    what: 'edit_file then fails and says how many matches it found, instead of changing the first one.' },
  { key: 'read_lines', on: true, variant: ['read_lines', 'read_file'], label: 'Let read_file read a range of lines',
    what: 'read_file then takes start_line and end_line, so the agent can read part of a long file instead of all of it.' },
]

const without = (block, key) => Object.fromEntries(Object.entries(block).filter(([k]) => k !== key))

/** `blocks` is the full stack (fullStack); `onChange(type, block)` replaces that type's block. One run edits the
 *  prompt in its own editor and its configurations carry no tool settings, so it turns both off. */
export function HarnessSections({ blocks, toolDefs, toolVariants = {}, model, onChange, withPrompt = true, toolSettings = true }) {
  const get = (type) => blocks.find((b) => b.type === type) || freshBlock(type)
  const set = (type, patch) => onChange(type, { ...get(type), ...patch })
  const tools = get('tools')
  const sent = toolDefs.map((d) => {
    const s = TOOL_SETTINGS.find((t) => t.variant[1] === d.name && tools[t.key] === t.on)
    return (s && toolVariants[s.variant[0]]?.[d.name]) || d
  })
  // a setting left off is left out, so the harness JSON shows only what was chosen
  const setTool = (s, checked) => onChange('tools', checked ? { ...tools, [s.key]: s.on } : without(tools, s.key))
  const num = (type, key, over) => {
    const f = field(type, key, over)
    return <NumericField key={key} field={f} value={get(type)[key]} onChange={(value) => set(type, { [key]: value })} />
  }
  const policy = get('policy').mode
  const temperatureNote = takesTemperature(model)
    ? 'Sent to the model as set, except at 1.0, its default. The mock model ignores it.'
    : `${model} takes no temperature, so it is not sent.`
  return (
    <div className="rg-build-secs" data-tour="harness-blocks">
      <Section id="model" heading="Model call" what="How each call to the model is made." note={temperatureNote}>
        <div className="rg-build-grid">
          {num('sampling', 'temperature')}
          {num('sampling', 'max_tokens_per_call', { label: 'Output tokens per call' })}
        </div>
      </Section>
      <Section id="instructions" heading="Instructions" what={withPrompt ? "What the agent is told before it starts: the system prompt, then the task's first message."
        : "What the agent is told before it starts: the prompt above, then the task's first message."}>
        {withPrompt && <label className="rg-fld">System prompt
          <textarea className="rg-inp" rows={5} value={get('prompt').text || ''} onChange={(e) => set('prompt', { text: e.target.value })} />
        </label>}
        <label className="rg-build-check">
          <input type="checkbox" checked={!!get('listing').include} onChange={(e) => set('listing', { include: e.target.checked })} />
          <span>Start the first message with the repository's file list</span>
        </label>
      </Section>
      <Section id="tools" heading="Tools" what="What the agent can do. A real model receives each tool it is offered as a definition: its name, what it does, and its inputs."
        note="Only these seven exist here: a new tool cannot be added yet. The mock model follows a script and calls only the tools it is offered.">
        <ToolTable defs={sent} names={tools.names || []} onChange={(names) => set('tools', { names })} />
        {toolSettings && <div className="rg-build-opts">{TOOL_SETTINGS.map((s) => (
          <div key={s.key} className="rg-build-opt">
            <label className="rg-build-check">
              <input type="checkbox" checked={tools[s.key] === s.on} aria-describedby={`hb-opt-${s.key}`} onChange={(e) => setTool(s, e.target.checked)} />
              <span>{s.label}</span>
            </label>
            <p id={`hb-opt-${s.key}`} className="rg-small rg-dim">{s.what}</p>
          </div>))}
        </div>}
      </Section>
      <Section id="permissions" heading="Permissions" what="What the harness stops the agent from doing. It checks bash, write_file and edit_file."
        note="A check by pattern, not a sandbox: it does not stop every way round it.">
        <div className="rg-build-modes" role="radiogroup" aria-label="Permission mode">
          {[['strict', 'Strict', 'Blocks a flagged bash command (secrets, network, privilege, destructive), and a write outside the repository or to its tests.'],
            ['permissive', 'Permissive', 'Records every flagged action; lets a destructive command and a change to the tests through, and blocks the rest.']].map(([value, label, said]) => (
            <label key={value} className={policy === value ? 'rg-build-mode on' : 'rg-build-mode'}>
              <input type="radio" name="hb-policy" value={value} checked={policy === value} onChange={() => set('policy', { mode: value })} />
              <span><b>{label}</b><span className="rg-small rg-dim">{said}</span></span>
            </label>))}
        </div>
      </Section>
      <Section id="context" heading="Context and tool output" what="How much of the run the model reads again on each step, and how long each tool result may be."
        note="bash and run_tests already return at most their last 6,000 characters, so a larger cut only changes read_file and list_files.">
        <div className="rg-build-grid">
          {num('context', 'window', { label: 'Tool results kept (0 keeps all)' })}
          {num('context', 'observation_chars', { label: 'Characters per tool result' })}
        </div>
      </Section>
      <Section id="loop" heading="Loop and stop" what="When the run ends: at submit, at a limit, or at a reply that calls no tool."
        note="The token limit is checked after each step, so the last step can pass it.">
        <div className="rg-build-grid">
          {num('stop', 'max_steps', { label: 'Step limit' })}
          {num('stop', 'max_total_tokens', { label: 'Token limit' })}
        </div>
      </Section>
    </div>
  )
}
