import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../ui'

export function CopyButton({ value, label }) {
  const [feedback, setFeedback] = useState('')
  const attempt = useRef(0)
  const timer = useRef()
  useEffect(() => {
    setFeedback('')
    return () => { attempt.current++; clearTimeout(timer.current) }
  }, [value])

  async function copy(e) {
    const container = e.currentTarget.closest('.rg-live-command, .rg-live-details')
    const current = ++attempt.current
    clearTimeout(timer.current)
    try {
      await navigator.clipboard.writeText(value)
      if (current !== attempt.current) return
      setFeedback('Copied')
    } catch {
      if (current !== attempt.current) return
      const target = container?.querySelector('code, pre')
      const selection = window.getSelection?.()
      if (target && selection) selection.selectAllChildren(target)
      setFeedback(target && selection ? 'Copy selected text manually' : 'Select the text to copy')
    }
    timer.current = setTimeout(() => setFeedback(''), 3000)
  }
  return <button type="button" className="rg-btn sm rg-live-copy" onClick={copy} aria-live="polite">
    <Icon name={feedback === 'Copied' ? 'check' : 'copy'} />{feedback || label}
  </button>
}
