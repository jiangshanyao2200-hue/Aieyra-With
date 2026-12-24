import { X } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'

export function Dialog({
  anchor,
  actions,
  title,
  children,
  close,
}: {
  actions?: ReactNode
  anchor?: string
  title: string
  children: ReactNode
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const exiting = useRef(false)
  const dismiss = () => {
    const node = ref.current
    if (!node || exiting.current) return
    if (
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      !node.animate
    ) {
      close()
      return
    }
    exiting.current = true
    node.dataset.leaving = 'true'
    const exit = node.animate(
      [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'translateY(5px) scale(.985)' },
      ],
      { duration: 115, easing: 'ease-in', fill: 'forwards' }
    )
    const finish = () => {
      if (ref.current !== node) return
      // A parent can reuse the same dialog for the previous step.
      exiting.current = false
      delete node.dataset.leaving
      exit.cancel()
      close()
    }
    void exit.finished.then(finish, finish)
  }
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.showModal()
    if (!anchor) return () => el.close()
    const trigger = [
      ...document.querySelectorAll<HTMLButtonElement>(`[data-trigger="${anchor}"]`),
    ].find(button => button.getClientRects().length && button.getBoundingClientRect().width > 0)
    const viewport = window.visualViewport
    let frame = 0
    const position = () => {
      const rect = trigger?.getBoundingClientRect()
      const top = viewport?.offsetTop ?? 0
      const left = viewport?.offsetLeft ?? 0
      const width = viewport?.width ?? innerWidth
      const height = viewport?.height ?? innerHeight
      const bottom = innerHeight - top - height
      const compact = width <= 620 || !!el.closest('[data-phone]')
      const room = rect ? Math.floor(rect.top - top - 20) : 0
      const attached = !compact && room >= 390
      const w = Math.min(compact ? 490 : 564, width - 20)
      const x =
        attached && rect
          ? Math.min(width - w - 10, Math.max(10, rect.left - left))
          : (width - w) / 2
      let y = bottom + 10
      if (attached && rect) y = innerHeight - rect.top + 9
      el.style.setProperty(
        '--available',
        `${Math.max(130, attached ? room : height - 22)}px`
      )
      el.style.width = `${w}px`
      el.style.marginLeft = `${left + x}px`
      el.style.marginBottom = attached || compact ? `${y}px` : 'auto'
      el.style.marginTop = 'auto'
      el.dataset.attached = String(attached)
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(position)
    }
    position()
    const ctrl = new AbortController()
    for (const event of ['scroll', 'resize']) {
      viewport?.addEventListener(event, schedule, { signal: ctrl.signal })
    }
    window.addEventListener('resize', schedule, { signal: ctrl.signal })
    return () => {
      cancelAnimationFrame(frame)
      ctrl.abort()
      el.close()
    }
  }, [anchor])
  return (
    <dialog
      className={anchor ? 'sheet model-sheet' : 'sheet'}
      aria-label={title}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        dismiss()
      }}
      onClick={(e) => {
        if (e.target === ref.current) dismiss()
      }}
    >
      <div className="sheet-body">
        <div className="sheet-title">
          <h2>{title}</h2>
          {actions}
          <button
            type="button"
            className="icon"
            aria-label="关闭"
            onClick={dismiss}
          >
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
