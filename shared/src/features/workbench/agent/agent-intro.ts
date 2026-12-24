import { containsCredential } from '../intents'
import type { Progress } from '../progress'
import { peekJsonString } from './intent-loop'

function safe(text: unknown) {
  if (typeof text !== 'string') return ''
  const value = text.trim()
  if (
    !/[\p{L}\p{N}]/u.test(value) ||
    /^(?:null|undefined|true|false|json)$/i.test(value) ||
    value.length > 480 ||
    containsCredential(value) ||
    /^\s*[[{]|"action"\s*:/iu.test(value) ||
    // oxlint-disable-next-line no-control-regex -- Reject unsafe control characters in untrusted input.
    /(?:[\x00-\x08\x0b\x0c\x0e-\x1f\u202a-\u202e\u2066-\u2069]|\x60{3}|<\/?(?:think|analysis|tool_call|reasoning)\b|\[\[(?:title|web_search):?)/iu.test(
      value
    )
  ) {
    return ''
  }
  return value
}

// Stream either a leading JSON say/commentary field or natural prose placed
// before the JSON action block. Never search code, tool arguments or reasoning.
export function streamIntro(task: Progress, raw: string) {
  const trimmed = raw.trimStart()
  if (!trimmed) return
  const start = trimmed.replace(/^\x60{3}json\s*/i, '')
  const first = /^\{\s*"(say|commentary)"\s*:\s*"/u.exec(start)
  if (first) {
    const text = safe(peekJsonString(start.slice(0, 1600), first[1]))
    if (text) task.setLead(text)
    return
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('```')) return
  const prose = trimmed.split(/(?:\x60{3}|\{)/u, 1)[0]
  if (prose.trim().length < 4) return
  const text = safe(prose)
  if (text) task.setLead(text)
}

export function extractLiveCommentary(raw: string) {
  const start = raw.trimStart().replace(/^\x60{3}json\s*/i, '')
  const first = /^\{\s*"(say|commentary)"\s*:\s*"/u.exec(start)
  if (first) return safe(peekJsonString(start.slice(0, 1600), first[1]))
  if (!start.startsWith('{') && !start.startsWith('```')) {
    const prose = raw.trimStart().split(/(?:\x60{3}|\{)/u, 1)[0]
    if (prose.trim().length >= 4) return safe(prose)
  }
  return ''
}

export function opening(raw: string) {
  const prefix = raw.trimStart().split(/(?:\x60{3}|\{)/u, 1)[0]
  return prefix !== raw.trimStart() ? safe(prefix) : ''
}

export async function showIntro(task: Progress, text: unknown, signal: AbortSignal) {
  signal.throwIfAborted()
  const lead = safe(text)
  task.setLead(lead)
  if (!lead) return false
  // Let React commit the actual model text before a native dialog or file
  // operation. Background windows must not wait for a throttled animation frame.
  if (typeof document !== 'undefined' && !document.hidden) {
    await new Promise<void>((resolve) => {
      let frame = 0
      const done = () => {
        cancelAnimationFrame(frame)
        document.removeEventListener('visibilitychange', done)
        signal.removeEventListener('abort', done)
        resolve()
      }
      signal.addEventListener('abort', done, { once: true })
      document.addEventListener('visibilitychange', done, { once: true })
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(done)
      })
    })
  }
  signal.throwIfAborted()
  return true
}
