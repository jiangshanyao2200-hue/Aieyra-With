// Keep browser interruptions independent of the user's pause preference.
// A controller owns one element only while that element is meant to play.
const decisions = new Map<boolean, Promise<boolean>>()
async function efficient(tall: boolean, test: HTMLVideoElement) {
  const type = `video/mp4; codecs="av01.0.0${tall ? 8 : 9}M.08"`
  if (!test.canPlayType(type) || !navigator.mediaCapabilities?.decodingInfo) {
    return false
  }
  let timeout = 0
  try {
    const capability = navigator.mediaCapabilities
      .decodingInfo({
        type: 'file',
        video: {
          contentType: type,
          width: tall ? 832 : 1664,
          height: tall ? 878 : 936,
          bitrate: tall ? 350000 : 620000,
          framerate: 60,
        },
      })
      .then((info) => info.supported && info.smooth && info.powerEfficient)
    return await Promise.race([
      capability,
      new Promise<boolean>((resolve) => {
        timeout = window.setTimeout(() => resolve(false), 250)
      }),
    ])
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
  }
}

export async function preferAv1(tall: boolean, video: HTMLVideoElement) {
  if (!decisions.has(tall)) decisions.set(tall, efficient(tall, video))
  return decisions.get(tall)
}

const retryEvent = 'aieyra-resume-film'
export function resumeBackground(video: HTMLVideoElement | null) {
  video?.dispatchEvent(new Event(retryEvent))
}
export function sustainFilm(
  video: HTMLVideoElement,
  compatible: string,
  onBlocked: (blocked: boolean) => void
) {
  const scope = new AbortController()
  const options = { signal: scope.signal }
  let blocked = false,
    pending = false,
    restart = 0,
    check = 0,
    epoch = 0
  let failures = 0,
    last = video.currentTime,
    changed = performance.now()
  // Some phones keep their media clock running while the decoder is frozen.
  // Inspect the cumulative frame counter at low frequency, never per frame.
  const frames = () => video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0
  let lastFrame = frames()
  let background = false,
    lastInterruption = -Infinity,
    retryAfter = 0
  const running = () =>
    !scope.signal.aborted &&
    !document.hidden &&
    !background &&
    video.isConnected
  function progress() {
    last = video.currentTime
    lastFrame = frames()
    changed = performance.now()
  }
  function watch() {
    clearTimeout(check)
    if (!running() || blocked || restart) return
    check = window.setTimeout(() => {
      check = 0
      if (!running()) return
      if (video.error) {
        recover()
        return
      }
      const count = frames()
      if (video.currentTime !== last && (!count || count !== lastFrame)) {
        progress()
        failures = 0
      } else if (performance.now() - changed > 10500) {
        recover()
        return
      }
      if (video.paused || video.ended) resume()
      watch()
    }, 2700)
  }
  function play() {
    if (!running() || pending || restart || blocked) return
    if (video.error) {
      recover()
      return
    }
    if (!video.paused && !video.ended && video.readyState >= 2) {
      if (!check) watch()
      return
    }
    if (video.ended) video.currentTime = 0
    video.defaultMuted = true
    video.muted = true
    video.playsInline = true
    const turn = ++epoch
    pending = true
    if (!check) watch()
    void video
      .play()
      .then(() => {
        if (turn !== epoch) return
        pending = false
        if (!running()) return
        delete video.dataset.blocked
        onBlocked(false)
        if (!check) watch()
      })
      .catch((err: unknown) => {
        if (turn !== epoch) return
        pending = false
        if (!running()) return
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          blocked = true
          retryAfter = 0
          video.dataset.blocked = 'true'
          onBlocked(true)
          clearTimeout(check)
          check = 0
          return
        }
        // Layout changes and phone interruptions often reject the previous play().
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (!check) watch()
          return
        }
        recover()
      })
  }
  function stop() {
    ++epoch
    pending = false
    clearTimeout(restart)
    clearTimeout(check)
    restart = check = 0
  }
  function recover() {
    if (!running() || restart) return
    const fallback = video.getAttribute('src') !== compatible
    stop()
    if (!fallback && (!navigator.onLine || failures >= 2)) {
      blocked = true
      retryAfter = performance.now() + 30000
      video.dataset.blocked = 'true'
      onBlocked(true)
      return
    }
    const delay = fallback ? 0 : ++failures * 1700
    restart = window.setTimeout(() => {
      restart = 0
      if (!running()) return
      if (fallback) {
        video.dataset.fallback = 'true'
        video.src = compatible
      } else video.load()
      progress()
      play()
    }, delay)
  }
  function resume() {
    if (!running() || blocked || restart) return
    if (video.paused || video.ended) play()
    else if (!check) watch()
  }
  function interrupted() {
    if (!running() || blocked || restart) return
    ++epoch
    pending = false
    // Do not spin on a browser that repeatedly refuses autoplay.
    const now = performance.now()
    const recent = now - lastInterruption < 1500
    lastInterruption = now
    if (recent) {
      if (!check) watch()
    } else resume()
  }
  function suspend() {
    background = true
    stop()
    video.pause()
  }
  function foreground() {
    background = false
    if (!running()) return
    blocked = false
    retryAfter = 0
    failures = 0
    progress()
    play()
  }
  function gesture(e: Event) {
    if (!e.isTrusted || !running() || restart || (!blocked && !video.paused)) {
      return
    }
    // A tap on the actual Play control is handled once by its click listener.
    if (
      e.target instanceof Element &&
      e.target.closest('.motion-toggle,.backdrop-toggle')
    ) {
      return
    }
    if (blocked && retryAfter) {
      if (!navigator.onLine || performance.now() < retryAfter) return
      failures = 0
      retryAfter = 0
    }
    blocked = false
    play()
  }
  const visibility = () => (document.hidden ? suspend() : foreground())
  video.addEventListener(
    'error',
    () => {
      video.classList.remove('playing')
      recover()
    },
    options
  )
  video.addEventListener(
    retryEvent,
    () => {
      if (!running() || restart || pending || !navigator.onLine) return
      blocked = false
      retryAfter = 0
      failures = 0
      progress()
      play()
    },
    options
  )
  video.addEventListener('pause', interrupted, options)
  video.addEventListener('ended', interrupted, options)
  video.addEventListener('canplay', resume, options)
  video.addEventListener(
    'playing',
    () => {
      if (!running()) return
      delete video.dataset.blocked
      onBlocked(false)
      progress()
      watch()
    },
    options
  )
  for (const type of [
    'pointerdown',
    'pointerup',
    'touchend',
    'click',
    'keydown',
  ]) {
    document.addEventListener(type, gesture, {
      ...options,
      passive: true,
      capture: true,
    })
  }
  document.addEventListener('visibilitychange', visibility, options)
  document.addEventListener('freeze', suspend, options)
  document.addEventListener('resume', foreground, options)
  window.addEventListener('pageshow', foreground, options)
  window.addEventListener('pagehide', suspend, options)
  window.addEventListener('online', foreground, options)
  window.addEventListener('focus', resume, options)
  play()
  return () => {
    scope.abort()
    onBlocked(false)
    stop()
    video.pause()
  }
}
