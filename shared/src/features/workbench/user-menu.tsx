import {
  Cable,
  LogOut,
  ShieldCheck,
  Heart,
  ChevronRight,
  ChartNoAxesColumn,
  Menu,
  RefreshCw,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { quotaText } from '../home/portal-account-ui'
import { portalRequest } from '../home/portal-api'
import { Face, type Speaker } from './answer'

type Balance = {
  quota: number
  quota_per_unit: number
  usd_exchange_rate: number
}

function MenuBalance({ user }: { user: number }) {
  const [amount, setAmount] = useState('')
  const [retry, again] = useState(0)
  const [error, failed] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    const { signal } = ctrl
    void portalRequest<Balance>('/api/user/workbench-balance', signal, { user })
      .then((value) => {
        if (signal.aborted) return
        if (
          !value ||
          ![value.quota, value.quota_per_unit, value.usd_exchange_rate].every(
            Number.isFinite
          )
        ) {
          throw new Error()
        }
        setAmount(quotaText(value.quota, value, 2))
      })
      .catch(() => {
        if (!signal.aborted) failed(true)
      })
    return () => ctrl.abort()
  }, [user, retry])
  return (
    <div className="menu-balance">
      <div aria-live="polite">
        <small>可用余额</small>
        <strong>{error ? '暂时无法读取' : amount || '…'}</strong>
      </div>
      <button
        type="button"
        className="icon"
        aria-label="刷新余额"
        disabled={!error && !amount}
        onClick={() => {
          setAmount('')
          failed(false)
          again((x) => x + 1)
        }}
      >
        <RefreshCw />
      </button>
    </div>
  )
}

export function UserMenu({
  user,
  person,
  usage,
  custom,
  companion,
  privacy,
  signOut,
  busy,
}: {
  user: number
  person: Speaker
  usage: () => void
  custom: () => void
  companion: () => void
  privacy: () => void
  signOut?: () => void
  busy: boolean
}) {
  const [open, show] = useState(false)
  const [rendered, setRendered] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (open) {
      setRendered(true)
      return
    }
    if (!rendered) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setRendered(false)
      return
    }
    const timer = window.setTimeout(() => setRendered(false), 145)
    return () => window.clearTimeout(timer)
  }, [open, rendered])

  const visible = open || rendered
  const closing = !open && rendered

  useEffect(() => {
    if (!open) return
    const ctrl = new AbortController()
    const dismiss = (event: Event) => {
      if (
        event.target instanceof Node &&
        !host.current?.contains(event.target)
      ) {
        show(false)
      }
    }
    document.addEventListener('pointerdown', dismiss, { capture: true, signal: ctrl.signal })
    document.addEventListener('focusin', dismiss, { signal: ctrl.signal })
    window.addEventListener('blur', () => show(false), { signal: ctrl.signal })
    document.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopImmediatePropagation()
          show(false)
          trigger.current?.focus()
        }
      },
      { capture: true, signal: ctrl.signal }
    )
    const mq = matchMedia('(max-width: 800px)')
    mq.addEventListener('change', () => show(false), { signal: ctrl.signal })
    return () => ctrl.abort()
  }, [open])
  return (
    <div className="user-menu" ref={host}>
      <button
        type="button"
        ref={trigger}
        className="identity"
        aria-label="用户菜单"
        aria-expanded={open}
        aria-controls={visible ? 'user-options' : undefined}
        onClick={() => show((v) => !v)}
      >
        <Face person={person} />
        <span dir="auto">{person.name || '我'}</span>
        <Menu />
      </button>
      {visible && (
        <div
          id="user-options"
          className="user-options"
          data-state={closing ? 'closing' : 'open'}
          role="group"
          aria-label="我的账户"
        >
          <MenuBalance user={user} />
          <button
            type="button"
            className="account-trigger"
            onClick={() => {
              show(false)
              trigger.current?.focus()
              companion()
            }}
          >
            <Heart />
            <span>角色与记忆</span>
            <ChevronRight />
          </button>
          <button
            type="button"
            className="account-trigger"
            onClick={() => {
              show(false)
              trigger.current?.focus()
              usage()
            }}
          >
            <ChartNoAxesColumn />
            <span>工作台用量</span>
            <ChevronRight />
          </button>
          <button
            type="button"
            className="account-trigger"
            disabled={busy}
            onClick={() => {
              show(false)
              trigger.current?.focus()
              custom()
            }}
          >
            <Cable />
            <span>自定义模型</span>
            <ChevronRight />
          </button>
          {signOut && <button type="button" className="account-trigger with-sign-out" onClick={()=>{
            show(false)
            signOut()
          }}><LogOut/><span>退出登录</span></button>}
          <hr className="menu-divider"/><button type="button" className="account-trigger" onClick={()=>{show(false);trigger.current?.focus();privacy()}}>
            <ShieldCheck/><span>隐私</span><ChevronRight/>
          </button>
        </div>
      )}
    </div>
  )
}
