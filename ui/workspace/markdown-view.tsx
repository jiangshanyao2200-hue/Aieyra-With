import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { markup } from '@/features/workbench/rich-text'

export const MarkdownView = memo(function MarkdownView({
  text,
  live = false,
  className = '',
}: {
  text: string
  live?: boolean
  className?: string
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [rendered, setRendered] = useState(text)
  const lastPaintRef = useRef(0)

  // Throttle live streaming markdown parses (~60ms) so long streaming responses stay 60fps.
  useEffect(() => {
    if (!live) {
      setRendered(text)
      return
    }
    const elapsed = Date.now() - lastPaintRef.current
    if (elapsed >= 60) {
      lastPaintRef.current = Date.now()
      setRendered(text)
      return
    }
    const t = window.setTimeout(() => {
      lastPaintRef.current = Date.now()
      setRendered(text)
    }, 60 - elapsed)
    return () => window.clearTimeout(t)
  }, [text, live])

  useLayoutEffect(() => {
    const el = hostRef.current
    if (!el) return
    const content = String(rendered || '')
    if (!content) {
      el.replaceChildren()
      return
    }
    try {
      const frag = markup(content, live)
      el.replaceChildren(frag)
    } catch {
      const p = document.createElement('p')
      p.textContent = content
      el.replaceChildren(p)
    }
  }, [rendered, live])

  return <div ref={hostRef} className={`ws-md${className ? ` ${className}` : ''}`} />
})
