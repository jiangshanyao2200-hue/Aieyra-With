import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { phases, type Activity } from './frame'
import { bindMotion, star } from './brand-motion'
import type { View } from './titlebar'

const mark = '/static/media/aieyra-seal.018e8f7ec8c3.webp'
const pad = (n: number) => String(n).padStart(2, '0')

function Elapsed({ started }: { started: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let id = 0
    function tick() {
      clearTimeout(id)
      if (document.hidden) return
      const t = Date.now()
      setNow(t)
      id = window.setTimeout(tick, 1000 - (Math.max(0, t - started) % 1000))
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(id)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [started])
  const seconds = Math.max(0, Math.floor((now - started) / 1000))
  const h = Math.floor(seconds / 3600)
  return (
    <time role="timer" dateTime={'PT' + seconds + 'S'}>
      {h ? pad(h) + ':' : ''}
      {pad(Math.floor(seconds / 60) % 60)}:{pad(seconds % 60)}
    </time>
  )
}

export function Brand({ page, activity }: { page: View; activity?: Activity }) {
  const word = useRef<HTMLDivElement>(null)
  const dust = useRef<HTMLCanvasElement>(null)
  const motion = useRef<ReturnType<typeof bindMotion>>(undefined)
  const workspace = page === 'canvas',
    phase = activity?.phase
  useLayoutEffect(() => {
    const renderer = bindMotion(word.current!, dust.current!)
    motion.current = renderer
    return () => renderer.dispose()
  }, [])
  useLayoutEffect(() => motion.current?.update(page, phase), [page, phase])

  return (
    <div
      className="with-logo-space"
      data-phase={phase}
      data-timed={workspace && !!activity || undefined}
      aria-hidden={page === 'home'}
    >
      <div ref={word} className="with-wordmark">
        <span className="with-mark" aria-hidden="true">
          <img hidden={workspace} src={mark} alt="" draggable="false" />
          {workspace && (
            <svg viewBox="0 0 32 32" fill="currentColor">
              <path d={star} />
            </svg>
          )}
        </span>
        <span className="with-script">
          <b>{workspace ? 'Eyra' : 'Aieyra'}</b>{' '}
          <i>{workspace ? 'Workspace' : 'with'}</i>
        </span>
        {workspace && activity && (
          <div className="with-activity">
            <span role="status" aria-live="polite">
              {phases[activity.phase]}
            </span>
            <Elapsed key={activity.started} started={activity.started} />
          </div>
        )}
      </div>
      <canvas ref={dust} aria-hidden="true" />
    </div>
  )
}
