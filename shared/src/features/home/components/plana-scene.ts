import { preferAv1, sustainFilm } from './background-film'
// Decorative artwork only. Keep the session, navigation and motion preference
// independent from the availability of the browser's video decoder.
const script = [
  ['const', ' client = new Aieyra({'],
  ['  baseURL', ': "https://fast.aieyra.cn/v1"'],
  ['', '})'],
  ['const', ' stream = await client.responses.create({'],
  ['  model', ': model.id,'],
  ['  input', ': prompt,'],
  ['  stream', ': true'],
  ['', '})'],
  ['for await', ' (const event of stream) {'],
  ['  if', ' (event.type === "response.output_text.delta")'],
  ['    write', '(event.delta)'],
  ['', '}'],
]

// Set each glyph on the tangent of a shallow arc, once per resolution.
// The browser compositor moves the two small textures while the film plays.
function typeset(canvas: HTMLCanvasElement, right: boolean) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const scale = Math.min(2, devicePixelRatio || 1)
  const w = Math.min(640, Math.ceil(canvas.clientWidth * scale))
  const h = Math.min(960, Math.ceil(canvas.clientHeight * scale))
  if (!w || !h || (canvas.width === w && canvas.height === h)) return
  canvas.width = w
  canvas.height = h
  ctx.scale(w / 420, h / 720)
  const row = (
    n: number,
    x: number,
    y: number,
    size: number,
    alpha: number
  ) => {
    const parts = script[n]
    ctx.font = `500 ${size}px Consolas, "SFMono-Regular", monospace`
    ctx.globalAlpha = alpha
    for (let i = 0; i < parts.length; i++) {
      ctx.fillStyle = !i ? '#ffb2c4' : '#eceeff'
      for (const char of parts[i]) {
        const u = (right ? 420 - x : x) / 420
        const slope = (right ? 1 : -1) * (0.04 + 0.36 * (1 - u))
        ctx.save()
        ctx.translate(x, y + (1 - u) * (1 - u) * 75 - u * 16)
        ctx.transform(0.74 + u * 0.32, slope, 0, 1, 0, 0)
        ctx.fillText(char, 0, 0)
        ctx.restore()
        x += size * (0.5 + u * 0.16)
      }
    }
  }
  const block = (
    from: number,
    end: number,
    x: number,
    y: number,
    size: number,
    alpha: number
  ) => {
    for (let n = from; n < end; n++) {
      row(n, x, y + (n - from) * size * 1.53, size, alpha)
    }
  }
  if (right) {
    block(8, 12, 93, 42, 10, 0.58)
    block(0, 3, 135, 178, 15, 0.95)
    block(3, 8, 220, 267, 11, 0.62)
    block(8, 12, 172, 423, 15, 0.76)
    block(0, 3, 108, 611, 10, 0.42)
  } else {
    block(0, 3, 142, 14, 10, 0.46)
    block(3, 8, -19, 110, 14, 0.86)
    block(8, 12, 47, 230, 10, 0.72)
    block(0, 3, -30, 351, 17, 0.9)
    block(3, 8, 52, 512, 11, 0.55)
  }
  ctx.fillStyle = '#ffe9f0'
  // Tiny registration marks, with a deterministic pattern when resized.
  for (let i = 0; i < 74; i++) {
    ctx.globalAlpha = 0.15 + (i % 6) * 0.09
    const x = (73 * i + (right ? 88 : 0)) % 420
    const y = (97 * i + (right ? 23 : 41)) % 720
    ctx.fillRect(x, y, i % 5 === 0 ? 12 : 1.5, 1.5)
  }
}

export function createPlanaScene(
  home: HTMLElement,
  onBlocked: (blocked: boolean) => void
) {
  const frame = home.querySelector<HTMLElement>('.plana-frame')
  const layers = home.querySelectorAll<HTMLCanvasElement>('.plana-text')
  const stage = home.querySelector<HTMLElement>('.plana-stage')
  if (!frame || !stage) return () => {}
  const portrait = matchMedia('(max-aspect-ratio: 4/5)')
  const fine = matchMedia('(hover:hover) and (pointer:fine)')
  let movie: HTMLVideoElement | undefined
  let active = false
  let paint = 0
  let timer = 0
  let dx = 0
  let dy = 0
  let epoch = 0
  let stopFilm: (() => void) | undefined
  function release() {
    epoch++
    stopFilm?.()
    stopFilm = undefined
    const old = movie
    movie = undefined
    if (!old) return
    old.removeAttribute('src')
    old.load()
    old.remove()
  }
  async function play() {
    if (
      !active ||
      document.hidden ||
      !stage?.clientWidth ||
      !frame ||
      stopFilm
    ) {
      return
    }
    const serial = ++epoch
    const tall = movie ? movie.classList.contains('tall') : portrait.matches
    const { dataset } = frame
    const compatible = tall ? dataset.tall : dataset.wide
    if (!compatible) return
    if (!movie) {
      const compact = tall ? dataset.tallAv1 : dataset.wideAv1
      const v = document.createElement('video')
      const preferred = compact && (await preferAv1(tall, v))
      if (!active || serial !== epoch || document.hidden) return
      if (portrait.matches !== tall) {
        void play()
        return
      }
      movie = v
      v.className = tall ? 'plana-film tall' : 'plana-film'
      v.loop = v.muted = v.defaultMuted = v.playsInline = true
      v.setAttribute('playsinline', '')
      v.setAttribute('muted', '')
      v.disablePictureInPicture = v.disableRemotePlayback = true
      v.tabIndex = -1
      v.addEventListener('playing', () => {
        if (active && movie === v && !v.paused) v.classList.add('playing')
      })
      v.src = preferred && compact ? compact : compatible
      frame.append(v)
    }
    stopFilm = sustainFilm(movie, compatible, onBlocked)
  }
  function draw() {
    if (
      home.hasAttribute('data-panel') ||
      document.hidden ||
      !stage?.clientWidth
    ) {
      return
    }
    layers.forEach((c, i) => typeset(c, i === 1))
  }
  function shift() {
    paint = 0
    if (!active || !stage || home.hasAttribute('data-panel')) return
    stage.style.setProperty('--px', `${dx.toFixed(2)}px`)
    stage.style.setProperty('--py', `${dy.toFixed(2)}px`)
  }
  function pointer(e: PointerEvent) {
    if (home.hasAttribute('data-panel')) return
    if (e.pointerType === 'mouse' && !fine.matches) return
    dx = (e.clientX / innerWidth - 0.5) * 28
    dy = (e.clientY / innerHeight - 0.5) * 17
    if (!paint) paint = requestAnimationFrame(shift)
  }
  function center() {
    dx = dy = 0
    if (!paint) paint = requestAnimationFrame(shift)
  }
  // A new orientation reuses the current stream whenever it still covers
  // the viewport. Only a landscape expansion of a tall crop needs a swap.
  function reframe() {
    if (!portrait.matches && movie?.classList.contains('tall')) {
      release()
    }
    if (active && !movie) void play()
    draw()
  }
  function resize() {
    clearTimeout(timer)
    timer = window.setTimeout(reframe, 180)
  }
  window.addEventListener('resize', resize, { passive: true })
  portrait.addEventListener('change', reframe)
  // Let direct account, sign-in and price routes resolve before painting.
  requestAnimationFrame(draw)
  let start = 0
  return (running: boolean) => {
    const panel = home.hasAttribute('data-panel')
    if (panel) {
      stage.style.removeProperty('--px')
      stage.style.removeProperty('--py')
    } else draw()
    if (active === running) {
      if (running && !movie && !start) void play()
      return
    }
    active = running
    clearTimeout(start)
    start = 0
    if (running) {
      window.addEventListener('pointermove', pointer, { passive: true })
      document.addEventListener('pointerleave', center)
      window.addEventListener('blur', center)
      if (movie) void play()
      else {
        start = window.setTimeout(
          () => {
            start = 0
            void play()
          },
          panel ? 180 : 650
        )
      }
    } else {
      epoch++
      stopFilm?.()
      stopFilm = undefined
      window.removeEventListener('pointermove', pointer)
      document.removeEventListener('pointerleave', center)
      window.removeEventListener('blur', center)
      cancelAnimationFrame(paint)
      paint = 0
    }
  }
}
