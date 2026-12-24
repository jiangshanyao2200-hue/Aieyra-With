import { containsCredential } from './intents'
import type { Thread, Turn } from './session'

export const memoryPaused = (q: string) =>
  /只在本次|临时对话|(?:不(?:用|要|引用|参考)|别用)(?:本次|我的|共同|长期)?记忆|不(?:用|要)记住|别记住|不要保存|别保存/.test(
    q
  )
export const sensitive = (s: string) =>
  containsCredential(s) ||
  /身份证|密码|验证码|住址|银行卡|秘钥|密钥|私钥|支付口令|电话|手机号|护照|信用卡|凭证|[a-z0-9._%+-]{1,100}@[a-z0-9.-]+\.[a-z]{2,}|\d{10,}|https?:\/\/|api[_ -]?key|access[_ -]?token|bearer /iu.test(
    s
  )
export type Excerpt = { at: number; question: string; answer: string }
function excerpt(a?: Turn): Excerpt | undefined {
  if (
    !a ||
    a.kind !== 'chat' ||
    a.local ||
    a.extension ||
    a.recallAllowed === false ||
    a.model?.external ||
    memoryPaused(a.prompt) ||
    a.incomplete ||
    a.items?.length ||
    a.documentName ||
    a.source ||
    a.searched ||
    a.prompt.length > 200 ||
    !a.content ||
    a.content.length > 2000 ||
    sensitive(a.prompt + a.content) ||
    /只在|临时|保密|不参考记忆|本次不用记忆|不用记住|不要引用记忆|不记|别记|忘掉|忘记|不要记|记住|隐私|秘密|别保存|不要保存/.test(
      a.prompt
    )
  ) {
    return
  }
  return {
    at: a.at,
    question: a.prompt.slice(0, 125),
    answer: a.content
      .replaceAll(/\[\[(?:bubble|report)\]\]/g, ' ')
      .slice(0, 165),
  }
}

export function recallSnippet(t: Thread) {
  return excerpt(t.turns.at(-1))
}

// Consent is captured on each turn. A later opt-in cannot expose earlier turns.
export function recallIndex(t: Thread) {
  if (!t.recentAllowed) return {}
  const excerpts: Excerpt[] = []
  const fingerprints = new Set<string>()
  for (
    let i = t.turns.length - 1;
    i >= Math.max(0, t.turns.length - 64) && excerpts.length < 6;
    i--
  ) {
    const turn = t.turns[i]
    if (turn.recallAllowed !== true) continue
    const e = excerpt(turn)
    if (!e) continue
    const key = e.question.toLowerCase().replaceAll(/\s+/g, '')
    if (fingerprints.has(key)) continue
    fingerprints.add(key)
    excerpts.push(e)
  }
  return excerpts.length ? { excerpts } : {}
}
