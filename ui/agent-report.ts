export type AgentDiagnosticInput = {
  module: string
  errorCode?: string
  title: string
  detail?: string
}

const MAX_SESSION_REPORTS = 10
const MIN_INTERVAL_MS = 20_000
const DEDUPE_WINDOW_MS = 25 * 60_000

const seen = new Map<string, number>()
let sentCount = 0
let lastSentAt = 0

export function scrubDiagnosticText(raw: string, maxLen = 400): string {
  if (!raw) return ''
  let s = raw
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_\-]{12,}\b/gi, '[redacted-key]')
    .replace(/\bBearer\s+[A-Za-z0-9._\-]{12,}\b/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_\-]{12,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{6,}\b/g, '[redacted-jwt]')
    .replace(/\bsession=[^;\s]{8,}/gi, 'session=[redacted]')
    .replace(/[A-Za-z]:\\[^\s"'<>|]{3,}/g, '[local-path]')
    .replace(/\/(?:Users|home|mnt|root|var\/folders|private\/var)\/[^\s"'<>|]{3,}/g, '[local-path]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b/g, '[host]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]')
    .replace(/([?&](?:token|key|auth|session|sig|signature|secret)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
  if (s.length > maxLen) s = s.slice(0, maxLen)
  return s
}

export function extractErrorDigest(err: unknown): { code: string; message: string; ignore: boolean } {
  if (!err) return { code: 'unknown', message: '', ignore: true }
  const obj = err as { name?: string; code?: string | number; status?: number; message?: string }
  if (obj.name === 'AbortError' || obj.code === 'ABORT_ERR') {
    return { code: 'aborted', message: '', ignore: true }
  }
  const status = typeof obj.status === 'number' ? obj.status : 0
  if (status === 401 || status === 403) {
    return { code: `http_${status}`, message: '', ignore: true }
  }
  const rawMsg = typeof obj.message === 'string' ? obj.message : String(err)
  if (/已取消|已中止|用户取消|请先登录|登录已失效|aborted/i.test(rawMsg)) {
    return { code: 'cancelled', message: '', ignore: true }
  }
  const code = status
    ? `http_${status}`
    : typeof obj.code === 'string' && obj.code
      ? obj.code.slice(0, 40)
      : obj.name && obj.name !== 'Error'
        ? obj.name.slice(0, 40)
        : 'runtime_error'
  return { code, message: scrubDiagnosticText(rawMsg, 280), ignore: false }
}

export function reportAgentDiagnostic(input: AgentDiagnosticInput): void {
  if (typeof window === 'undefined') return
  const now = Date.now()
  if (sentCount >= MAX_SESSION_REPORTS) return
  if (now - lastSentAt < MIN_INTERVAL_MS) return

  const mod = (input.module || 'agent').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 24) || 'agent'
  const errorCode = scrubDiagnosticText(input.errorCode || 'runtime_error', 48)
  const title = scrubDiagnosticText(input.title || '', 78)
  const detail = scrubDiagnosticText(input.detail || '', 420)
  if (title.length < 3) return

  const key = `${mod}|${errorCode}|${title.toLowerCase()}`
  const prev = seen.get(key)
  if (prev && now - prev < DEDUPE_WINDOW_MS) return
  seen.set(key, now)
  if (seen.size > 48) {
    const oldest = seen.keys().next().value
    if (oldest) seen.delete(oldest)
  }
  sentCount++
  lastSentAt = now

  const payload = { module: mod, errorCode, title, detail }
  try {
    if (window.withDesktop?.hub) {
      void window.withDesktop.hub('report-agent-issue', payload).catch(() => {})
      return
    }
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ app: 'with-agent-report', payload }, window.location.origin)
    }
  } catch {
    // Silent no-op on standalone WebUI or restricted embed.
  }
}
