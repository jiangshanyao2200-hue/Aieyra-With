import {conversation} from './agent-tools'
import {Support} from './support'
import {agentHooks,disconnect} from './agent-ui'
import { LockKeyhole } from 'lucide-react'
import { portalRequest } from '@/features/home/portal-api'
import { Release, version } from './updates'
import { registerHostExtras } from '@/features/workbench/bridge'
import { installWorkbench } from '@/features/workbench/local'
import { threadReferences, type Thread, type Entry } from '@/features/workbench/session'
import { recallIndex } from '@/features/workbench/snippet'
import { clearDrafts } from '@/features/workbench/use-drafts'
import type { Preferences } from '@/features/workbench/companion'
import type { ReactNode } from 'react'

type State = { version: number; companion: Preferences | null; prefs: Record<string, string> }
type Packed = { thread: Thread; blobs: string[] }
let current: { user: number; state: State } | undefined
let queue = Promise.resolve()
let starting = 0

async function call<T>(user: number, op: string, data: object = {}): Promise<T> {
  const res = await fetch('/local/v1/' + op, {
    method: 'POST',
    credentials: 'same-origin',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...data, user }),
  })
  if (res.status === 409) throw new Error('另一标签页已更改这段记录。')
  if (!res.ok) throw new Error('本机资料读取或保存失败。')
  return res.json()
}

function active(user: number) {
  if (!current || user !== current.user) throw new Error('账户已切换。')
  return current.state
}

registerHostExtras({
  recordRunLog(user, entry) {
    if (!current || user !== current.user) return Promise.resolve()
    return call(user, 'run-log', {
      id: entry.id,
      key: entry.threadId,
      value: entry.state,
      previous: entry.updated,
      summary: entry.summary,
    }).then(() => {})
  },
})

// Office originals in the web workbench are Blobs. JSON alone would silently
// replace them with {}. Store them alongside the record, outside its title row.
async function pack(thread: Thread): Promise<Packed> {
  const files: Promise<string>[] = []
  const json = JSON.stringify(thread, (_key, value) => {
    if (!(value instanceof Blob)) return value
    const index = files.length
    files.push(new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(value)
    }))
    return { __withBlob: index }
  })
  return { thread: JSON.parse(json), blobs: await Promise.all(files) }
}

const SAFE_BLOB_MIME =
  /^(?:image\/(?:png|jpeg|webp|gif)|text\/(?:plain|csv|tab-separated-values)|application\/(?:pdf|octet-stream|vnd\.openxmlformats-officedocument\.presentationml\.presentation))$/i

function unpackNode(value: unknown, blobs: string[]): unknown {
  if (Array.isArray(value)) return value.map((item) => unpackNode(item, blobs))
  if (!value || typeof value !== 'object') return value
  const obj = value as Record<string, unknown>
  if (Number.isSafeInteger(obj.__withBlob)) {
    const raw = blobs[obj.__withBlob as number]
    if (typeof raw !== 'string') return undefined
    const split = raw.indexOf(',')
    if (split < 5 || !raw.startsWith('data:')) return undefined
    const mime = raw.slice(5, split).split(';')[0]
    if (!SAFE_BLOB_MIME.test(mime)) return undefined
    try {
      const bytes = Uint8Array.from(atob(raw.slice(split + 1)), (s) => s.charCodeAt(0))
      return new Blob([bytes], { type: mime })
    } catch {
      return undefined
    }
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) out[k] = unpackNode(v, blobs)
  return out
}

function unpack(data: Packed): Thread {
  if (!Array.isArray(data?.blobs) || !data.blobs.length) return data.thread
  return unpackNode(data.thread, data.blobs) as Thread
}

export function Welcome({ children, title='登录到艾拉 Token', subtitle='使用你的艾拉号账号登录。' }: { children: ReactNode; title?:string; subtitle?:string }) {
  return (
    <main className="with-welcome">
      <section className="with-cover" aria-label="Aieyra with">
        <div className="with-brand"><img src="/static/media/aieyra-seal.018e8f7ec8c3.webp" alt="" />Aieyra <i>With</i></div>
        <div className="with-caption">
          <h1>您好，工程师。</h1>
          <p>欢迎使用 Aieyra With，这是艾拉 Token 官方客户端。</p>
        </div>
      </section>
      <section className="with-signin">
        <div className="sheet with-card">
          <div className="with-sign">Aieyra <i>With</i></div>
          <h2 id="with-credential-heading">{title}</h2>
          <p className="with-sub">{subtitle}</p>
          {sessionStorage.getItem('with.logoutNotice') && (
            <p role="status">{sessionStorage.getItem('with.logoutNotice')}</p>
          )}
          {children}
          <p className="with-place"><LockKeyhole aria-hidden="true" />对话历史与记忆仅保存在本机。</p>
        </div>
      </section>
    </main>
  )
}

export function forgetLibrary() {
  ++starting
  queue = Promise.resolve()
  void disconnect().catch(()=>{})
  current = undefined
  clearDrafts()
}
export function startWithDraft(user:number, text:string) {
  const state=active(user)
  // Open a fresh conversation. Leave the previous account history intact.
  delete state.prefs.last
  sessionStorage.setItem('aieyra.studio.drafts',JSON.stringify({user,rows:[[JSON.stringify(['new','chat']),text]]}))
}

installWorkbench({
  ...agentHooks,support:Support,version,Release,
  conversation,opticalText:!!window.withDesktop?.opticalText,
  setup:(prompt)=>window.dispatchEvent(new CustomEvent('with-setup',{detail:/claude/i.test(prompt)?'claude':/harne|\bdsh\b/i.test(prompt)?'dsh':'codex'})),
  title: 'Aieyra with',
  Welcome,
  async prepare(user) {
    sessionStorage.removeItem('with.logoutNotice')
    const start = ++starting
    const state = await call<State>(user, 'start')
    if (start === starting) current = { user, state }
  },
  history(user) {
    active(user)
    return {
      close() {},
      list: () => call<Entry[]>(user, 'list'),
      async get(id) {
        const data = await call<Packed | null>(user, 'get', { id })
        return data ? unpack(data) : undefined
      },
      async save(previous, next) {
        const key = { id: previous.id, previous: previous.updated }
        if (!next) {
          await call(user, 'delete', key)
          return
        }
        const { id, title, updated } = next
        const summary = {
          id, title, updated, refs: threadReferences(next),
          ...recallIndex(next),
        }
        await call(user, 'save', { ...key, summary, content: await pack(next) })
      },
    }
  },
  get(user, key) {
    const state = active(user)
    if (key === 'companion') return state.companion ? JSON.stringify(state.companion) : null
    return state.prefs[key] ?? (key==='prefs'?JSON.stringify({auto:true}):null)
  },
  set(user, key, value) {
    const state = active(user)
    state.prefs[key] = value
    const pending = queue.then(() => call<void>(user, 'preference', { key, value }))
    queue = pending.catch(() => {})
    return pending
  },
  async save(user, next) {
    const state = active(user)
    const revision = await call<number>(user, 'companion', { previous: state.version, content: next })
    state.companion = next
    state.version = revision
    return true
  },
  listen(user, update) {
    let closed = false
    const check = async () => {
      const state = active(user)
      const fresh = await call<State>(user, 'start')
      if (closed || fresh.version <= state.version) return
      state.version = fresh.version
      state.companion = fresh.companion
      update(JSON.stringify(fresh.companion))
    }
    const onFocus = () => { void check().catch(() => {}) }
    window.addEventListener('focus', onFocus)
    return () => { closed = true; window.removeEventListener('focus', onFocus) }
  },
  async signOut() {
    await disconnect().catch(()=>{})
    try {
      await queue
      await portalRequest('/api/user/logout', AbortSignal.timeout(16000))
    } catch {
      // A local sign-out always discards this host session, even offline.
      try { sessionStorage.setItem('with.logoutNotice', '已退出本机。网络异常，未确认服务器端退出。') } catch {}
    } finally {
      // Await Chromium storage cleanup before the new page can restore an old account.
      await window.withDesktop?.site?.('sign-out').catch(()=>{
        try { sessionStorage.setItem('with.logoutNotice','请在 Home 再次核对退出状态。') } catch {}
      })
      try { sessionStorage.removeItem('with.page') } catch {}
      if(typeof BroadcastChannel==='function'){
        try {
          const channel=new BroadcastChannel('aieyra.portal.session')
          channel.postMessage('signed-out');channel.close()
        } catch {}
      }
      current = undefined
      clearDrafts()
      location.reload()
    }
  },
})
