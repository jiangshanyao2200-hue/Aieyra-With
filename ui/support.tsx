import {
  Cable,
  Download,
  Power,
  ShieldCheck,
  Trash2,
  LoaderCircle,
  Bell,
  BellOff,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { quotaText } from '@/features/home/portal-account-ui'
import { portalRequest } from '@/features/home/portal-api'
import { Dialog } from '@/features/workbench/dialog'

import './support.css'

const tools = {
  codex: ['Codex', 'Responses'],
  claude: ['Claude Code', 'Anthropic Messages'],
  dsh: ['DeepSeek Harness', 'Chat Completions'],
}
type Tool = keyof typeof tools
type Balance = {
  quota: number
  quota_per_unit: number
  usd_exchange_rate: number
}
export type ClientInfo = {
  installed?: boolean
  connected?: boolean
  node?: boolean
  secured?: boolean
  model?: string
  url?: string
  error?: string
  cancelled?: boolean
}
function Connection({ tool, user }: { tool: Tool; user: number }) {
  const [info, set] = useState<ClientInfo>({})
  const [url, address] = useState('https://api.aieyra.cn')
  const [model, choose] = useState('')
  const [wait, work] = useState('')
  const [line, notify] = useState('')
  const key = useRef<HTMLInputElement>(null)
  const alive = useRef(true)
  const call = async (action: string) => {
    if (wait || !window.withDesktop?.connection) return
    work(action)
    notify('')
    const secret = action === 'save' ? key.current?.value.trim() : undefined
    if (key.current) key.current.value = ''
    try {
      const reply = await window.withDesktop.connection({
        tool,
        user,
        action,
        url,
        model: model.trim(),
        key: secret,
      })
      if (!alive.current) return
      if (reply?.cancelled) return notify('已取消，配置保持原样。')
      if (!reply || reply.error)
        return notify(reply?.error || '没有收到桌面回执。')
      set(reply)
      address(reply.url || 'https://api.aieyra.cn')
      choose(reply.model || '')
      if (action === 'launch')
        notify('启动请求已交给本机，实际连通请以工具窗口为准。')
      if (action === 'save')
        notify('连接已加密保存。启动后在工具里验证模型可用性。')
      if (action === 'install') notify('安装完成。请核对连接，再启动工具。')
    } catch {
      if (alive.current) notify('操作未完成，请重试。')
    } finally {
      if (alive.current) work('')
    }
  }
  useEffect(() => {
    alive.current = true
    void call('status')
    return () => {
      alive.current = false
    }
  }, [tool, user])
  if (!window.withDesktop?.connection)
    return (
      <p>
        当前为浏览器界面。要帮你接入本机应用，请在桌面端再告诉我一次。密钥请不要发在聊天里。
      </p>
    )
  return (
    <>
      <div className='ey-client-row'>
        <div>
          <b>{tools[tool][0]}</b>
          <small>
            {wait
              ? '正在处理…'
              : info.installed
                ? '已检测到工具'
                : info.node
                  ? '可安装到独立目录'
                  : '请先安装 Node.js 和 npm'}
          </small>
        </div>
        {!info.installed && (
          <button
            type='button'
            className='plain'
            disabled={!!wait || !info.node}
            onClick={() => void call('install')}
          >
            <Download />
            安装
          </button>
        )}
      </div>
      <form
        autoComplete='off'
        className='provider-form'
        onSubmit={(e) => {
          e.preventDefault()
          void call('save')
        }}
      >
        <label>
          服务地址 · {tools[tool][1]}
          <input
            required
            type='url'
            maxLength={256}
            placeholder='https://api.aieyra.cn'
            value={url}
            disabled={!!wait}
            onChange={(e) => {
              address(e.target.value)
              if (key.current) key.current.value = ''
            }}
          />
        </label>
        <label>
          模型 ID
          <input
            required
            maxLength={128}
            value={model}
            placeholder='填写密钥所在分组支持的模型名'
            disabled={!!wait}
            onChange={(e) => choose(e.target.value)}
          />
        </label>
        <label>
          API Key
          <input
            ref={key}
            required
            type='password'
            maxLength={1024}
            autoComplete='new-password'
            disabled={!!wait}
            placeholder={
              info.connected
                ? '已加密保存，修改时重新填写'
                : '仅在此处填写，切勿粘贴进对话'
            }
          />
        </label>
        <small>
          <ShieldCheck />
          独立配置，不改现有全局设置。密钥用系统加密保存，启动时传给选中的程序及其子进程。启动后的工具需单独关闭。
        </small>
        {tool === 'dsh' && (
          <small>打开网页后，选择 Aieyra 提供方和你的模型。</small>
        )}
        {line && <p role='status'>{line}</p>}
        <div className='sheet-foot'>
          {info.connected && (
            <button
              className='plain'
              type='button'
              disabled={!!wait}
              onClick={() => void call('forget')}
            >
              <Trash2 />
              移除连接
            </button>
          )}
          <button
            className='plain'
            type='submit'
            disabled={!!wait || !info.secured}
          >
            <Cable />
            保存连接
          </button>
          <button
            className='primary'
            type='button'
            disabled={
              !!wait ||
              !info.installed ||
              !info.connected ||
              url !== info.url ||
              model !== info.model
            }
            onClick={() => void call('launch')}
          >
            {wait ? <LoaderCircle /> : <Power />}启动
          </button>
        </div>
      </form>
    </>
  )
}
type Props = { user: number; busy: boolean; empty: boolean; usage: () => void }
export function Support({ user, busy, empty, usage }: Props) {
  const [tool, set] = useState<Tool>()
  const [notice, say] = useState('')
  const pref = 'with.usage.' + user
  const [enabled, toggle] = useState(() => localStorage.getItem(pref) !== 'off')
  const [active, open] = useState(false)
  const last = useRef(0)
  useEffect(() => {
    toggle(localStorage.getItem(pref) !== 'off')
    last.current = 0
    say('')
  }, [pref])
  useEffect(() => {
    const ready = () =>
      open(
        document.querySelector('.with-client')?.getAttribute('data-page') ===
          'desk' && !document.hidden
      )
    const el = document.querySelector('.with-client')
    const watch = new MutationObserver(ready)
    if (el)
      watch.observe(el, { attributes: true, attributeFilter: ['data-page'] })
    ready()
    const handle = (e: Event) => {
      const k = (e as CustomEvent).detail
      if (Object.hasOwn(tools, k)) set(k)
    }
    window.addEventListener('with-setup', handle)
    document.addEventListener('visibilitychange', ready)
    return () => {
      watch.disconnect()
      window.removeEventListener('with-setup', handle)
      document.removeEventListener('visibilitychange', ready)
    }
  }, [user])
  useEffect(() => {
    if (!active || !enabled) return
    const ctrl = new AbortController()
    const refresh = async () => {
      if (
        document.hidden ||
        ctrl.signal.aborted ||
        Date.now() - last.current < 14 * 60000
      )
        return
      try {
        const [b, t] = await Promise.all([
          portalRequest<Balance>('/api/user/workbench-balance', ctrl.signal, {
            user,
          }),
          portalRequest<Balance & { requests: number; cost: number }>(
            '/api/user/workbench-account',
            ctrl.signal,
            { user, body: { period: 'today', model: '' } }
          ),
        ])
        if (
          !ctrl.signal.aborted &&
          [
            b.quota,
            b.quota_per_unit,
            b.usd_exchange_rate,
            t.requests,
            t.cost,
          ].every(Number.isFinite) &&
          b.quota_per_unit > 0
        ) {
          last.current = Date.now()
          say(
            (b.quota <= 0
              ? '额度用完啦，先看看用量吧。'
              : '今天已请求 ' +
                t.requests +
                ' 次，消费 ' +
                quotaText(t.cost, b, 2) +
                '。') +
              '余额 ' +
              quotaText(b.quota, b, 2) +
              ' · ' +
              new Date().toLocaleTimeString('zh-CN', {
                hour: '2-digit',
                minute: '2-digit',
              })
          )
        }
      } catch {
        if (!ctrl.signal.aborted) say('')
      }
    }
    const timer = setTimeout(() => void refresh(), 1500)
    const interval = setInterval(() => void refresh(), 15 * 60000)
    return () => {
      ctrl.abort()
      clearTimeout(timer)
      clearInterval(interval)
    }
  }, [active, enabled, user])
  return (
    <>
      {empty && !busy && (
        <div className='ey-start'>
          {enabled && notice ? (
            <button type='button' className='ey-brief' onClick={usage}>
              {notice}
            </button>
          ) : (
            <span className='ey-brief'>我在呢，今天想一起做点什么？</span>
          )}
          <button
            type='button'
            className='ey-brief'
            aria-pressed={enabled}
            aria-label={enabled ? '关闭额度小报' : '开启额度小报'}
            title={enabled ? '关闭额度小报' : '开启额度小报'}
            onClick={() => {
              localStorage.setItem(pref, enabled ? 'off' : 'on')
              last.current = 0
              toggle(!enabled)
              say('')
            }}
          >
            {enabled ? <Bell /> : <BellOff />}
          </button>
        </div>
      )}
      {tool && (
        <Dialog title={'接入 ' + tools[tool][0]} close={() => set(undefined)}>
          <div className='ey-connections'>
            <p>
              我来检查本机环境，已有的全局配置会保留。请在这里填密钥，不用发到聊天里。
            </p>
            <Connection user={user} tool={tool} key={`${user}-${tool}`} />
          </div>
        </Dialog>
      )}
    </>
  )
}
