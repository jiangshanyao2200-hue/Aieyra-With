import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { LogOut, Cable, ChartNoAxesColumn, Heart, ShieldCheck, RefreshCw, FolderOpen, HardDrive, RotateCcw } from 'lucide-react'
import { UserMenu as WebMenu } from '@/features/workbench/user-menu'
import { Face } from '@/features/workbench/answer'
import { Dialog } from '@/features/workbench/dialog'
import { portalRequest } from '@/features/home/portal-api'
import { quotaText } from '@/features/home/portal-account-ui'
import { showWorkbench } from './titlebar'
import { useAnimatedOpen } from './use-animated-open'

type Props = ComponentProps<typeof WebMenu>
type Balance = { quota:number; quota_per_unit:number; usd_exchange_rate:number }
type StorageState = {
  portable: boolean
  dataRoot: string
  defaultDataRoot: string
  custom: boolean
  bytes: number
  lastError?: string
}

function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB'
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function StorageMigrationDialog({ close }: { close: () => void }) {
  const api = window.withDesktop?.storage
  const [info, setInfo] = useState<StorageState>()
  const [working, setWorking] = useState(false)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => {
    if (!api) return
    let alive = true
    void api('info')
      .then((res) => {
        if (!alive || !res) return
        setInfo({
          portable: Boolean(res.portable),
          dataRoot: res.dataRoot || '',
          defaultDataRoot: res.defaultDataRoot || '',
          custom: Boolean(res.custom),
          bytes: Number(res.bytes) || 0,
        })
        if (res.lastError) setErr(res.lastError)
      })
      .catch(() => {
        if (alive) setErr('无法读取当前数据目录信息。')
      })
    return () => { alive = false }
  }, [api])

  const triggerMigrate = async (kind: 'migrate' | 'reset') => {
    if (!api || working) return
    setWorking(true)
    setErr('')
    setNote('')
    try {
      const res = await api(kind)
      if (res?.cancelled) {
        setWorking(false)
        return
      }
      if (res?.error) {
        setErr(res.error)
        setWorking(false)
        return
      }
      if (res?.migrating) {
        setNote('正在安全迁移数据与缓存并重启应用…')
      }
    } catch {
      setErr('迁移启动失败，原数据未受影响。')
      setWorking(false)
    }
  }

  return (
    <Dialog title="数据与缓存位置" close={working ? () => {} : close}>
      <div className="with-storage-sheet">
        <div className="with-storage-card">
          <div className="with-storage-meta">
            <span>{info?.custom ? '已迁移目录' : '随安装目录'}</span>
            <b>{info ? formatStorageBytes(info.bytes) : '计算中…'}</b>
          </div>
          <code className="with-storage-path" title={info?.dataRoot || ''}>
            {info?.dataRoot || '正在读取路径…'}
          </code>
          <p className="with-storage-hint">
            所有画布、对话、登录缓存与更新文件均集中保存在此目录。迁移后会自动重启，后续所有数据与缓存将持续写入新目录。
          </p>
        </div>
        {err && <p className="with-storage-error" role="alert">{err}</p>}
        {note && <p className="with-storage-note" role="status">{note}</p>}
        <div className="with-storage-actions">
          <button
            type="button"
            className="primary"
            disabled={working || !info?.portable}
            onClick={() => void triggerMigrate('migrate')}
          >
            <HardDrive />
            {working ? '迁移中…' : '迁移到其他目录'}
          </button>
          <button
            type="button"
            className="plain"
            disabled={working || !info?.dataRoot}
            onClick={() => void api?.('open')}
          >
            <FolderOpen />
            打开目录
          </button>
          {info?.portable && info.custom && (
            <button
              type="button"
              className="plain"
              disabled={working}
              onClick={() => void triggerMigrate('reset')}
            >
              <RotateCcw />
              迁回安装目录
            </button>
          )}
        </div>
      </div>
    </Dialog>
  )
}

function DesktopAccount({user,person,companion,usage,custom,privacy,signOut,busy}: Props) {
  const [open,show] = useState(false)
  const { rendered, closing } = useAnimatedOpen(open, 145)
  const [storageOpen,setStorageOpen] = useState(false)
  const [amount,balance] = useState('')
  const [retry,refresh] = useState(0)
  const account = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const hide = () => show(false)
  const dismiss = () => { show(false); trigger.current?.focus({preventScroll:true}) }
  const run = (action:()=>void) => {
    dismiss()
    showWorkbench()
    action()
  }
  useEffect(()=>{ show(false) },[user])
  useEffect(()=>{
    if (!open) return
    const scope=new AbortController()
    const opts={signal:scope.signal}
    const away=(e:Event)=>{
      if (e.target instanceof Node && !account.current?.contains(e.target)) hide()
    }
    document.addEventListener('pointerdown',away,{...opts,capture:true})
    document.addEventListener('focusin',away,opts)
    window.addEventListener('wheel',away,{...opts,capture:true,passive:true})
    window.addEventListener('blur',hide,opts)
    document.addEventListener('keydown',e=>{
      if (e.key==='Escape') {e.preventDefault();e.stopImmediatePropagation();dismiss()}
      else if (['ArrowDown','ArrowUp','Home','End'].includes(e.key) && account.current?.contains(document.activeElement)) {
        e.preventDefault()
        const buttons=[...account.current.querySelectorAll<HTMLButtonElement>('.with-popover button:not(:disabled)')]
        const current=buttons.findIndex(b=>b===document.activeElement)
        const n=buttons.length
        const next=e.key==='Home'?0:e.key==='End'?n-1:e.key==='ArrowDown'?(current+1)%n:(current<0?n-1:(current+n-1)%n)
        buttons[next]?.focus()
      }
    },{...opts,capture:true})
    return ()=>scope.abort()
  },[open])
  useEffect(()=>{
    if (!open) return
    const ctrl=new AbortController()
    void portalRequest<Balance>('/api/user/workbench-balance',ctrl.signal,{user}).then(v=>{
      if (![v.quota,v.quota_per_unit,v.usd_exchange_rate].every(Number.isFinite)) throw Error()
      if (!ctrl.signal.aborted) balance(quotaText(v.quota,v,2))
    }).catch(()=>{if (!ctrl.signal.aborted) balance('暂不可用')})
    return ()=>ctrl.abort()
  },[user,open,retry])
  return <div className="with-identity" ref={account}>
    <button ref={trigger} type="button" className="with-profile" aria-label="用户菜单"
      aria-controls={rendered?'with-options':undefined} aria-expanded={open}
      onClick={()=>show(v=>!v)}
      onKeyDown={e=>{
        if (!open && (e.key==='ArrowDown'||e.key==='ArrowUp')) {
          e.preventDefault()
          show(true)
          requestAnimationFrame(() => {
            if (!account.current?.isConnected) return
            account.current.querySelector<HTMLButtonElement>('.with-popover button:not(:disabled)')?.focus()
          })
        }
      }}>
      <Face key={person.avatar} person={person}/>
    </button>
    {rendered && <section id="with-options" className="with-popover" data-state={closing?'closing':'open'} role="group" aria-label="我的账户">
      <div className="with-summary">
        <Face key={person.avatar} person={person}/>
        <div><strong dir="auto">{person.name || '我'}</strong><span aria-live="polite">余额　{amount || '加载中…'}</span></div>
        <button type="button" title="刷新余额" aria-label="刷新余额" disabled={!amount} onClick={()=>{balance('');refresh(x=>x+1)}}><RefreshCw/></button>
      </div>
      <button type="button" onClick={()=>run(companion)}><Heart/>角色与记忆</button>
      <button type="button" onClick={()=>run(usage)}><ChartNoAxesColumn/>工作台用量</button>
      <button type="button" disabled={busy} onClick={()=>run(custom)}><Cable/>自定义模型</button>
      {signOut&&<button type="button" className="with-sign-out" onClick={()=>{hide();signOut()}}><LogOut/>退出登录</button>}
      <hr/>
      {window.withDesktop?.storage && (
        <button type="button" disabled={busy} onClick={()=>{dismiss();setStorageOpen(true)}}>
          <HardDrive/>数据与缓存迁移
        </button>
      )}
      <button type="button" onClick={()=>run(privacy)}><ShieldCheck/>隐私</button>
    </section>}
    {storageOpen && createPortal(<StorageMigrationDialog close={()=>setStorageOpen(false)}/>, document.querySelector('.studio') || document.body)}
  </div>
}

export function UserMenu(props: Props) {
  const slot = document.getElementById('with-account')
  if (!slot) return <WebMenu {...props}/>
  return createPortal(<DesktopAccount key={props.user} {...props}/>,slot)
}
