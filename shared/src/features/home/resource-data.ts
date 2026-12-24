import type { PublicSignal } from '../dashboard/components/overview/signal-data'
import type {
  ConnectionProbe,
  PulseHealth,
} from '../dashboard/components/overview/signal-health'
import type { AieyraHomeMetrics } from './api'

export type ResourceSignal = {
  id: string
  status: string
  priority?: number
  emphasis?: string
}

export function recordedUptime(timestamps: number[], now: number) {
  const valid = timestamps.filter(
    (value) => Number.isSafeInteger(value) && value > 0 && value <= now
  )
  if (!valid.length || !Number.isFinite(now)) return null
  const hours = Math.floor((now - Math.min(...valid)) / 3600)
  return {
    days: Math.floor(hours / 24),
    hours: String(hours % 24).padStart(2, '0'),
  }
}

const millionFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
})
export function millionTokens(legacy: string, exact?: string) {
  if (exact && /^(?:0|[1-9]\d{0,18})$/.test(exact)) {
    const tokens = BigInt(exact)
    const hundredths = (tokens + 5000n) / 10000n
    if (hundredths === 0n && tokens > 0n) return '<0.01'
    const fraction = String(hundredths % 100n)
      .padStart(2, '0')
      .replace(/0+$/, '')
    const whole = (hundredths / 100n).toLocaleString('en-US')
    return fraction ? `${whole}.${fraction}` : whole
  }
  const match =
    /^(0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(\.\d{1,2})?([KMB]?)$/.exec(legacy)
  if (!match) return
  const total =
    Number((match[1] + (match[2] ?? '')).replaceAll(',', '')) *
    ({ K: 1e3, M: 1e6, B: 1e9 }[match[3]] ?? 1)
  if (!Number.isSafeInteger(total)) return
  return total > 0 && total < 5000
    ? '<0.01'
    : millionFormatter.format(total / 1e6)
}

function recentProbe(probe: ConnectionProbe | undefined, now: number) {
  if (
    !probe ||
    !count(probe.recent_checks) ||
    !count(probe.recent_failures) ||
    probe.recent_checks === 0 ||
    probe.recent_checks > 24 ||
    probe.recent_failures > probe.recent_checks ||
    !Array.isArray(probe.attempts) ||
    probe.attempts.length < 1 ||
    probe.attempts.length > 2
  ) {
    return
  }
  const last = probe.attempts.at(-1)
  if (!last || !freshAt(last.checked_at, now, 100) || last.ok !== probe.ok) {
    return
  }
  return { probe, last, passed: probe.recent_checks - probe.recent_failures }
}

export function resourceHealth(
  health: PulseHealth | undefined,
  fresh: boolean,
  loading = false,
  now = 0
) {
  if (fresh && health) {
    const web = recentProbe(health.web_probe, now)
    const api = recentProbe(health.runtime_probe, now)
    const resources = [
      [health.deployment ? null : health.web_ok, '网站连接出现问题', web],
      [health.deployment ? null : health.runtime_ok, 'API 连接出现问题', api],
      [health.disk_ok, '服务器磁盘空间偏低', undefined],
      [health.memory_ok, '服务器内存余量偏低', undefined],
      [health.agent_ok, '服务状态采集暂时中断', undefined],
      [health.traffic_ok, '部分 API 请求出现异常', undefined],
    ] as const
    const issues = resources.filter(([ok]) => ok === false)
    if (issues.length) {
      const [, status, evidence] = issues[0]
      const value = evidence
        ? `近 5 分钟 ${evidence.passed}/${evidence.probe.recent_checks} 次检查通过`
        : undefined
      return {
        id: 'attention',
        category: 'runtime',
        status,
        value,
        priority: 95,
        caption: `${issues.map(([, message]) => message).join('；')}。${value ? `${value}。` : ''}恢复时间尚未确认。`,
      }
    }
    if (health.deployment === true) {
      const checking = health.web_ok === false || health.runtime_ok === false
      return {
        id: 'updating',
        category: 'runtime',
        status: '服务正在受控更新',
        priority: 85,
        value: checking ? '正在复查连接' : undefined,
        caption: '正在切换服务版本，并复查网站和 API 的连通性。',
      }
    }
    if (health.web_ok === true && health.runtime_ok === true) {
      const evidence = [web, api].flatMap((value) => value ?? [])
      const checks = evidence.reduce(
        (sum, value) => sum + value.probe.recent_checks,
        0
      )
      const passed = evidence.reduce((sum, value) => sum + value.passed, 0)
      if (
        evidence.some(
          ({ probe, last }) =>
            last.ok &&
            probe.attempts[0]?.ok === false &&
            now - last.checked_at < 45
        )
      ) {
        return {
          id: 'recovering',
          category: 'runtime',
          status: '重试后已恢复连接',
          priority: 82,
          value:
            evidence.length === 2
              ? `近 5 分钟 ${passed}/${checks} 次检查通过`
              : undefined,
          caption:
            '最新检查确认网站和 API 已恢复连接。这里统计的是连通性检查。',
        }
      }
      const stable = evidence.length === 2 && passed === checks
      const value =
        evidence.length === 2
          ? `近 5 分钟 ${passed}/${checks} 次检查通过`
          : undefined
      return {
        id: 'online',
        category: 'runtime',
        status: stable ? '服务运行稳定' : '网站和 API 都能访问',
        value,
        caption: `最近一次检查确认网站和 API 都能正常访问。${value ? `${value}。` : ''}`,
      }
    }
  }
  return {
    id: 'unconfirmed',
    category: 'runtime',
    status: loading ? '正在获取服务状态' : '最新服务状态暂未确认',
    caption: loading
      ? '正在获取最近一次网站和 API 的访问检查结果。'
      : '暂时无法确认网站和 API 的最新状态。',
  }
}

const number = new Intl.NumberFormat('zh-CN')
const count = (value: number) => Number.isSafeInteger(value) && value >= 0
const freshAt = (at: number | undefined, now: number, ttl: number) =>
  typeof at === 'number' &&
  Number.isFinite(at) &&
  at > 0 &&
  now >= at &&
  now - at < ttl

const shortNumber = new Intl.NumberFormat('zh-CN', {
  notation: 'compact',
  maximumFractionDigits: 1,
})
const qty = (n: number) =>
  n < 10000 ? number.format(n) : shortNumber.format(n)
const week = 7 * 86400

// Service age is independent of recent availability. A present but expired
// or contradictory health record must never be overruled by a usage reading.
export function runtimeLabel(
  usage: AieyraHomeMetrics | undefined,
  usageFresh: boolean,
  data: PublicSignal | undefined,
  serverNow: number
) {
  const neutral = '我们已经运行'
  if (
    !usageFresh ||
    !usage ||
    !data ||
    !Number.isFinite(serverNow) ||
    !usage.measured_at ||
    !Number.isSafeInteger(usage.measured_at) ||
    usage.measured_at <= 0 ||
    usage.measured_at > serverNow + 20 ||
    serverNow - usage.measured_at >= 100
  ) {
    return neutral
  }
  if (
    usage.success_rate !== '--' &&
    !/^100(?:\.0)?%$/.test(usage.success_rate)
  ) {
    return neutral
  }
  const sample = data.service
  if (
    sample &&
    (!freshAt(sample.observed_at, serverNow, 100) ||
      sample.errors !== 0 ||
      !count(sample.requests))
  ) {
    return neutral
  }
  const health = data.pulse?.health
  if (data.pulse) {
    if (
      !health ||
      !freshAt(health.observed_at, serverNow, 100) ||
      resourceHealth(health, true, false, serverNow).id !== 'online'
    ) {
      return neutral
    }
    for (const check of [health.web_probe, health.runtime_probe]) {
      if (
        check &&
        (!recentProbe(check, serverNow) ||
          !check.ok ||
          check.recent_failures !== 0)
      ) {
        return neutral
      }
    }
  } else if (!sample) return neutral
  return '我们已经稳定运行'
}

function formatCount(n: number) {
  return n < 1_000_000 ? number.format(n) : qty(n)
}

function signal(
  id: string,
  lead: string,
  value: string,
  tail = ''
): ResourceSignal {
  return { id, status: lead + value + tail, emphasis: value }
}

export function metricSignals(
  metrics: AieyraHomeMetrics,
  fresh: boolean
): ResourceSignal[] {
  if (!fresh) return []
  const rows: ResourceSignal[] = []
  const requests = metrics.requests
  const rate = metrics.success_rate
  const percent = /^(?:100(?:\.0)?|(?:0|[1-9]\d?)(?:\.\d)?)%$/
  const validRate = percent.test(rate)
  if (requests !== undefined && count(requests) && requests > 0) {
    const active = /^[1-9]\d{0,2}(?:,\d{3})*$/.test(metrics.active_users)
      ? Number(metrics.active_users.replaceAll(',', ''))
      : 0
    const who =
      count(active) && active > 0 && active <= requests
        ? `，${formatCount(active)} 人`
        : ''
    rows.push(
      signal(
        'requests',
        `近 10 分钟${who}完成 `,
        formatCount(requests),
        ' 次调用'
      )
    )
    if (validRate) rows.push(signal('success', '近 10 分钟请求成功率 ', rate))
  } else if (requests === 0 && validRate && Number.parseFloat(rate) === 0) {
    rows.push({
      id: 'no-success',
      status: '近 10 分钟有请求，暂未成功',
      priority: 90,
    })
  }
  if (/^(?:\d{1,6}ms|\d{1,4}(?:\.\d{1,2})?s)$/.test(metrics.first_token)) {
    const delay = metrics.first_token
      .replace('ms', ' 毫秒')
      .replace(/(\d)s$/, '$1 秒')
    rows.push(signal('latency', '近期首字响应约 ', delay))
  }
  if (
    percent.test(metrics.cache_hit_rate) &&
    Number.parseFloat(metrics.cache_hit_rate) > 0
  ) {
    rows.push(signal('cache', '近期输入缓存命中率 ', metrics.cache_hit_rate))
  }
  const input = metrics.input_tokens,
    output = metrics.output_tokens
  if (
    input !== undefined &&
    output !== undefined &&
    count(input) &&
    count(output) &&
    count(input + output) &&
    input + output > 0
  ) {
    const total = input + output
    const text =
      total >= 1e6
        ? `${millionFormatter.format(total / 1e6)}M`
        : number.format(total)
    rows.push(signal('throughput', '近 10 分钟处理 ', text, ' Tokens'))
  }
  return rows
}

export function publicResourceSignals(
  data: PublicSignal | undefined,
  now: number
): ResourceSignal[] {
  if (!data || !Number.isFinite(now) || now <= 0) return []
  const rows: ResourceSignal[] = []
  const users = data.platform?.users
  const community = data.community
  if (
    community &&
    freshAt(community.observed_at, now, 660) &&
    Number.isSafeInteger(community.window_end) &&
    freshAt(community.window_end, now, 2 * 86400) &&
    Number.isSafeInteger(community.window_start) &&
    community.window_start > 0 &&
    community.window_end - community.window_start === week &&
    [community.recent?.requests, community.recent?.engineers].every(count) &&
    community.recent.engineers <= community.recent.requests
  ) {
    const { requests, engineers } = community.recent
    if (requests) {
      rows.push(
        signal(
          'week-requests',
          '近 7 天共完成 ',
          formatCount(requests),
          ' 次调用'
        )
      )
      if (requests >= 7) {
        rows.push(
          signal(
            'daily',
            '近 7 天平均每天调用 ',
            formatCount(Math.round(requests / 7)),
            ' 次'
          )
        )
      }
    }
    if (engineers > 0 && requests > engineers) {
      rows.push(
        signal(
          'per-user',
          '近 7 天人均调用 ',
          formatCount(Math.round(requests / engineers)),
          ' 次'
        )
      )
    }
    const prior = community.previous
    if (
      community.comparable === true &&
      community.window_start - community.previous_start === week &&
      prior &&
      count(prior.requests) &&
      count(prior.engineers) &&
      prior.engineers <= prior.requests &&
      prior.requests !== requests &&
      requests > 0
    ) {
      const diff = requests - prior.requests
      const sign = diff > 0 ? '多' : '少'
      const pct =
        prior.requests === 0 ? 0 : (Math.abs(diff) * 100) / prior.requests
      if (prior.requests >= 100 && pct >= 0.1 && pct <= 999) {
        const change = `${Number(pct.toFixed(1))}%`
        rows.push(
          signal(
            'week-change',
            `近 7 天调用量比前 7 天${diff > 0 ? '增长' : '下降'} `,
            change
          )
        )
      } else {
        rows.push(
          signal(
            'week-change',
            `近 7 天比前 7 天${sign}调用 `,
            formatCount(Math.abs(diff)),
            ' 次'
          )
        )
      }
    }
  }
  if (
    users &&
    freshAt(users.observed_at, now, 120) &&
    [users.total, users.new_week, users.login_week].every(count) &&
    users.new_week <= users.total &&
    users.login_week <= users.total &&
    users.total > 0
  ) {
    rows.push(
      signal('registered', '已有 ', formatCount(users.total), ' 位用户加入艾拉')
    )
    if (users.new_week) {
      rows.push(
        signal(
          'new-users',
          '近 7 天有 ',
          formatCount(users.new_week),
          ' 位新用户加入'
        )
      )
    }
  }
  const edge = data.pulse?.edge_defense
  if (
    edge?.available === true &&
    edge.events_available === true &&
    freshAt(edge.observed_at, now, 100)
  ) {
    if (count(edge.cc_events) && edge.cc_events > 0) {
      rows.push(
        signal(
          'limited',
          '近 5 分钟已限制 ',
          formatCount(edge.cc_events),
          ' 次过量访问'
        )
      )
    }
    if (count(edge.authentication_events) && edge.authentication_events > 0) {
      rows.push(
        signal(
          'auth',
          '近 5 分钟有 ',
          formatCount(edge.authentication_events),
          ' 次验证未通过'
        )
      )
    }
  }
  const probe = recentProbe(data.pulse?.health?.runtime_probe, now)
  if (
    data.pulse?.health?.runtime_ok === true &&
    freshAt(data.pulse?.health?.observed_at, now, 100) &&
    probe?.last.ok &&
    count(probe.last.elapsed_ms) &&
    probe.last.elapsed_ms > 0
  ) {
    rows.push({
      id: 'ping',
      status: `最近一次 API 连通检查用时 ${qty(probe.last.elapsed_ms)} 毫秒`,
    })
  }
  return rows
}

// Alternate live and weekly facts so a quiet minute still has a varied feed.
export function resourceSchedule(
  health: ReturnType<typeof resourceHealth>,
  live: ResourceSignal[],
  trends: ResourceSignal[]
) {
  const rows: ResourceSignal[] = []
  // Put real warnings ahead of every usage story. Never rotate a positive
  // connection message next to a report that no calls succeeded.
  const warnings = [health, ...live].filter((row) => (row.priority ?? 0) >= 80)
  rows.push(...warnings)
  if (!warnings.length && health.id === 'online') {
    if (health.value) rows.push({ id: health.id, status: health.value })
    else rows.push(health)
  }
  for (let i = 0; i < Math.max(live.length, trends.length); i++) {
    if (live[i] && (live[i].priority ?? 0) < 80) rows.push(live[i])
    if (trends[i] && !(warnings.length && trends[i].id === 'ping')) {
      rows.push(trends[i])
    }
  }
  return rows
}
