import { estimate, tokens, userText, type Message } from '../session'
import { containsCredential } from '../intents'

function compactObservationPreview(raw: string): string {
  const head = raw.slice(0, 220).replaceAll(/\s+/g, ' ').trim()
  return `[已微压缩旧工具输出 · 原 ${raw.length.toLocaleString()} 字符 · 摘要：${head}${raw.length > 220 ? '…' : ''}；如需原文可重新定位读取]`
}

function preserveLatestObservation(raw: string): string {
  if (raw.length <= 2800) return raw
  return `${raw.slice(0, 1250)}\n…（最新工具输出已节选，原 ${raw.length.toLocaleString()} 字符）…\n${raw.slice(-1250)}`
}

// Keep earlier wire messages byte-identical during normal flow so KV prefix
// cache stays hot. Only micro-compact old bulky tool outputs past a safe high
// watermark, and preserve recent rounds + errors + diffs + latest observation.
export class TaskContext {
  private sent: Message[] = []
  private lastAction = ''
  private observations: string[] = []
  private fileEvidence: string[] = []
  private actionLog: string[] = []
  private readonly initialMessages?: Message[]
  readonly limit: number
  constructor(readonly instructions: string, budget: number, initialMessages?: Message[]) {
    this.initialMessages = initialMessages?.length ? initialMessages : undefined
    this.limit = Math.min(1000000, budget) - 80
    const baseTokens = this.initialMessages
      ? tokens(this.initialMessages) + estimate(instructions)
      : estimate(instructions)
    if (baseTokens > this.limit - 256) {
      throw new Error('项目请求超过上下文预算，请缩短任务或调大预算。')
    }
  }
  observe(value: unknown) {
    const raw = typeof value === 'string' ? value : JSON.stringify(value)
    const info = containsCredential(raw) ? '结果疑似含凭据，内容已省略。' : raw
    this.observations.push(info)
    this.fileEvidence.push(info)
    if (this.fileEvidence.length > 40) this.fileEvidence.splice(0, this.fileEvidence.length - 40)
  }
  answered(text: string) {
    const safe = containsCredential(text) ? '上一步的动作内容已省略。' : text
    this.lastAction = safe
    const summary = safe.replaceAll(/\s+/g, ' ').slice(0, 180)
    if (summary) {
      this.actionLog.push(summary)
      if (this.actionLog.length > 16) this.actionLog.splice(0, this.actionLog.length - 16)
    }
  }
  next(instruction = '') {
    const facts = [...this.observations]
    if (instruction) facts.push(instruction)
    const update = facts.join('\n')
    if (!this.sent.length) {
      if (this.initialMessages?.length) {
        const cloned = this.initialMessages.map((m, i) =>
          i === 0 ? { ...m, content: `${this.instructions  }\n\n${  m.content}` } : { ...m }
        )
        if (update) {
          const tail = cloned.at(-1)
          if (tail) tail.content += `\n${update}`
        }
        this.sent = cloned
      } else {
        this.sent = [userText(this.instructions + (update ? '\n' + update : ''))]
      }
    } else {
      if (!this.lastAction) throw new Error('上次动作未完成，无法继续。')
      this.sent = [...this.sent, { role: 'assistant', content: this.lastAction }, userText(update || '返回下一步动作。')]
    }
    this.lastAction = ''
    this.observations = []
    if (tokens(this.sent) > this.limit) {
      this.microCompact(true)
    }
    if (tokens(this.sent) > this.limit) throw new Error('任务已达上下文预算，进度已保留。')
    return this.sent
  }
  get usedTokens() {
    return (
      tokens(this.sent) +
      estimate(this.lastAction) +
      this.observations.reduce((n, s) => n + estimate(s), 0) +
      35
    )
  }
  get needsMicroCompact() {
    return this.usedTokens > this.limit * 0.65
  }
  get needsSummary() {
    return this.usedTokens > this.limit * 0.82
  }
  // L1 zero-LLM micro-compaction: fold bulky non-error/non-diff tool outputs
  // older than the latest 4 assistant+user rounds while keeping sent[0] intact.
  microCompact(force = false): { compacted: number; savedChars: number } {
    if (!force && !this.needsMicroCompact) return { compacted: 0, savedChars: 0 }
    const keepTail = 8 // preserve the latest 4 assistant+user turns verbatim
    const cutoff = this.sent.length - keepTail
    if (cutoff <= 2) return { compacted: 0, savedChars: 0 }
    let compacted = 0
    let savedChars = 0
    const nextSent = this.sent.map((msg, i) => {
      if (i < 2 || i >= cutoff || msg.role !== 'user') return msg
      if (msg.content.length < 1400 || msg.content.startsWith('[已微压缩旧工具输出')) return msg
      // Never fold error diagnostics or edit diff records needed for bug fixing.
      if (/"error"\s*:|"diff"\s*:|"verification"\s*:/.test(msg.content)) return msg
      const folded = compactObservationPreview(msg.content)
      if (folded.length >= msg.content.length) return msg
      compacted++
      savedChars += msg.content.length - folded.length
      return { ...msg, content: folded }
    })
    if (compacted > 0) this.sent = nextSent
    return { compacted, savedChars }
  }
  get evidence() {
    return [
      this.actionLog.length ? `近期动作：\n${  this.actionLog.join('\n')}` : '',
      `工具回执：\n${  this.fileEvidence.join('\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n')
  }
  resume(summary: string, status: object, role: string) {
    const latest = this.observations.at(-1)
    this.sent = []
    this.lastAction = ''
    this.observations = []
    this.fileEvidence = []
    this.actionLog = []
    this.observe(role)
    this.observe({ summary, state: status })
    if (latest) this.observe(`上次结果 ${  preserveLatestObservation(latest)}`)
  }
}
