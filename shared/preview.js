// Runs only inside the opaque, sandboxed media viewer after a user confirms.
// No navigation, redirects, cookies, active document formats or remote scripts.
;(async () => {
  const notice = document.querySelector('p')
  const fail = () => {
    notice.textContent = '无法预览此媒体，可能是来源限制、格式不支持或文件过大。'
    document.body.replaceChildren(notice)
  }
  const cancel = new AbortController()
  const timeout = setTimeout(() => cancel.abort(), 25000)
  let blob
  addEventListener('pagehide', () => {
    cancel.abort()
    if (blob) URL.revokeObjectURL(blob)
  }, {once: true})
  try {
    if (parent === window || location.hash.length > 6500) throw Error()
    const [kind, link] = JSON.parse(decodeURIComponent(location.hash.slice(1)))
    const url = new URL(link)
    if (!['image','audio','video'].includes(kind) || url.protocol !== 'https:' ||
      url.port || url.username || url.password || url.origin === location.origin ||
      !/^[a-z0-9.-]+\.[a-z]{2,63}$/i.test(url.hostname) ||
      /\.(local|localhost|internal|lan|arpa|home|test|invalid|onion)$/i.test(url.hostname)) throw Error()
    const res = await fetch(url, {
      mode:'cors', credentials:'omit', cache:'no-store', redirect:'error',
      referrerPolicy:'no-referrer', signal:cancel.signal
    })
    const type = (res.headers.get('content-type') || '').split(';')[0].toLowerCase().trim()
    const max = (kind === 'image' ? 8 : 32) * 1024 * 1024
    if (!res.ok || !res.body || !type.startsWith(kind+'/') ||
      !/^(image\/(png|jpeg|webp|gif|avif)|video\/(mp4|webm|ogg)|audio\/(mpeg|wav|ogg|mp4|webm))$/.test(type) ||
      Number(res.headers.get('content-length')) > max) throw Error()
    const reader = res.body.getReader()
    const parts = []
    let size = 0
    while (true) {
      const {done,value} = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max || parts.length >= 8192) throw Error()
      parts.push(value)
    }
    if (size === 0) throw Error()
    blob = URL.createObjectURL(new Blob(parts,{type}))
    const el = document.createElement(kind === 'image' ? 'img' : kind)
    el.addEventListener('error', fail,{once:true})
    if (kind !== 'image') {
      el.controls = true
      el.playsInline = true
      el.disableRemotePlayback = true
      el.setAttribute('controlslist','nodownload noremoteplayback')
    } else el.alt = '图片预览'
    el.src = blob
    document.body.replaceChildren(el)
  } catch {
    cancel.abort()
    fail()
  } finally {
    clearTimeout(timeout)
  }
})()
