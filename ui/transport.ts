// Only the desktop bundle resolves free fetch() calls here. Do not replace the
// browser global, replay POSTs, or route workers through the renderer.
export function desktopFetch(input: RequestInfo | URL, init?: RequestInit) {
  const response = globalThis.fetch(input, init)
  if ((input !== '/pg/workbench' && input !== '/pg/workbench/responses' && input !== '/pg/workbench/chat-tools') || init?.method !== 'POST' ||
      typeof window === 'undefined' || !window.withDesktop) return response
  return response.then(res => {
    if (res.ok && res.body && res.headers.get('content-type')?.includes('text/event-stream')) {
      // Electron 45 can report ERR_ABORTED after an otherwise complete streamed
      // POST. The native Response tee owns the pipe until EOF. Drop its unused
      // branch immediately, without buffering text or waiting on the other branch.
      void res.clone().body?.cancel().catch(() => {})
    }
    return res
  })
}
