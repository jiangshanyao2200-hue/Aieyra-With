import { useLayoutEffect, useSyncExternalStore } from 'react'

// Keep the touch layout on wide phones in landscape without changing desktop windows.
const query =
  '(max-width: 800px), (pointer: coarse) and (max-width: 960px) and (max-height: 540px)'
const screen = typeof matchMedia === 'function' ? matchMedia(query) : null
function subscribe(changed: () => void) {
  if (!screen) return () => {}
  screen.addEventListener('change', changed)
  return () => screen.removeEventListener('change', changed)
}
function snapshot() {
  return screen ? screen.matches : false
}

export function usePhone() {
  const phone = useSyncExternalStore(subscribe, snapshot, () => false)
  useLayoutEffect(() => {
    if (!phone) return
    const viewport = window.visualViewport
    const root = document.querySelector<HTMLElement>('#studio')
    if (!root || !viewport) return
    const ctrl = new AbortController()
    const options = { signal: ctrl.signal, passive: true }
    let frame = 0
    // Safari pans the visual viewport. Android may already resize the layout.
    // Set the visible rectangle once per frame without rerendering the transcript.
    function measure() {
      frame = 0
      if (!root || !viewport || Math.abs(viewport.scale - 1) > 0.01) return
      const height = Math.round(viewport.height)
      if (height < 1) return
      const top = Math.max(0, Math.round(viewport.offsetTop))
      root.style.setProperty('--phone-height', `${String(height)}px`)
      root.style.setProperty('--phone-top', `${String(top)}px`)
      root.toggleAttribute('data-short', height < 420)
      root.toggleAttribute('data-tight', height < 300)
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    viewport.addEventListener('resize', schedule, options)
    viewport.addEventListener('scroll', schedule, options)
    window.addEventListener('resize', schedule, options)
    window.addEventListener('pageshow', schedule, options)
    return () => {
      ctrl.abort()
      cancelAnimationFrame(frame)
      root.style.removeProperty('--phone-height')
      root.style.removeProperty('--phone-top')
      root.removeAttribute('data-short')
      root.removeAttribute('data-tight')
    }
  }, [phone])
  return phone
}
