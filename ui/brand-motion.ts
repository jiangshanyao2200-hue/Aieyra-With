import type { View } from './titlebar'
import type { Phase } from './frame'

// One outline for the resting mark and its particle mask.
export const star =
  'M13.5 3C15.4 13.3 16.7 15.3 26 17.7C16.8 19.8 15.2 21.6 13.5 31C11.4 21.6 10 19.9 1 17.7C10.1 15.4 11.6 13.2 13.5 3ZM25.6 0C26.3 5 27.2 5.8 32 6.6C27.3 7.6 26.6 8.3 25.6 13.2C24.6 8.3 23.8 7.6 19.2 6.6C23.8 5.8 24.6 5 25.6 0Z'
type Point = { x: number; y: number }
type Mask = { icon: Point[]; letters: Point[]; layer: HTMLCanvasElement }
type Dot = {
  source: Point
  target: Point
  delay: number
  dx: number
  dy: number
  r: number
  spin: number
}
const tau = Math.PI * 2
const smooth = (n: number) => {
  const x = Math.min(1, Math.max(0, n))
  return x * x * (3 - 2 * x)
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

// Pair points in reading order. Both words break apart and form again in one
// continuous wave. Keep the seal and the letters on separate trajectories.
function paths(from: Mask, to: Mask, width: number) {
  let seed = 541
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const dots: Dot[] = []
  for (const key of ['icon', 'letters'] as const) {
    const a = from[key],
      b = to[key],
      n = Math.max(a.length, b.length)
    for (let i = 0; i < n; i++) {
      let source = a[Math.floor((i * a.length) / n)],
        target = b[Math.floor((i * b.length) / n)]
      const p = source || target
      if (!source || !target) {
        const edge = {
          x: p.x + 24 + random() * 55,
          y: p.y + random() * 38 - 19,
        }
        source ??= edge
        target ??= edge
      }
      const angle = random() * tau,
        reach = 5 + random() * 17
      const safeWidth = Math.max(1, width)
      dots.push({
        source,
        target,
        delay: Math.min(0.18, (p.x / safeWidth) * 0.2) + random() * 0.09,
        dx: Math.cos(angle) * reach + 8,
        dy: Math.sin(angle) * reach * 0.8,
        r: 0.48 + random() * 0.72,
        spin: random() * tau,
      })
    }
  }
  return dots
}

function dissolve(
  ctx: CanvasRenderingContext2D,
  dots: Dot[],
  t: number,
  arrive: boolean,
  depart: boolean
) {
  ctx.fillStyle = '#f5f5f8'
  const visibility = smooth(t / 0.16) * (1 - smooth((t - 0.69) / 0.28))
  for (const d of dots) {
    const k = smooth((t - d.delay) / 0.73)
    const arc = Math.sin(k * Math.PI)
    const alpha =
      (arrive ? smooth((k - 0.12) * 1.3) : 1) *
      (depart ? 1 - smooth(k * 1.25) : 1)
    if (alpha < 0.015) continue
    ctx.globalAlpha =
      visibility * alpha * (0.9 - 0.17 * arc + 0.1 * Math.sin(d.spin + k * 9))
    const x =
      lerp(d.source.x, d.target.x, k) +
      arc * (d.dx + Math.sin(d.spin + k * 4) * 4)
    const y =
      lerp(d.source.y, d.target.y, k) +
      arc * (d.dy + Math.cos(d.spin + k * 5) * 3)
    const radius = d.r * (1 - 0.28 * arc)
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, tau)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

// A breathing Fibonacci sphere for reasoning, two intersecting streams for
// execution. The same points travel between them, with depth affecting light.
const field = Array.from({ length: 134 }, (_, i) => {
  const y = (i + 0.5) / 67 - 1
  return {
    y,
    r: Math.sqrt(1 - y * y),
    a: i * 2.39996323,
    b: (i / 134) * tau,
    sign: i % 2 ? 1 : -1,
  }
})
function orbit(
  ctx: CanvasRenderingContext2D,
  center: Point,
  radius: number,
  t: number,
  flow: number,
  energy: number
) {
  const { x, y } = center
  const tilt = 0.57 * Math.sin(t * 0.89),
    ct = Math.cos(tilt),
    st = Math.sin(tilt)
  const breath = 0.94 + 0.075 * Math.cos(t * 3.3)
  const halo = ctx.createRadialGradient(x, y, 1, x, y, radius * 1.5)
  halo.addColorStop(0, 'rgba(225,230,245,.18)')
  halo.addColorStop(1, 'rgba(225,230,245,0)')
  ctx.fillStyle = halo
  ctx.globalAlpha = energy
  ctx.fillRect(x - radius * 1.5, y - radius * 1.5, radius * 3, radius * 3)
  ctx.fillStyle = '#fafaff'
  for (const p of field) {
    const a = p.a + t * 1.35,
      pz = p.r * Math.sin(a)
    const u = p.b + t * 2.35 * p.sign
    const wave = Math.sin(3 * u + t * 1.6)
    const ex = Math.cos(u) * (0.97 + 0.065 * wave)
    const ey = Math.sin(u) * (0.49 + 0.13 * Math.cos(t * 2)) + 0.07 * wave
    const turn = p.sign * 0.69 + Math.sin(t * 0.94) * 0.28
    const dx = lerp(
      p.r * Math.cos(a) * breath,
      ex * Math.cos(turn) - ey * Math.sin(turn),
      flow
    )
    const dy = lerp(
      (p.y * ct + pz * st) * breath,
      ex * Math.sin(turn) + ey * Math.cos(turn),
      flow
    )
    const depth = (1 + lerp(pz * ct - p.y * st, Math.sin(u), flow)) * 0.5
    const spread = radius * (1 + 0.24 * (1 - energy))
    ctx.globalAlpha =
      energy * (0.16 + 0.84 * depth) * (0.85 + 0.15 * Math.sin(p.a + t * 3))
    ctx.beginPath()
    ctx.arc(x + dx * spread, y + dy * spread, 0.38 + 0.76 * depth, 0, tau)
    ctx.fill()
  }
  if (flow > 0) {
    const r = (3.5 + 0.65 * Math.sin(t * 5)) * flow
    ctx.globalAlpha = energy * flow
    ctx.beginPath()
    ctx.moveTo(x, y - r)
    ctx.quadraticCurveTo(x, y, x + r, y)
    ctx.quadraticCurveTo(x, y, x, y + r)
    ctx.quadraticCurveTo(x, y, x - r, y)
    ctx.quadraticCurveTo(x, y, x, y - r)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

export function bindMotion(word: HTMLDivElement, canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const icon = word.querySelector('img')!
  const mark = word.querySelector<HTMLElement>('.with-mark')!
  let w = 0,
    h = 0,
    dpr = 1,
    center = { x: 0, y: 0 },
    radius = 14
  let old: Mask | undefined,
    mask: Mask | undefined,
    dots: Dot[] = []
  let page: View = 'home',
    phase: Phase | undefined,
    start = 0,
    frame = 0,
    then = 0,
    energy = 0,
    flow = 0
  let disposed = false
  const animate = () => !document.hidden && !reduced.matches
  const executing = () => (phase && !['think','send','receive','wait'].includes(phase) ? 1 : 0)
  function sample(snapshot = false): Mask {
    const rect = canvas.getBoundingClientRect()
    const box = mark.getBoundingClientRect()
    center = {
      x: box.left - rect.left + box.width / 2,
      y: box.top - rect.top + box.height / 2,
    }
    radius = box.width * 0.53
    const layer = document.createElement('canvas')
    layer.width = Math.max(0, Math.floor(w))
    layer.height = Math.max(0, Math.floor(h))
    const result: Mask = { icon: [], letters: [], layer }
    if (layer.width <= 0 || layer.height <= 0) return result
    const c = layer.getContext('2d', { willReadFrequently: true })
    if (!c) return result
    if (snapshot) c.drawImage(canvas, 0, 0, w, h)
    else if (page === 'home') return result
    else {
      c.fillStyle = '#f5f5f7'
      if (page === 'canvas') {
        c.save()
        c.translate(box.left - rect.left, box.top - rect.top)
        c.scale(box.width / 32, box.height / 32)
        c.fill(new Path2D(star))
        c.restore()
      } else if (icon.naturalWidth) {
        c.filter = 'grayscale(1) brightness(1.12)'
        c.drawImage(
          icon,
          box.left - rect.left,
          box.top - rect.top,
          box.width,
          box.height
        )
        c.filter = 'none'
      }
      for (const piece of word.querySelectorAll('b,i')) {
        const r = piece.getBoundingClientRect()
        if (!r.width) continue
        const style = getComputedStyle(piece)
        c.font = [
          style.fontStyle,
          style.fontWeight,
          style.fontSize,
          style.fontFamily,
        ].join(' ')
        c.fillStyle = style.color
        c.textBaseline = 'middle'
        c.fillText(
          piece.textContent || '',
          r.left - rect.left,
          r.top - rect.top + r.height / 2,
          r.width
        )
      }
    }
    const data = c.getImageData(0, 0, w, h).data
    for (let x = 0; x < w; x += 2)
      for (let y = 0; y < h; y += 2) {
        const i = (y * w + x) * 4
        if (data[i + 3] < 55 || data[i] < 62) continue
        const group = x <= center.x + radius + 2 ? result.icon : result.letters
        group.push({ x: x + 0.5, y: y + 0.5 })
      }
    return result
  }
  function render(now: number) {
    const dt = Math.min(70, Math.max(0, now - then))
    then = now
    const t = old ? Math.max(0, (now - start) / 640) : 1
    ctx.clearRect(0, 0, w, h)
    if (old && mask && t < 1) {
      ctx.globalAlpha = 1 - smooth(t * 5)
      ctx.drawImage(old.layer, 0, 0)
      ctx.globalAlpha = 1
      dissolve(
        ctx,
        dots,
        t,
        !old.icon.length && !old.letters.length,
        page === 'home'
      )
    } else old = undefined
    const opacity = page === 'home' ? 0 : smooth((t - 0.64) / 0.32)
    word.style.opacity = String(opacity)
    const dest = phase && animate() ? 1 : 0
    energy +=
      Math.sign(dest - energy) * Math.min(Math.abs(dest - energy), dt / 260)
    const mode = executing()
    flow += Math.sign(mode - flow) * Math.min(Math.abs(mode - flow), dt / 440)
    mark.style.opacity = String(1 - smooth(energy))
    if (energy > 0 && opacity > 0)
      orbit(
        ctx,
        center,
        radius,
        now / 1000,
        smooth(flow),
        smooth(energy) * opacity
      )
    if (animate() && (old || energy || dest))
      frame = requestAnimationFrame(tick)
  }
  function tick(now: number) {
    frame = 0
    if (!old && now - then < 24) {
      frame = requestAnimationFrame(tick)
      return
    }
    render(now)
  }
  function settle() {
    cancelAnimationFrame(frame)
    frame = 0
    old = undefined
    energy = phase && animate() ? 1 : 0
    flow = executing()
    render(performance.now())
  }
  function measure() {
    if (disposed) return
    const bounds = canvas.getBoundingClientRect()
    const ratio = Math.min(devicePixelRatio || 1, 2)
    if (!bounds.width || !bounds.height) return
    if (
      w !== Math.round(bounds.width) ||
      h !== Math.round(bounds.height) ||
      ratio !== dpr
    ) {
      w = Math.round(bounds.width)
      h = Math.round(bounds.height)
      dpr = ratio
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      settle()
    }
    mask = sample()
  }
  function update(next: View, activity?: Phase) {
    if (!mask) measure()
    const change = page !== next,
      now = performance.now()
    if (change) {
      old = old && now - start < 440 ? sample(true) : mask
      page = next
      start = now
    }
    phase = activity
    mask = sample()
    if (!animate()) {
      settle()
      return
    }
    if (change) {
      dots = old ? paths(old, mask, w) : []
      energy = phase ? 1 : 0
      flow = executing()
    }
    cancelAnimationFrame(frame)
    then = now
    render(now)
  }
  const resize = new ResizeObserver(measure)
  resize.observe(canvas)
  resize.observe(mark)
  void Promise.allSettled([icon.decode(), document.fonts.ready]).then(measure)
  reduced.addEventListener('change', settle)
  document.addEventListener('visibilitychange', settle)
  return {
    update,
    dispose() {
      disposed = true
      resize.disconnect()
      cancelAnimationFrame(frame)
      reduced.removeEventListener('change', settle)
      document.removeEventListener('visibilitychange', settle)
    },
  }
}
