import { useState } from 'react'
import { Icon } from '../../ui'

export function CopyButton({ value, label }) {
  const [feedback, setFeedback] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback('Copied')
    } catch {
      setFeedback('Select the text to copy')
    }
  }
  return <button type="button" className="rg-btn sm" onClick={copy} aria-live="polite">
    <Icon name={feedback === 'Copied' ? 'check' : 'copy'} />{feedback || label}
  </button>
}
