// Only the user's current composer input can open these panels. Never evaluate
// model output, pasted attachments or stored history as commands.
export type Period = 'today' | 'yesterday' | 'week' | 'month' | 'all'
export function periodFor(text: string): Period {
  if (/昨天|昨日|yesterday/i.test(text)) return 'yesterday'
  if (/本周|这周|this week/i.test(text)) return 'week'
  if (/本月|这个月|这月|this month/i.test(text)) return 'month'
  if (/累计|所有时间|历史总|全部|all time/i.test(text)) return 'all'
  return 'today'
}
export const containsCredential = (s: string) => {
  if (!s) return false
  if (
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/u.test(s) ||
    /(?:^|[^a-z0-9])(?:sk-[a-z0-9_-]{14,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})(?=$|[^a-z0-9])/iu.test(s)
  ) {
    return true
  }
  // Catch explicit key/password/redeem assignments without false-positiving on code identifiers like `passwordHash` or `password_reset`.
  if (
    /(?:(?:兑换码|卡密|充值码|密码|访问令牌)\s*(?:是|为|[:：=])?\s*[\w-]{6,}|\b(?:api[\s_-]*key|password|bearer)\b(?:\s*[:：=]\s*|\s+(?:是|为)\s+|\s+Bearer\s+)["']?[\w./+-]{6,})/iu.test(
      s
    )
  ) {
    return true
  }
  // Bare 32-hex redeem codes in short user inputs (avoid false positives on MD5/hashes inside code files or logs).
  const trimmed = s.trim()
  if (
    trimmed.length <= 120 &&
    !trimmed.includes('\n') &&
    /(?:^|[^a-z0-9])[a-f0-9]{32}(?=$|[^a-z0-9])/iu.test(trimmed) &&
    !/(?:md5|sha\d*|etag|hash|commit|uuid|checksum|digest)/iu.test(trimmed)
  ) {
    return true
  }
  return false
}
export function localIntent(input: string) {
  const t = input.trim()
  if (containsCredential(t)) return 'private'
  if (/兑换|充值|redeem/iu.test(t)) return
  if (t.length > 150 || t.includes('\n')) return
  if (
    /^\/(?:usage|account)\b|(?:查|看|剩|我|本|今日|今天|昨天|还有|多少|这周|账户|账号|自己).{0,22}(?:余额|用量|消耗|费用|请求数|消费|调用次数|额度|账号情况|账户情况|账户信息|账号信息|账户状态|账号状态|用掉的\s*tokens?|tokens?\s*(?:使用|余量|剩余|消耗|还剩|花了|用了))|(?:用了|用掉|消耗).{0,8}tokens?|^(?:用量|余额|额度|查账|账户|账号|账户情况|账号情况|消费记录|请求数)|(?:my|current|today.s?) (?:balance|usage|account|quota)/iu.test(
      t
    )
  ) {
    return 'usage'
  }
}

// A comparison or a coding request belongs to the conversation. Only handle
// explicit, single-client setup requests locally.
export function setupIntent(input: string) {
  const t = input.trim()
  if (
    !t ||
    t.length >= 140 ||
    t.includes('\n') ||
    containsCredential(t) ||
    !/配置|接入|安装|设置|绑定|更换|接上|帮我装|管理|连接|接到/.test(t) ||
    /参考|原理|比较|区别|为什么|怎么|如何|不要|无需|不用|别|不想|不需要|示例|借鉴|文档|教程|思路|模仿|开发|设计|实现|写个|写一|编写|代码|流程图|面板|功能|优点|优势|取长补短|融合|优化|改造|网页|页面|脚本|卸载|移植|兼容性|报错/.test(
      t
    )
  ) {
    return
  }
  const targets = [/claude/i, /codex/i, /deepseek.{0,4}harne|\bdsh\b/i].filter(
    (r) => r.test(t)
  )
  if (targets.length === 1) return 'client'
  if (!targets.length && /api.?key|自定义模型/i.test(t)) return 'provider'
}
