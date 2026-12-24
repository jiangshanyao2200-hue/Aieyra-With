import { Pause, Play } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { preferAv1, resumeBackground, sustainFilm } from '../home/components/background-film'

export function Atmosphere({ empty, hold }: { empty: boolean; hold: boolean }) {
  const [paused, pause] = useState(() => {
    try {
      return localStorage.getItem('aieyra.portal.pause') === '1'
    } catch {
      return false
    }
  })
  const [portrait, tall] = useState(() => matchMedia('(max-aspect-ratio:4/5)').matches)
  const [reduced, reduce] = useState(() => matchMedia('(prefers-reduced-motion:reduce)').matches)
  const connection = (
    navigator as Navigator & {
      connection?: EventTarget & { saveData?: boolean; effectiveType?: string }
    }
  ).connection
  const [saveData, save] = useState(() => !!connection?.saveData)
  const [visible, show] = useState(!document.hidden)
  const [loaded, ready] = useState(false)
  const [interrupted, blocked] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const aspect = matchMedia('(max-aspect-ratio:4/5)')
    const calm = matchMedia('(prefers-reduced-motion:reduce)')
    const lowData = matchMedia('(prefers-reduced-data:reduce)')
    const highContrast = matchMedia('(forced-colors:active), (prefers-contrast:more)')
    const update = () => {
      tall(aspect.matches)
      reduce(calm.matches || highContrast.matches)
      save(lowData.matches || !!connection?.saveData || connection?.effectiveType === 'slow-2g' || connection?.effectiveType === '2g')
      show(!document.hidden)
    }
    const scope = new AbortController()
    const options = { signal: scope.signal }
    update()
    for (const query of [aspect, calm, lowData, highContrast, connection]) {
      query?.addEventListener('change', update, options)
    }
    document.addEventListener('visibilitychange', update, options)
    window.addEventListener('pageshow', update, options)
    window.addEventListener(
      'storage',
      (e) => {
        if (e.key === 'aieyra.portal.pause' || e.key === null) pause(e.newValue === '1')
      },
      options
    )
    return () => scope.abort()
  }, [connection])
  const control = document.querySelector('#motion-slot')
  const motion = !reduced && !saveData
  const animate = motion && !paused && visible && !hold
  useEffect(() => {
    const player = video.current
    if (!player || !animate) return
    let canceled = false
    let stop: (() => void) | undefined
    async function start(v: HTMLVideoElement) {
      const compatible = portrait ? '/static/media/plana-tall.4f933a727257.mp4' : '/static/media/plana-wide.45bddc06da26.mp4'
      if (!v.hasAttribute('src')) {
        const compact = await preferAv1(portrait, v)
        if (canceled) return
        const efficientSrc = portrait ? '/static/media/plana-tall-av1.38d04794ff14.mp4' : '/static/media/plana-wide-av1.b989fd921c22.mp4'
        v.src = compact ? efficientSrc : compatible
      }
      stop = sustainFilm(v, compatible, blocked)
    }
    void start(player)
    return () => {
      canceled = true
      stop?.()
    }
  }, [animate, portrait])
  let motionLabel = paused ? '播放背景' : '暂停背景'
  if (interrupted && !paused) motionLabel = '继续播放背景'
  return (
    <>
      <div className="atmosphere" data-empty={empty} data-motion={animate} aria-hidden="true">
        <picture>
          <source media="(max-aspect-ratio:4/5)" type="image/avif" srcSet="/static/media/plana-tall.a8fd5c4c35f5.avif" />
          <source media="(max-aspect-ratio:4/5)" srcSet="/static/media/plana-tall.0cd5dd4b0457.webp" />
          <source type="image/avif" srcSet="/static/media/plana-wide.554f096212c0.avif" />
          <img src="/static/media/plana-wide.c7270d03d24e.webp" alt="" decoding="async" />
        </picture>
        {motion && !paused && (
          <video
            ref={video}
            muted
            playsInline
            loop
            preload="none"
            key={String(portrait)}
            data-ready={loaded}
            onPlaying={() => ready(true)}
            onLoadStart={() => ready(false)}
            onError={() => ready(false)}
            disablePictureInPicture
          />
        )}
        <i className="sky-glow" />
      </div>
      {motion &&
        control &&
        createPortal(
          <button
            type="button"
            className="icon backdrop-toggle"
            title={motionLabel}
            aria-label={motionLabel}
            onClick={() => {
              if (interrupted && !paused) {
                resumeBackground(video.current)
                return
              }
              pause(!paused)
              try {
                localStorage.setItem('aieyra.portal.pause', paused ? '0' : '1')
              } catch {
                /* Preferences are optional. */
              }
            }}
          >
            {paused || interrupted ? <Play /> : <Pause />}
          </button>,
          control
        )}
    </>
  )
}
