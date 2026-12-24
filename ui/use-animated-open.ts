import { useEffect, useState } from 'react'

/**
 * Keeps a popover/dropdown mounted briefly while its CSS exit animation plays.
 * Attach `data-state={closing ? 'closing' : 'open'}` to the popup element.
 */
export function useAnimatedOpen(open: boolean, exitMs = 140) {
  const [rendered, setRendered] = useState(open)

  useEffect(() => {
    if (open) {
      setRendered(true)
      return
    }
    if (!rendered) return
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      setRendered(false)
      return
    }
    const timer = window.setTimeout(() => setRendered(false), exitMs)
    return () => window.clearTimeout(timer)
  }, [open, rendered, exitMs])

  return { rendered: open || rendered, closing: !open && rendered }
}
