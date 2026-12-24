import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowUp,
  Check,
  ChevronRight,
  ChevronUp,
  History,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { version as appVersion, type UpdateState } from './updates'
import './update-hub.css'

const sealMark = '/static/media/aieyra-seal.018e8f7ec8c3.webp'

export type LinkedFeedback = {
  id: string
  title: string
  category: 'feature' | 'bug' | 'polish' | string
  authorName: string
  status: string
  votesCount: number
  source?: 'user' | 'agent' | string
  createdAt: number
}

export type RoadmapIssue = {
  id: string
  title: string
  summary: string
  status: 'in_progress' | 'planned' | 'shipped'
  targetVersion: string
  shippedVersion: string
  gitCommit: string
  priority: number
  progress?: number
  createdAt: number
  updatedAt: number
  adoptedFeedback: LinkedFeedback[]
}

export type FeedbackItem = {
  id: string
  userId: number
  authorName: string
  category: 'feature' | 'bug' | 'polish'
  title: string
  content: string
  appVersion: string
  module: string
  status: 'open' | 'adopted' | 'in_progress' | 'shipped' | 'declined'
  issueId: string
  issueTitle?: string
  agentReply: string
  votesCount: number
  votedByMe: boolean
  mine: boolean
  source?: 'user' | 'agent' | string
  occurrences?: number
  createdAt: number
  updatedAt: number
}

export type ReleaseRecord = {
  version: string
  serial: number
  gitCommit: string
  gitTag: string
  note: string
  deltaBytes: number
  publishedAt: number
  issueIds: string[]
}

export type ChannelMeta = {
  version: string
  base: string
  serial: number
  rollout: number
  note: string
  blockCount: number
  totalCompressedBytes: number
}

export type HubOverview = {
  ok: boolean
  stale?: boolean
  revision?: number
  cooldownSeconds?: number
  authRequired?: boolean
  offline?: boolean
  error?: string
  channel?: ChannelMeta | null
  latestRelease?: ReleaseRecord | null
  releases?: ReleaseRecord[]
  issues?: RoadmapIssue[]
  feedback?: FeedbackItem[]
}

function fmtRelative(ts: number) {
  if (!ts) return ''
  const diff = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h`
  const days = Math.floor(hrs / 24)
  if (days < 30) return `${days}d`
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}`
}

function initials(name: string) {
  const s = (name || '?').trim()
  if (!s) return '?'
  return Array.from(s)[0].toUpperCase()
}

function statusPhrase(s: UpdateState, latestVer?: string) {
  if (s.phase === 'auth_required') return '登录后检查更新'
  if (s.phase === 'applying') return '正在热重载…'
  if (s.phase === 'starting') return '正在应用更新…'
  if (s.phase === 'checking') return '正在检查更新…'
  if (s.phase === 'downloading') return `拉取变更 ${s.percent || 0}%`
  if (s.phase === 'invalid') return '校验未通过'
  if (s.phase === 'storage') return '目录不可写'
  if (s.phase === 'restored') return '已恢复稳定版本'
  if (s.next) return `${s.next} 已就绪`
  if (s.phase === 'base') return '需更新基础安装包'
  if (s.phase === 'offline') return '离线'
  if (s.phase === 'current' || s.phase === 'waiting') return '已是最新'
  if (s.phase === 'unavailable') {
    if (latestVer && latestVer !== appVersion) return `最新 ${latestVer}`
    return '已是最新'
  }
  return latestVer && latestVer !== (s.version || appVersion) ? `最新 ${latestVer}` : '已是最新'
}

function issueProgress(it: RoadmapIssue) {
  if (typeof it.progress === 'number' && it.progress > 0) {
    return Math.max(6, Math.min(99, Math.round(it.progress)))
  }
  return it.status === 'in_progress' ? 62 : 16
}

function stageIndex(progress: number) {
  if (progress >= 85) return 2
  if (progress >= 25) return 1
  return 0
}

export function UpdateHub({
  user,
  login,
  active,
}: {
  user?: number
  login: () => void
  active: boolean
}) {
  const desktop = window.withDesktop
  const updateApi = desktop?.update
  const hubApi = desktop?.hub

  const [upd, setUpd] = useState<UpdateState>({
    phase: updateApi ? 'idle' : 'unavailable',
    automatic: !!updateApi,
  })
  const [togglingAuto, setTogglingAuto] = useState(false)
  const [applying, setApplying] = useState(false)
  const [autoApplyDismissed, setAutoApplyDismissed] = useState(false)
  const [autoApplySec, setAutoApplySec] = useState(0)
  const [historyOpen, setHistoryOpen] = useState(false)

  const [hub, setHub] = useState<HubOverview | null>(null)
  const [loadingHub, setLoadingHub] = useState(false)
  const [selectedIssueId, setSelectedIssueId] = useState('')
  const [flashId, setFlashId] = useState('')
  const [popId, setPopId] = useState('')

  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendErr, setSendErr] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({})

  const chatEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const actionSeq = useRef(0)
  const flashTimer = useRef<number>(0)
  const popTimer = useRef<number>(0)
  const prevFeedbackLen = useRef(0)
  const updBusy = ['checking', 'downloading', 'starting', 'applying'].includes(upd.phase) || applying

  const callUpdate = useCallback(
    async (action: 'status' | 'check' | 'enable' | 'disable' | 'restart' | 'apply') => {
      if (!updateApi) return
      const isUser = action !== 'status'
      const seq = isUser ? ++actionSeq.current : actionSeq.current
      if (action === 'enable' || action === 'disable') setTogglingAuto(true)
      if (action === 'apply' || action === 'restart') setApplying(true)
      try {
        const res = await updateApi(action)
        if (res && seq === actionSeq.current) setUpd(res)
        if ((action === 'apply' || action === 'restart') && res?.phase === 'restored') {
          setApplying(false)
        }
      } catch {
        if (seq === actionSeq.current) setUpd({ phase: 'unavailable', automatic: false })
        setApplying(false)
      } finally {
        if (action === 'enable' || action === 'disable') setTogglingAuto(false)
      }
    },
    [updateApi]
  )

  const refreshHub = useCallback(async () => {
    if (!hubApi || !user) return
    setLoadingHub(true)
    try {
      const res = (await hubApi('overview')) as HubOverview
      setHub(res)
      if (typeof res?.cooldownSeconds === 'number' && res.cooldownSeconds > 0) {
        setCooldown((prev) => Math.max(prev, res.cooldownSeconds || 0))
      }
    } catch {
      setHub({ ok: false, offline: true, error: '连接更新服务失败' })
    } finally {
      setLoadingHub(false)
    }
  }, [hubApi, user])

  useEffect(() => {
    if (!active || !updateApi) return
    void callUpdate('status')
    const timer = window.setInterval(
      () => {
        if (!document.hidden) void callUpdate('status')
      },
      updBusy ? 420 : 5000
    )
    return () => {
      window.clearInterval(timer)
      actionSeq.current++
    }
  }, [active, updateApi, updBusy, callUpdate])

  useEffect(() => {
    if (active && user) {
      void refreshHub()
      const poll = window.setInterval(() => {
        if (!document.hidden) void refreshHub()
      }, 20000)
      return () => window.clearInterval(poll)
    } else if (!user) {
      setHub(null)
    }
  }, [active, user, refreshHub])

  useEffect(() => {
    if (cooldown <= 0) return
    const id = window.setInterval(() => {
      setCooldown((s) => (s <= 1 ? 0 : s - 1))
    }, 1000)
    return () => window.clearInterval(id)
  }, [cooldown > 0])

  useEffect(() => {
    if (!active || !updateApi || !upd.next || applying || autoApplyDismissed || draft.trim().length > 0) {
      setAutoApplySec(0)
      return
    }
    setAutoApplySec(2)
    const tick = window.setInterval(() => {
      setAutoApplySec((s) => {
        if (s <= 1) {
          window.clearInterval(tick)
          void callUpdate('apply')
          return 0
        }
        return s - 1
      })
    }, 1000)
    return () => window.clearInterval(tick)
  }, [active, updateApi, upd.next, applying, autoApplyDismissed, draft, callUpdate])

  const feedbacks = useMemo(() => hub?.feedback || [], [hub])
  useEffect(() => {
    if (feedbacks.length > prevFeedbackLen.current) {
      chatEndRef.current?.scrollIntoView({ behavior: prevFeedbackLen.current === 0 ? 'auto' : 'smooth' })
    }
    prevFeedbackLen.current = feedbacks.length
  }, [feedbacks.length])

  useEffect(
    () => () => {
      window.clearTimeout(flashTimer.current)
      window.clearTimeout(popTimer.current)
    },
    []
  )

  const { activeTasks, shippedIssues } = useMemo(() => {
    const list = hub?.issues || []
    const inProg = list.filter((x) => x.status === 'in_progress')
    const planned = list.filter((x) => x.status === 'planned')
    const shipped = list.filter((x) => x.status === 'shipped')
    return {
      activeTasks: [...inProg, ...planned],
      shippedIssues: shipped,
    }
  }, [hub])

  const focusedTask = useMemo(() => {
    if (!activeTasks.length) return null
    return activeTasks.find((t) => t.id === selectedIssueId) || activeTasks[0]
  }, [activeTasks, selectedIssueId])

  const focusNode = useCallback(
    (id: string) => {
      if (activeTasks.some((t) => t.id === id)) {
        setSelectedIssueId(id)
      }
      setFlashId('')
      requestAnimationFrame(() => {
        setFlashId(id)
        window.clearTimeout(flashTimer.current)
        flashTimer.current = window.setTimeout(() => setFlashId(''), 1800)
        const el = document.querySelector(`[data-hub-id="${CSS.escape(id)}"]`)
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
    },
    [activeTasks]
  )

  function adjustInputHeight(el: HTMLTextAreaElement) {
    el.style.height = '20px'
    el.style.height = `${Math.min(88, Math.max(20, el.scrollHeight))}px`
  }

  async function handleSend(e?: React.FormEvent) {
    e?.preventDefault()
    if (!hubApi || sending || cooldown > 0) return
    const text = draft.trim()
    if (text.length < 2) {
      setSendErr('至少输入 2 个字')
      return
    }
    setSending(true)
    setSendErr('')
    try {
      const res = (await hubApi('submit-feedback', {
        message: text,
        module: 'updates',
      })) as {
        ok?: boolean
        error?: string
        retryAfterSec?: number
        cooldownSeconds?: number
        feedback?: FeedbackItem
      }
      if (!res?.ok) {
        if (typeof res?.retryAfterSec === 'number' && res.retryAfterSec > 0) {
          setCooldown(res.retryAfterSec)
        }
        setSendErr(res?.error || '发送失败')
        return
      }
      setDraft('')
      if (inputRef.current) inputRef.current.style.height = '20px'
      setCooldown(typeof res.cooldownSeconds === 'number' ? res.cooldownSeconds : 60)
      if (res.feedback) {
        const created = res.feedback
        setHub((prev) => {
          if (!prev) return prev
          const cur = prev.feedback || []
          if (cur.some((x) => x.id === created.id)) return prev
          return { ...prev, feedback: [...cur, created] }
        })
      } else {
        void refreshHub()
      }
    } catch {
      setSendErr('网络异常')
    } finally {
      setSending(false)
    }
  }

  async function handleVote(id: string) {
    if (!hubApi || busyIds[id]) return
    setBusyIds((m) => ({ ...m, [id]: true }))
    setPopId(id)
    window.clearTimeout(popTimer.current)
    popTimer.current = window.setTimeout(() => setPopId(''), 340)
    try {
      const res = (await hubApi('vote-feedback', { id })) as {
        ok?: boolean
        voted?: boolean
        votesCount?: number
      }
      if (res?.ok) {
        setHub((prev) => {
          if (!prev?.feedback) return prev
          return {
            ...prev,
            feedback: prev.feedback.map((item) =>
              item.id === id
                ? {
                    ...item,
                    votedByMe: Boolean(res.voted),
                    votesCount: typeof res.votesCount === 'number' ? res.votesCount : item.votesCount,
                  }
                : item
            ),
          }
        })
      }
    } finally {
      setBusyIds((m) => ({ ...m, [id]: false }))
    }
  }

  async function handleDelete(id: string) {
    if (!hubApi || busyIds[id]) return
    setBusyIds((m) => ({ ...m, [id]: true }))
    try {
      const res = (await hubApi('delete-feedback', { id })) as { ok?: boolean }
      if (res?.ok) {
        setHub((prev) =>
          prev?.feedback ? { ...prev, feedback: prev.feedback.filter((x) => x.id !== id) } : prev
        )
      }
    } finally {
      setBusyIds((m) => ({ ...m, [id]: false }))
    }
  }

  if (!user) {
    return (
      <main className="with-hub-guest" aria-label="更新中心未登录">
        <div className="with-hub-monolith">
          <img src={sealMark} alt="" className="with-hub-seal" draggable="false" />
          <h2>登录 Aieyra 开始使用</h2>
          <p>登录后开放增量更新、开发进度与反馈聊天室</p>
          <button type="button" className="with-hub-primary" onClick={login}>
            登录
            <ArrowUp />
          </button>
        </div>
      </main>
    )
  }

  const updActive = Boolean(updateApi && upd.phase !== 'unavailable')
  const latestRel = hub?.latestRelease
  const releases = hub?.releases || []
  const displayVersion = upd.version || appVersion
  const latestVersion = hub?.channel?.version || latestRel?.version
  const showShimmer = loadingHub || upd.phase === 'checking' || upd.phase === 'starting' || upd.phase === 'applying'
  const showProgress = upd.phase === 'downloading'
  const hasHistory = releases.length > 0 || shippedIssues.length > 0

  const focusedPct = focusedTask ? issueProgress(focusedTask) : 0
  const activeStage = stageIndex(focusedPct)

  return (
    <main className="with-hub" aria-label="更新中心">
      <div className="with-hub-inner">
        {/* === TOP VERSION RULER (Frameless, single whisper-thin bottom hairline) === */}
        <header className="with-hub-hero">
          <div className="with-hub-hero-left">
            <span className="with-hub-ver">{displayVersion}</span>
            <span className="with-hub-divider" aria-hidden="true" />
            <span className={`with-hub-phrase ${upd.next ? 'ready' : ''}`} role="status">
              {(upd.phase === 'current' || upd.phase === 'idle') && !upd.next && <Check />}
              {statusPhrase(upd, latestVersion)}
            </span>
            {hasHistory && (
              <button
                type="button"
                className={`with-hub-history-btn ${historyOpen ? 'open' : ''}`}
                onClick={() => setHistoryOpen((v) => !v)}
                aria-expanded={historyOpen}
              >
                <History />
                <span>{latestRel?.gitCommit ? `${latestRel.gitCommit.slice(0, 7)} · 历史` : '历史更新'}</span>
              </button>
            )}
          </div>

          <div className="with-hub-hero-right">
            {updActive && (
              <label className="with-hub-toggle" title="后台自动拉取变更并热重载">
                <input
                  type="checkbox"
                  role="switch"
                  disabled={togglingAuto}
                  checked={upd.automatic}
                  onChange={(e) => void callUpdate(e.target.checked ? 'enable' : 'disable')}
                />
                <span>自动</span>
              </label>
            )}
            <button
              type="button"
              className="with-hub-subtle"
              disabled={loadingHub || updBusy}
              onClick={() => {
                setAutoApplyDismissed(false)
                void refreshHub()
                if (updActive) void callUpdate('check')
              }}
            >
              <RefreshCw className={loadingHub || updBusy ? 'with-spinning' : ''} />
              <span>{updBusy ? '同步中' : '检查更新'}</span>
            </button>
            {updActive && upd.next && !applying && (
              <button type="button" className="with-hub-primary" onClick={() => void callUpdate('apply')}>
                <RotateCcw />
                <span>{upd.hotReloadable ? '立即热重载' : `更新 ${upd.next}`}</span>
              </button>
            )}
          </div>

          {(showProgress || showShimmer) && (
            <div className={`with-hub-beam ${showShimmer && !showProgress ? 'indeterminate' : ''}`} aria-label="同步进度">
              <i style={showProgress ? { width: `${Math.max(4, Math.min(100, upd.percent || 0))}%` } : undefined} />
            </div>
          )}
        </header>

        {/* Auto hot-reload ready ribbon */}
        {updActive && upd.next && !applying && (
          <div className="with-hub-hotbar" role="status">
            <span className="with-hub-hotbar-dot" aria-hidden="true" />
            <span className="with-hub-hotbar-text">
              新版本 <b>{upd.next}</b> 增量文件已就绪
              {autoApplySec > 0 ? `，${autoApplySec} 秒后平滑热重载` : ''}
            </span>
            <div className="with-hub-hotbar-act">
              <button type="button" className="with-hub-primary compact" onClick={() => void callUpdate('apply')}>
                立即热重载
              </button>
              {autoApplySec > 0 && (
                <button
                  type="button"
                  className="with-hub-ghost-sm"
                  onClick={() => {
                    setAutoApplyDismissed(true)
                    setAutoApplySec(0)
                  }}
                >
                  稍后
                </button>
              )}
            </div>
          </div>
        )}

        {/* Collapsible History Accordion */}
        <div className="with-hub-drawer" data-open={historyOpen && hasHistory ? 'true' : 'false'}>
          <div className="with-hub-drawer-inner">
            <section className="with-hub-history" aria-label="历史更新">
              <div className="with-hub-history-head">
                <span>历史更新</span>
                <button type="button" aria-label="收起" onClick={() => setHistoryOpen(false)}>
                  <X />
                </button>
              </div>
              <div className="with-hub-history-rows">
                {releases.map((r) => (
                  <div key={r.version} className="with-hub-history-row">
                    <span className="v">{r.version}</span>
                    {r.gitCommit && <code>{r.gitCommit.slice(0, 7)}</code>}
                    <span className="n">{r.note}</span>
                    <time>{fmtRelative(r.publishedAt)}</time>
                  </div>
                ))}
                {shippedIssues.map((it) => (
                  <div key={it.id} className="with-hub-history-row shipped">
                    <span className="v">{it.shippedVersion || '已完成'}</span>
                    <span className="n">{it.title}</span>
                    <time>{fmtRelative(it.updatedAt)}</time>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>

        {hub && (!hub.ok || hub.stale) && (
          <div className="with-hub-errbar" role="alert">
            <span>{hub.error || '暂时无法同步'}</span>
            <button type="button" onClick={() => (hub.authRequired ? login() : void refreshHub())}>
              {hub.authRequired ? '登录' : '重试'}
            </button>
          </div>
        )}

        {/* === FRAMELESS EDITORIAL SPLIT: LEFT ACTIVE WORK + RIGHT FEEDBACK ROOM === */}
        <div className="with-hub-stage">
          {/* LEFT: 正在做 & 多任务详情切换（零多余边框） */}
          <section className="with-hub-focus" aria-label="正在开发">
            {loadingHub && !hub ? (
              <div className="with-hub-detail skeleton">
                <div className="with-hub-eyebrow">
                  <span className="with-hub-beacon" aria-hidden="true" />
                  <span>正在做</span>
                </div>
                <div className="with-hub-skel-line w60" />
                <div className="with-hub-skel-line w90" />
                <div className="with-hub-skel-bar" />
              </div>
            ) : focusedTask ? (
              <article
                key={focusedTask.id}
                data-hub-id={focusedTask.id}
                className={`with-hub-detail ${flashId === focusedTask.id ? 'with-hub-flash' : ''}`}
              >
                <div className="with-hub-eyebrow">
                  <span className={`with-hub-beacon ${focusedTask.status === 'planned' ? 'planned' : ''}`} aria-hidden="true" />
                  <span>{focusedTask.status === 'planned' ? '即将开始' : '正在做'}</span>
                  {focusedTask.targetVersion && <code className="with-hub-ver-tag">v{focusedTask.targetVersion}</code>}
                </div>

                <h2 className="with-hub-title">{focusedTask.title}</h2>
                {focusedTask.summary && <p className="with-hub-desc">{focusedTask.summary}</p>}

                {/* Tactile Living Progress Ribbon — floating directly on obsidian */}
                <div className="with-hub-meter" aria-label={`开发进度 ${focusedPct}%`}>
                  <div className="with-hub-meter-top">
                    <span className="with-hub-meter-label">开发进度</span>
                    <span className="with-hub-meter-num">
                      {focusedPct}
                      <em>%</em>
                    </span>
                  </div>
                  <div className="with-hub-rail">
                    <div
                      className="with-hub-fill"
                      style={{ '--pct': `${focusedPct}%` } as CSSProperties}
                    />
                  </div>
                  <div className="with-hub-milestones" aria-hidden="true">
                    {(['设计构思', '代码实现', '验收集成'] as const).map((label, idx) => (
                      <span key={label} className={idx <= activeStage ? (idx === activeStage ? 'cur' : 'done') : ''}>
                        {label}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Adopted Feedbacks folded into this work item */}
                {focusedTask.adoptedFeedback.length > 0 && (
                  <div className="with-hub-adopted">
                    <span className="with-hub-sub-label">已纳入本次更新</span>
                    <div className="with-hub-adopted-list">
                      {focusedTask.adoptedFeedback.map((fb) => (
                        <button
                          key={fb.id}
                          type="button"
                          className="with-hub-adopted-chip"
                          onClick={() => focusNode(fb.id)}
                        >
                          {fb.source === 'agent' && <Sparkles className="with-hub-chip-ic" />}
                          <span>{fb.title}</span>
                          {fb.votesCount > 1 && <em>{fb.votesCount}</em>}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </article>
            ) : (
              <div className="with-hub-detail empty">
                <div className="with-hub-eyebrow">
                  <span className="with-hub-beacon planned" aria-hidden="true" />
                  <span>正在做</span>
                </div>
                <p className="with-hub-desc">
                  {hub && !hub.ok
                    ? '暂未连接到更新服务，网络恢复后会自动同步当前开发进度。'
                    : '当前版本已完成全部计划，欢迎在右侧直接留下想法或问题。'}
                </p>
              </div>
            )}

            {/* Multi-task switcher: visible cleanly whenever 2+ items are active/planned */}
            {activeTasks.length > 1 && (
              <div className="with-hub-queue" aria-label="全部进行中与计划任务">
                <div className="with-hub-queue-head">
                  <span className="with-hub-sub-label">开发队列</span>
                  <small>{activeTasks.length} 项</small>
                </div>
                <div className="with-hub-queue-list">
                  {activeTasks.map((task) => {
                    const selected = focusedTask?.id === task.id
                    const pct = issueProgress(task)
                    return (
                      <button
                        key={task.id}
                        type="button"
                        data-hub-id={task.id}
                        className={`with-hub-queue-row ${selected ? 'active' : ''}`}
                        aria-current={selected ? 'true' : undefined}
                        onClick={() => setSelectedIssueId(task.id)}
                      >
                        <i className={`dot ${task.status}`} aria-hidden="true" />
                        <span className="name">{task.title}</span>
                        <span className="pct">{task.status === 'planned' ? '计划' : `${pct}%`}</span>
                        <ChevronRight className="arr" aria-hidden="true" />
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </section>

          {/* RIGHT: 反馈聊天室（零外框、零多余描边、严格居中对齐底栏） */}
          <section className="with-hub-chat" aria-label="反馈聊天室">
            <div className="with-hub-chat-head">
              <div className="with-hub-eyebrow">
                <span className="with-hub-live-dot" aria-hidden="true" />
                <span>反馈</span>
              </div>
              <span className="with-hub-chat-count">{feedbacks.length} 条</span>
            </div>

            <div className="with-hub-chat-stream" role="log" aria-live="polite">
              {loadingHub && !hub && <div className="with-hub-quiet">同步消息中…</div>}
              {!loadingHub && feedbacks.length === 0 && (
                <div className="with-hub-quiet">有任何建议或遇到的问题，直接发一句就好。</div>
              )}

              {feedbacks.map((fb, idx) => {
                const isAgent = fb.source === 'agent'
                const body = (fb.content || fb.title || '').trim()
                return (
                  <article
                    key={fb.id}
                    data-hub-id={fb.id}
                    style={{ '--i': Math.min(idx, 10) } as CSSProperties}
                    className={`with-hub-msg ${fb.mine ? 'mine' : ''} ${isAgent ? 'agent' : ''} ${flashId === fb.id ? 'with-hub-flash' : ''}`}
                  >
                    <div className="with-hub-avatar" aria-hidden="true">
                      {isAgent ? <Sparkles /> : initials(fb.authorName)}
                    </div>
                    <div className="with-hub-msg-col">
                      <div className="with-hub-msg-meta">
                        <span className="with-hub-msg-author">{isAgent ? 'Eyra 捕获' : fb.authorName}</span>
                        <time>{fmtRelative(fb.createdAt)}</time>
                        {fb.issueId && (
                          <button
                            type="button"
                            className="with-hub-msg-adopted"
                            onClick={() => focusNode(fb.issueId)}
                          >
                            <i />
                            <span>{fb.status === 'shipped' ? '已上线' : '已纳入'}</span>
                          </button>
                        )}
                        <div className="with-hub-msg-actions">
                          <button
                            type="button"
                            className={`with-hub-echo ${fb.votedByMe ? 'voted' : ''} ${popId === fb.id ? 'pop' : ''}`}
                            disabled={Boolean(busyIds[fb.id])}
                            onClick={() => void handleVote(fb.id)}
                            aria-label={`同求 ${fb.votesCount}`}
                            title="同求"
                          >
                            <ChevronUp />
                            <span>{fb.votesCount}</span>
                          </button>
                          {fb.mine && fb.status === 'open' && (
                            <button
                              type="button"
                              className="with-hub-del"
                              disabled={Boolean(busyIds[fb.id])}
                              onClick={() => void handleDelete(fb.id)}
                              title="撤回"
                              aria-label="撤回"
                            >
                              <Trash2 />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="with-hub-bubble">{body}</div>

                      {fb.agentReply && (
                        <div className="with-hub-reply">
                          <span>Eyra</span>
                          <p>{fb.agentReply}</p>
                        </div>
                      )}
                    </div>
                  </article>
                )
              })}
              <div ref={chatEndRef} />
            </div>

            {/* Single unified obsidian composer dock (aligned baseline + 60s anti-spam cooldown) */}
            <form className="with-hub-dock" onSubmit={(e) => void handleSend(e)}>
              <div className={`with-hub-dock-box ${cooldown > 0 ? 'cooling' : ''}`}>
                <textarea
                  ref={inputRef}
                  rows={1}
                  maxLength={1200}
                  placeholder={cooldown > 0 ? `冷却中，${cooldown} 秒后可继续发言…` : '提个建议，或直接说遇到的问题…'}
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value)
                    if (sendErr) setSendErr('')
                    adjustInputHeight(e.target)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      if (cooldown <= 0 && draft.trim().length >= 2) void handleSend()
                    }
                  }}
                  disabled={sending}
                />
                <button
                  type="submit"
                  className={`with-hub-send ${cooldown > 0 ? 'cooling' : ''}`}
                  disabled={sending || cooldown > 0 || draft.trim().length < 2}
                  aria-label={cooldown > 0 ? `${cooldown} 秒后可发送` : '发送反馈'}
                  title={cooldown > 0 ? `每人每分钟限发 1 条（剩余 ${cooldown}s）` : '发送 (Enter)'}
                >
                  {cooldown > 0 ? <em>{cooldown}s</em> : <ArrowUp />}
                </button>
              </div>
              {sendErr && <div className="with-hub-dock-err">{sendErr}</div>}
            </form>
          </section>
        </div>
      </div>
    </main>
  )
}
