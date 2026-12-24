import type { PublicSignal } from '../dashboard/components/overview/signal-data'
import { resumeBackground } from './components/background-film'
import { createPlanaScene } from './components/plana-scene'
import { getAieyraHomeMetrics, type AieyraHomeMetrics } from './home-metrics'
import { requiredElement } from './portal-dom'
import { startPortalNavigation } from './portal-navigation'

import './resource-home.css'
import './portal.css'
import './portal-landing.css'
import './portal-motion.css'
import './components/plana-scene.css'
import '../../styles/eyra-glass.css'
import './portal-glass.css'
import {
  metricSignals,
  millionTokens,
  publicResourceSignals,
  recordedUptime,
  resourceHealth,
  resourceSchedule,
  runtimeLabel,
  type ResourceSignal,
} from './resource-data'

const home = requiredElement<HTMLElement>(document, '.resource-home')
const uptimePart = requiredElement<HTMLElement>(document, '#portal-uptime')
const uptimeValues = uptimePart.querySelectorAll('strong')
const uptimeLabel = requiredElement<HTMLElement>(
  uptimePart,
  '#portal-runtime-label'
)
const comma = requiredElement<HTMLElement>(uptimePart, '#portal-comma')
const tokensPart = requiredElement<HTMLElement>(document, '#portal-tokens')
const tokenValue = requiredElement(tokensPart, 'strong')
const story = requiredElement<HTMLElement>(document, '.night-story')
const signalCopy = requiredElement<HTMLElement>(document, '#portal-signal')
const [previous, next] = story.querySelectorAll('button')
const actionsNav = requiredElement<HTMLElement>(document, '.actions')
const buyLink = requiredElement<HTMLAnchorElement>(document, '[data-buy]')
const buyLabel = requiredElement<HTMLElement>(buyLink, '.buy-label')
const community = requiredElement<HTMLDialogElement>(document, '.portal-dialog')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const reducedData = matchMedia('(prefers-reduced-data: reduce)')
const forcedColors = matchMedia(
  '(forced-colors: active), (prefers-contrast: more)'
)
const connection = (
  navigator as Navigator & {
    connection?: EventTarget & { saveData?: boolean; effectiveType?: string }
  }
).connection
let interrupted = false
const setSceneMotion = createPlanaScene(home, (blocked) => {
  if (interrupted === blocked) return
  interrupted = blocked
  reflectMotion()
})

interface Sample<T> {
  data: T
  receivedAt: number
}
let metrics: Sample<AieyraHomeMetrics> | undefined
let observation: Sample<PublicSignal> | undefined
let observationLoaded = false
let sequence: ResourceSignal[] = []
let cursor = 0
let attention: string | undefined
const toggle = requiredElement<HTMLButtonElement>(document, '.motion-toggle')
const motionKey = 'aieyra.portal.pause'
let paused = false
try {
  paused = localStorage.getItem(motionKey) === '1'
} catch {
  /* Storage can be disabled. */
}
let moving = false
let inspecting = false

let rotation = 0
let buyInterval = 0

function cancelBuy() {
  if (!buyInterval && !buyLink.hasAttribute('data-buying')) return
  clearInterval(buyInterval)
  buyInterval = 0
  delete actionsNav.dataset.expanding
  delete buyLink.dataset.buying
  buyLink.removeAttribute('aria-busy')
  buyLabel.textContent = '购买'
  buyLink.setAttribute('aria-label', '购买')
}

function startBuyCountdown() {
  if (buyInterval) {
    cancelBuy()
    return
  }
  let remaining = 3
  actionsNav.dataset.expanding = 'true'
  buyLink.dataset.buying = 'true'
  buyLink.setAttribute('aria-label', '取消前往购买页')
  buyLink.setAttribute('aria-busy', 'true')
  buyLabel.textContent = `${remaining} 秒后前往 · 取消`
  const bar = buyLink.querySelector<HTMLElement>('.buy-bar')
  if (bar) {
    bar.style.animation = 'none'
    void bar.offsetWidth
    bar.style.animation = ''
  }
  buyInterval = window.setInterval(() => {
    remaining -= 1
    if (remaining > 0) {
      buyLabel.textContent = `${remaining} 秒后前往 · 取消`
      return
    }
    const target = buyLink.href
    clearInterval(buyInterval)
    buyInterval = 0
    buyLabel.textContent = '正在前往购买页…'
    window.location.assign(target)
  }, 1000)
}

buyLink.addEventListener('click', (event) => {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    event.button !== 0
  ) {
    return
  }
  event.preventDefault()
  startBuyCountdown()
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && buyInterval) {
    event.preventDefault()
    cancelBuy()
  }
})
document.addEventListener('pointerdown', (event) => {
  if (buyInterval && !(event.target as Element)?.closest('[data-buy]')) {
    cancelBuy()
  }
})

function showSignal(direction = 0) {
  const row = sequence[cursor]
  if (!row) return
  if (signalCopy.textContent !== row.status) {
    const value = row.emphasis
    const start = value ? row.status.lastIndexOf(value) : -1
    if (value && start >= 0) {
      const highlight = document.createElement('strong')
      highlight.textContent = value
      signalCopy.replaceChildren(
        row.status.slice(0, start),
        highlight,
        row.status.slice(start + value.length)
      )
    } else signalCopy.textContent = row.status
    if (moving) {
      signalCopy.getAnimations().forEach((animation) => animation.cancel())
      signalCopy.animate(
        [
          {
            opacity: 0.08,
            filter: 'blur(2px)',
            transform: direction
              ? `translateX(${direction * 8}px)`
              : 'translateY(3px)',
          },
          { opacity: 1, filter: 'blur(0)', transform: 'translate(0)' },
        ],
        { duration: 360, easing: 'cubic-bezier(.2,.7,.25,1)' }
      )
    }
  }
  if (story.dataset.signal !== row.id) story.dataset.signal = row.id
  const alert = String((row.priority ?? 0) >= 80)
  if (story.dataset.alert !== alert) story.dataset.alert = alert
  if (previous.disabled !== sequence.length < 2) {
    previous.disabled = next.disabled = sequence.length < 2
  }
}

function scheduleRotation() {
  clearTimeout(rotation)
  if (
    moving &&
    !inspecting &&
    (sequence[cursor]?.priority ?? 0) < 80 &&
    !home.hasAttribute('data-panel') &&
    sequence.length > 1
  ) {
    rotation = window.setTimeout(() => advance(1), 5500)
  }
}

function advance(step: number) {
  if (sequence.length < 2) return
  cursor = (cursor + sequence.length + step) % sequence.length
  showSignal(step)
  scheduleRotation()
}

previous.addEventListener('click', () => advance(-1))
next.addEventListener('click', () => advance(1))

// Hold the current reading under a pointer or keyboard focus.
function holdStory() {
  inspecting =
    story.matches(':focus-within') ||
    (matchMedia('(hover: hover)').matches && story.matches(':hover'))
  scheduleRotation()
}
for (const type of ['pointerenter', 'pointerleave', 'focusin', 'focusout']) {
  story.addEventListener(type, () => queueMicrotask(holdStory))
}
story.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    advance(event.key === 'ArrowLeft' ? -1 : 1)
  }
})
let touch: Touch | undefined
story.addEventListener(
  'touchstart',
  (e) => {
    touch = e.touches.length === 1 ? e.touches[0] : undefined
  },
  { passive: true }
)
story.addEventListener(
  'touchend',
  (e) => {
    if (!touch || !e.changedTouches.length) return
    const end = e.changedTouches[0]
    const dx = end.clientX - touch.clientX
    if (
      Math.abs(dx) > 38 &&
      Math.abs(dx) > Math.abs(end.clientY - touch.clientY) * 1.5
    ) {
      advance(dx < 0 ? 1 : -1)
    }
    touch = undefined
  },
  { passive: true }
)

toggle.addEventListener('click', () => {
  if (interrupted && !paused) {
    resumeBackground(home.querySelector<HTMLVideoElement>('.plana-film'))
    return
  }
  paused = !paused
  try {
    localStorage.setItem(motionKey, paused ? '1' : '0')
  } catch {
    /* The in-page preference still works. */
  }
  syncMotion()
})

function renderFacts(now: number) {
  const data =
    observation && now - observation.receivedAt < 90_000
      ? observation.data
      : undefined
  const serverNow =
    data && observation
      ? data.server_time + (now - observation.receivedAt) / 1000
      : 0
  const seconds = Math.floor(serverNow || now / 1000)
  const usage = metrics?.data
  const usageFresh =
    !!metrics &&
    now - metrics.receivedAt < 90_000 &&
    now < metrics.data.valid_until
  const uptime =
    usage &&
    recordedUptime(
      [usage.first_request_at, usage.service_started_at ?? 0],
      seconds
    )
  const tokens =
    usage && usageFresh
      ? millionTokens(usage.total_tokens, usage.total_tokens_exact)
      : undefined
  const label = runtimeLabel(usage, usageFresh, data, serverNow)
  if (uptimeLabel.textContent !== label) uptimeLabel.textContent = label
  const separate = !uptime || tokens === undefined
  if (comma.hidden !== separate) comma.hidden = separate
  if (uptimePart.hidden !== !uptime) uptimePart.hidden = !uptime
  if (tokensPart.hidden !== (tokens === undefined)) {
    tokensPart.hidden = tokens === undefined
  }
  if (uptime) {
    if (uptimeValues[0].textContent !== String(uptime.days)) {
      uptimeValues[0].textContent = String(uptime.days)
    }
    if (uptimeValues[1].textContent !== uptime.hours) {
      uptimeValues[1].textContent = uptime.hours
    }
  }
  if (tokens !== undefined && tokenValue.textContent !== String(tokens)) {
    tokenValue.textContent = String(tokens)
  }

  const health = data?.pulse?.health
  const observedAt = health?.observed_at ?? 0
  const healthFresh =
    observedAt > 0 && serverNow >= observedAt && serverNow - observedAt < 100
  const healthRow = resourceHealth(
    health,
    healthFresh,
    !observationLoaded,
    serverNow
  )
  const oldID = sequence[cursor]?.id
  const oldCount = sequence.length
  const rows = resourceSchedule(
    healthRow,
    usage ? metricSignals(usage, usageFresh) : [],
    publicResourceSignals(data, serverNow)
  )
  sequence = rows.length ? rows : [healthRow]
  const newAttention = sequence.find((item) => (item.priority ?? 0) >= 80)?.id
  cursor =
    newAttention && newAttention !== attention
      ? 0
      : Math.max(
          0,
          sequence.findIndex((row) => row.id === oldID)
        )
  if (
    newAttention !== attention ||
    oldCount < 2 !== sequence.length < 2 ||
    oldID !== sequence[cursor]?.id
  ) {
    scheduleRotation()
  }
  attention = newAttention
  showSignal()
}

async function readObservation(signal: AbortSignal): Promise<PublicSignal> {
  const response = await fetch('/api/aieyra/awareness', {
    credentials: 'omit',
    redirect: 'error',
    mode: 'same-origin',
    signal,
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) throw new Error('Service observation unavailable')
  const result = (await response.json()) as {
    success: boolean
    data?: PublicSignal
  }
  if (
    !result.success ||
    !result.data ||
    !Number.isSafeInteger(result.data.server_time) ||
    Math.abs(result.data.server_time - Date.now() / 1000) > 300
  ) {
    throw new Error('Service observation unavailable')
  }
  return result.data
}

function poll<T>(
  interval: number,
  read: (signal: AbortSignal) => Promise<T>,
  receive: (sample?: Sample<T>) => void
) {
  let lastRequest = -Infinity
  let pending: AbortController | undefined
  return async (now: number, visible: boolean) => {
    if (!visible) {
      if (pending || !navigator.onLine) lastRequest = -Infinity
      pending?.abort()
      pending = undefined
      return
    }
    if (pending || now - lastRequest < interval) return
    const request = new AbortController()
    const timeout = window.setTimeout(() => request.abort(), 7000)
    pending = request
    lastRequest = now
    let updated: Sample<T> | undefined
    try {
      const data = await read(request.signal)
      if (!request.signal.aborted) updated = { data, receivedAt: Date.now() }
    } catch {
      // Freshness expires independently of a transient read failure.
    } finally {
      clearTimeout(timeout)
      if (pending === request) {
        pending = undefined
        receive(updated)
        renderFacts(Date.now())
      }
    }
  }
}

const pollMetrics = poll(60_000, getAieyraHomeMetrics, (sample) => {
  if (sample) metrics = sample
})
const pollObservation = poll(40_000, readObservation, (sample) => {
  if (sample) observation = sample
  observationLoaded = true
})

function tick() {
  const now = Date.now()
  const visible = !document.hidden && !home.hasAttribute('data-panel')
  const online = visible && navigator.onLine !== false
  void pollMetrics(now, online)
  void pollObservation(now, online)
  if (visible) renderFacts(now)
}

function reflectMotion() {
  const idle = paused || interrupted
  toggle.title = idle ? '开启动态效果' : '暂停动态效果'
  if (interrupted && !paused) toggle.title = '继续播放背景'
  toggle.setAttribute('aria-label', toggle.title)
  toggle.dataset.paused = String(idle)
}
function syncMotion() {
  const saveData =
    reducedData.matches ||
    connection?.saveData ||
    connection?.effectiveType === 'slow-2g' ||
    connection?.effectiveType === '2g'
  toggle.hidden = reducedMotion.matches || !!saveData || forcedColors.matches
  reflectMotion()
  moving =
    !document.hidden &&
    !community.open &&
    !gate.open &&
    !paused &&
    !toggle.hidden
  home.dataset.motion = moving ? 'running' : 'paused'
  signalCopy.setAttribute('aria-live', moving ? 'off' : 'polite')
  scheduleRotation()
  setSceneMotion(moving)
}

requiredElement(document, '#portal-community').addEventListener('click', () => {
  cancelBuy()
  const code = requiredElement(community, 'img')
  if (!code.getAttribute('src') && code.dataset.src) {
    code.src = code.dataset.src
  }
  community.showModal()
  syncMotion()
})
community.addEventListener('click', (event) => {
  if (event.target === community) community.close()
})
community.addEventListener('close', syncMotion)
const gate = requiredElement<HTMLDialogElement>(document, '.studio-gate')
new MutationObserver(syncMotion).observe(gate, {
  attributes: true,
  attributeFilter: ['open'],
})

for (const query of [reducedMotion, reducedData, forcedColors]) {
  query.addEventListener('change', syncMotion)
}
connection?.addEventListener('change', syncMotion)
document.addEventListener('visibilitychange', () => {
  // A background tab must never send the visitor to the external shop.
  if (document.hidden) cancelBuy()
  syncActivity()
})
window.addEventListener('offline', tick)
window.addEventListener('online', () => {
  if (document.hidden || home.hasAttribute('data-panel')) return
  tick()
})
window.addEventListener('storage', (e) => {
  if (e.key !== motionKey && e.key !== null) return
  paused = e.newValue === '1'
  syncMotion()
})
let interval = 0
function syncActivity() {
  clearInterval(interval)
  syncMotion()
  tick()
  if (!document.hidden && !home.hasAttribute('data-panel')) {
    interval = window.setInterval(tick, 5000)
  }
}
window.addEventListener('pagehide', () => {
  cancelBuy()
  clearInterval(interval)
  clearTimeout(rotation)
  setSceneMotion(false)
  void pollMetrics(Date.now(), false)
  void pollObservation(Date.now(), false)
})
window.addEventListener('pageshow', (event) => {
  cancelBuy()
  if (event.persisted || !document.hidden) syncActivity()
})
window.setTimeout(() => {
  delete home.dataset.boot
}, 750)
startPortalNavigation(() => {
  cancelBuy()
  delete home.dataset.boot
  syncActivity()
})
