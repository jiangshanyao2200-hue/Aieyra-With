import { ArrowDown, ChevronDown, CircleGauge, Menu, PanelLeft, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { portalRequest, PortalError } from '../home/portal-api'
import { Answer } from './answer'
import { drawingIntent } from './art'
import { Atmosphere } from './atmosphere'
import { attachment, reference, type Attachment } from './attachments'
import './companion.css'
import { companionPrefix, companionSettings, windowed, type Help, type Preferences } from './companion'
import type { Revision } from './edition'
import { fileContext, imageEdge } from './file-context'
import { generate } from './generate'
import type { Period } from './intents'
import { local as installed } from './local'
import { nextAsset, packPictures, put, spoken } from './materials'
import { ModelButtons } from './model-buttons'
import { usePhone } from './phone'
import { Progress } from './progress'
import { disconnect, type ProviderPoolState } from './provider'
import { emptyPoolState, poolModels } from './provider-pool'
import './refinement.css'
import {
  applyTitleAndNotice,
  buildCommitPayload,
  buildExecutionPayload,
  classifyRunIntent,
  compactConversation,
  evaluatePreFlight,
  formatEditionDelivery,
  prepareRenderSpec,
  type Panel,
} from './run-flow'
import {
  canSearch,
  compression,
  effortOptions,
  estimate,
  modelID,
  modelsFor,
  recentWindow,
  selection,
  tokens,
  usable,
  type Catalog,
  type Entry,
  type Kind,
  type Model,
  type Turn,
} from './session'
import { pruneRemovedThread } from './thread-groups'
import { readTitle } from './thread-title'
import { useDrafts } from './use-drafts'
import { useJournal } from './use-journal'
import { StatusShortcut, WorkStatus } from './work-status'
import { WorkbenchComposer } from './workbench-composer'
import { WorkbenchDialogs } from './workbench-dialogs'
import { WorkbenchSidebar } from './workbench-sidebar'

const errorText = (error: unknown) => (error instanceof Error ? error.message : '加载失败，请稍后重试。')
const historyBatch = 24

function useCompanionPrefs(user: number) {
  const prefsKey = `aieyra.studio.${user}.companion`
  const [prefs, setPrefs] = useState(() => {
    try {
      return companionSettings(installed ? installed.get(user, 'companion') : localStorage.getItem(prefsKey))
    } catch {
      return companionSettings(null)
    }
  })
  const prefsValue = useRef(prefs)
  useEffect(() => {
    function apply(raw: string | null) {
      const value = companionSettings(raw)
      prefsValue.current = value
      setPrefs(value)
    }
    if (installed) return installed.listen(user, apply)
    function update(e: StorageEvent) {
      if (e.key === prefsKey || e.key === null) apply(e.newValue)
    }
    window.addEventListener('storage', update)
    return () => window.removeEventListener('storage', update)
  }, [prefsKey, user])
  const savePrefs = useCallback(
    async (next: Preferences) => {
      try {
        if (prefs !== prefsValue.current) return false
        const encoded = JSON.stringify(next)
        const parsed = companionSettings(encoded)
        if (installed) {
          if (!(await installed.save(user, parsed))) return false
        } else localStorage.setItem(prefsKey, encoded)
        prefsValue.current = parsed
        setPrefs(parsed)
        return true
      } catch {
        return false
      }
    },
    [prefs, prefsKey, user]
  )
  return { prefs, prefsValue, savePrefs }
}

function useModelCatalog(user: number, epoch: number, expire: () => void) {
  const [catalog, setCatalog] = useState<Catalog>({})
  const [loading, load] = useState(true)
  const [catalogError, setCatalogError] = useState('')
  const fetched = useRef(0)
  useEffect(() => {
    const ctrl = new AbortController()
    load(true)
    void portalRequest<Catalog>('/api/user/workbench-models', ctrl.signal, { user })
      .then((result) => {
        if (!ctrl.signal.aborted) {
          setCatalog(result)
          fetched.current = Date.now()
          setCatalogError('')
        }
      })
      .catch((e) => {
        if (ctrl.signal.aborted) return
        if (e instanceof PortalError && e.status === 401) expire()
        else setCatalogError('模型列表读取失败，请刷新列表。')
      })
      .finally(() => {
        if (!ctrl.signal.aborted) load(false)
      })
    return () => ctrl.abort()
  }, [epoch, user, expire])
  return { catalog, loading, catalogError, fetched }
}

export function Workbench({ user, expire }: { user: number; expire: () => void }) {
  const { settings, change, thread, history, read, ready, select, commit, removeEntry, warning, persistent, syncing, refresh: sync } =
    useJournal(user)
  const [account, setAccount] = useState({ name: '我', avatar: '' })
  const { prefs, prefsValue, savePrefs } = useCompanionPrefs(user)
  const role = prefs.roles[prefs.active]
  const [hint, assist] = useState<Help>()
  const [initial, remember] = useState<Partial<Record<Kind, Model>>>({})
  const [epoch, refresh] = useState(0)
  const { catalog, loading, catalogError, fetched } = useModelCatalog(user, epoch, expire)
  const kind = 'chat' as const
  const [panel, show] = useState<Panel>()
  const [deleteTarget, setDeleteTarget] = useState<Entry>()
  const [consent, confirmSend] = useState<{ hosts: string; send: () => void; planning?: boolean }>()
  const [period, setPeriod] = useState<Period>('today')
  const [stage, setStage] = useState<Progress>()
  const [partial, setPartial] = useState('')
  const [prompt, pending] = useState('')
  const onTask = stage?.thread.id === thread.id
  const { draft, type: editDraft, move, hasDraft, restoreEmpty, migrate, id: draftKey } = useDrafts(user, thread, kind, stage?.thread.id)
  const type = useCallback(
    (text: string, target?: Kind) => {
      if (stage && onTask) stage.touched = true
      editDraft(text, target)
    },
    [stage, onTask, editDraft]
  )
  const [finished, notify] = useState<{ id: string; message: string }>()
  const [changing, switching] = useState(false)
  const currentThread = useRef(thread.id)
  useLayoutEffect(() => {
    currentThread.current = thread.id
  }, [thread.id])
  useEffect(() => {
    if (!stage) return
    const before = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [stage])
  const [focusGroup, setFocusGroup] = useState(false)
  const [error, fail] = useState('')
  const [historySize, setHistorySize] = useState(60)
  const [amount, expand] = useState(historyBatch)
  const narrowDrawer = usePhone()
  const phone = narrowDrawer && !installed?.rail
  const reveal = useRef<HTMLButtonElement>(null)
  const [mobile, open] = useState(false)
  const collapsed = settings.sidebar === false
  const [jump, setJump] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  const pinned = useRef(true)
  const active = useRef<AbortController | undefined>(undefined)
  const isMounted = useRef(true)
  const [uploads, storeFiles] = useState<Record<string, Attachment[]>>({})
  const [ignored, ignore] = useState<string[]>([])
  const numbering = useMemo(
    () => (onTask && stage?.reservedAsset !== undefined ? { ...thread, nextAsset: stage.reservedAsset } : thread),
    [thread, onTask, stage]
  )
  const queued = useMemo(() => uploads[draftKey] ?? [], [uploads, draftKey])
  const items = useMemo(() => spoken(thread, queued, draft).filter((a) => !ignored.includes(a.code || '')), [thread, queued, draft, ignored])
  const file = items.find((a) => a.kind === 'text') ?? items[0]
  const attach = useCallback(
    (item?: Attachment | Attachment[]) => {
      if (stage && onTask) stage.touched = true
      const next = item ? put(numbering, [], Array.isArray(item) ? item : [item]) : []
      storeFiles((old) => {
        const updated = { ...old }
        if (next.length) updated[draftKey] = next
        else delete updated[draftKey]
        return updated
      })
      ignore([])
    },
    [stage, onTask, draftKey, numbering]
  )
  const roomForUpload = !!file || Object.keys(uploads).length < 6
  const addFiles = (more: Attachment[]) => {
    if (!roomForUpload) throw new Error('请先移除其他草稿中的一个附件。')
    attach(put(numbering, items, more))
  }
  const parsing = useRef(false)
  const [mention, mentionAt] = useState<{ start: number; end: number }>()
  const [drag, dragging] = useState(false)
  const [skipArt, skip] = useState('')
  const [artOK, agreeArt] = useState(false)
  const [guided, filtered] = useState<'vision' | 'edit'>()
  const [processing, processingFile] = useState(false)
  const [preview, view] = useState('')
  const pickFile = useRef<HTMLInputElement>(null)
  const placeholder = installed ? '输入消息…' : '和' + role.name + ' 聊聊、查资料或画一张图…'
  const pageName = installed?.frame ? 'Agent' : '工作台'
  const locked = changing || !ready
  const routingLocked = locked || syncing || processing
  const busy = !!stage || routingLocked
  const [directChoice, pickDirect] = useState<Model>()
  const [pool, setPool] = useState<ProviderPoolState>(() => emptyPoolState())
  useEffect(() => {
    setPool(emptyPoolState())
    return () => disconnect()
  }, [user])
  const customModels = useMemo(() => poolModels(pool), [pool])
  useEffect(() => {
    const connections = pool.connections
      .filter((c) => c.enabled)
      .map((c) => ({ id: c.id, name: c.name, host: c.host, baseUrl: c.baseUrl, responses: c.responses }))
    window.dispatchEvent(new CustomEvent('with-provider-pool', { detail: { user, connections, models: customModels } }))
  }, [user, pool, customModels])
  useEffect(() => {
    const openProviders = () => show('provider')
    window.addEventListener('with-open-providers', openProviders)
    return () => {
      window.removeEventListener('with-open-providers', openProviders)
    }
  }, [])
  const chats = useMemo(() => [...modelsFor(catalog, 'chat'), ...customModels.chat], [catalog, customModels.chat])
  const images = useMemo(() => [...modelsFor(catalog, 'image'), ...customModels.image], [catalog, customModels.image])
  const known = useMemo(() => {
    const entries = new Map<string, Model>()
    for (const m of chats) entries.set(modelID('chat', m), m)
    for (const m of images) entries.set(modelID('image', m), m)
    return entries
  }, [chats, images])
  const chat = useMemo(() => usable(chats, settings.chat ?? initial.chat), [chats, settings.chat, initial.chat])
  const image = useMemo(() => usable(images, settings.image ?? initial.image), [images, settings.image, initial.image])
  useEffect(() => {
    if ((!initial.chat && chat) || (!initial.image && image)) {
      remember((old) => ({ chat: old.chat ?? chat, image: old.image ?? image }))
    }
  }, [initial, chat, image])
  const current = chat
  const efforts = useMemo(() => effortOptions(chat), [chat])
  const effort = efforts.find(([v]) => v === settings.effort)?.[0] ?? ''
  const withPicture = items.some((a) => a.kind === 'photo')
  const searchable = canSearch(chat, withPicture)
  const desktop = !!installed?.conversation
  const needsOCR = desktop && !!installed?.opticalText && !!chat && chat.capabilities?.vision === false && withPicture
  const priorWindow = useMemo(() => recentWindow(thread, settings.budget, desktop), [thread, settings.budget, desktop])
  const prior = priorWindow.messages
  const previousPicture = thread.turns.at(-1)?.picture
  const reuseRecent =
    !file &&
    previousPicture?.startsWith('data:') &&
    /^(?:再|把|请|帮|改|继续|换|去掉|背景|加上|图中|参考|基于|扩图|重绘|调亮|给|上图|将|刚才|这张)/u.test(draft.trim()) &&
    drawingIntent(draft, true) &&
    !drawingIntent(draft, false)
  const preparingArt =
    kind === 'chat' &&
    file?.kind !== 'text' &&
    skipArt !== draft &&
    (file || !installed?.handles?.(draft, thread)) &&
    drawingIntent(draft.replace(/^(?:请)?(?:用|让)?\s*deepseek(?:[-\d.a-z]+)?\s*(?:帮我)?/iu, ''), withPicture || !!reuseRecent)
  const agent = preparingArt
  const query = mention && draft[mention.start] === '@' ? draft.slice(mention.start + 1, mention.end) : undefined
  const { text: sentText, partial: excerpts } = useMemo(
    () => fileContext(draft.trim(), items, settings.budget, desktop && kind === 'chat'),
    [draft, items, settings.budget, desktop, kind]
  )
  const prefix = useMemo(() => companionPrefix(prefs, settings.budget, draft, desktop), [prefs, settings.budget, draft, desktop])
  useEffect(() => {
    assist(undefined)
    agreeArt(false)
  }, [draft, thread.id, image, chat, kind, queued])
  useEffect(() => {
    ignore([])
  }, [thread.id])
  const retained = useMemo(() => tokens(prior) + tokens(prefix), [prior, prefix])
  const count = retained + (kind === 'chat' && sentText ? estimate(sentText) + 6 : 0)
  const compactable = useMemo(() => compression(thread, settings.budget, desktop), [thread, settings.budget, desktop])
  const limit = priorWindow.trimmed || count >= settings.budget * 0.8
  const autoCompact =
    settings.auto && limit && !!compactable && (!desktop || !file || priorWindow.trimmed || retained >= settings.budget * 0.8)
  const empty = !thread.turns.length && !onTask
  const close = () => {
    pickDirect(undefined)
    filtered(undefined)
    setDeleteTarget(undefined)
    show(undefined)
  }
  const last = thread.turns.at(-1)
  const serviceFailure = !!(last?.incomplete && last.kind === 'chat' && last.failure === error && error.startsWith('模型服务暂时不可用'))
  const visible = thread.turns.slice(-amount)
  const reuse = useCallback(
    (turn: Turn) => {
      if (file) return
      if (turn.items?.length) attach(turn.items)
      else if (turn.source?.startsWith('data:')) attach({ kind: 'photo', url: turn.source, label: '上一张图' })
      if (!turn.items?.length && turn.documentName && turn.documentText) {
        attach({ kind: 'text', name: turn.documentName, content: turn.documentText })
      }
      fail('')
      const prompt = turn.kind === 'image' && !drawingIntent(turn.prompt, !!turn.source)
        ? '请生成图片，' + turn.prompt : turn.prompt
      type(prompt)
      input.current?.focus()
    },
    [type, file, attach]
  )
  useEffect(() => {
    isMounted.current = true
    return () => {
      isMounted.current = false
      active.current?.abort()
    }
  }, [])
  useEffect(() => {
    const ctrl = new AbortController()
    void portalRequest<{ name: string; avatar: string }>('/api/user/workbench-profile', ctrl.signal, { user })
      .then((a) => {
        if (!ctrl.signal.aborted) setAccount(a)
      })
      .catch(() => {})
    return () => ctrl.abort()
  }, [user])
  useEffect(() => {
    if ((panel === 'chat' || panel === 'image') && fetched.current && Date.now() - fetched.current > 90_000) {
      refresh((n) => n + 1)
    }
  }, [panel, fetched])
  useEffect(() => {
    function quickSelect(e: KeyboardEvent) {
      if (e.isComposing || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k' || e.altKey || e.shiftKey) return
      if (mobile || panel || routingLocked || loading || document.querySelector('dialog[open]')) return
      e.preventDefault()
      setFocusGroup(false)
      show(kind)
    }
    document.addEventListener('keydown', quickSelect)
    return () => document.removeEventListener('keydown', quickSelect)
  }, [routingLocked, kind, mobile, panel, loading])
  useLayoutEffect(() => {
    open(false)
  }, [narrowDrawer])
  useEffect(() => {
    if (!mobile || !narrowDrawer) return
    const editor = input.current
    const handle = reveal.current
    sidebar.current?.querySelector('button')?.focus({ preventScroll: true })
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) open(false)
    }
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('keydown', escape)
      if (!document.querySelector('dialog[open]') && document.activeElement !== editor) handle?.focus({ preventScroll: true })
    }
  }, [mobile, narrowDrawer])
  useLayoutEffect(() => {
    const box = input.current
    if (box && !CSS.supports('field-sizing', 'content')) {
      const fit = () => {
        box.style.height = '0'
        box.style.height = `${String(Math.min(box.scrollHeight + 1, 160))}px`
      }
      fit()
      window.addEventListener('resize', fit)
      return () => window.removeEventListener('resize', fit)
    }
  }, [draft, empty, phone])
  useLayoutEffect(() => {
    pinned.current = true
    setJump(false)
    expand(historyBatch)
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
  }, [thread.id])
  useLayoutEffect(() => {
    if (feed.current && pinned.current && (!stage || onTask)) feed.current.scrollTop = feed.current.scrollHeight
  }, [thread, partial, stage, onTask])
  useLayoutEffect(() => {
    const node = feed.current
    if (empty || !node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (pinned.current && node.isConnected) node.scrollTop = node.scrollHeight
    })
    observer.observe(node)
    if (node.firstElementChild) observer.observe(node.firstElementChild)
    return () => observer.disconnect()
  }, [empty])

  async function navigate(id?: string) {
    if (routingLocked || parsing.current) return
    switching(true)
    open(false)
    fail('')
    expand(historyBatch)
    if (finished?.id === id) notify(undefined)
    mentionAt(undefined)
    try {
      await select(id, stage?.thread)
    } finally {
      switching(false)
    }
    if (matchMedia('(pointer:fine)').matches) input.current?.focus()
  }

  const choosePhoto = useCallback(
    async (url: string, k: Kind) => {
      if (parsing.current || locked) return
      if (!roomForUpload) {
        fail('请先移除其他草稿中的一个附件。')
        return
      }
      parsing.current = true
      processingFile(true)
      try {
        const chosen = await reference(url)
        if (!isMounted.current) return
        if (k === 'image' && !draft.trim()) type('请修改这张图，')
        attach(put(numbering, items, [chosen]))
        fail('')
        input.current?.focus()
      } catch (e) {
        fail(errorText(e))
      } finally {
        processingFile(false)
        parsing.current = false
      }
    },
    [locked, roomForUpload, attach, items, numbering, type, draft]
  )

  async function upload(batch: File[]) {
    if (!batch.length || locked || parsing.current) return
    if (batch.length + items.length > 4) {
      fail('一次最多 4 份素材，分两次发吧。')
      return
    }
    parsing.current = true
    if (stage && onTask) stage.touched = true
    processingFile(true)
    try {
      const chosen: Attachment[] = []
      for (const item of batch) chosen.push(await attachment(item, !!desktop))
      if (!isMounted.current) return
      addFiles(chosen)
      fail('')
    } catch (e) {
      fail(errorText(e))
    } finally {
      processingFile(false)
      parsing.current = false
    }
  }

  function toggleSidebar() {
    if (narrowDrawer) {
      mentionAt(undefined)
      open(!mobile)
    } else change({ sidebar: collapsed })
  }

  function handlePreFlight(
    verdict: Exclude<ReturnType<typeof evaluatePreFlight>, { stop: false }>,
    onlyCompact: boolean,
    request: string
  ) {
    if (verdict.action === 'fail') {
      fail(verdict.message)
    } else if (verdict.action === 'show') {
      if (verdict.period) setPeriod(verdict.period)
      if (verdict.clearDraft) type('')
      if (verdict.clearFile) attach(undefined)
      show(verdict.panel)
    } else if (verdict.action === 'setup') {
      installed?.setup?.(verdict.prompt)
      type('')
    } else if (verdict.action === 'help') {
      fail('')
      assist(verdict.help)
    } else if (verdict.action === 'confirm') {
      confirmSend({ hosts: verdict.hosts, planning: verdict.planning, send: () => void run(onlyCompact, request, true) })
    }
  }

  async function run(onlyCompact = false, request = draft.trim(), accepted = false) {
    if (active.current || busy || loading || !ready || parsing.current || (!onlyCompact && !request) || (onlyCompact && !chat)) return
    const intent = classifyRunIntent({
      onlyCompact, request, kind, desktop, searchable, needsOCR, agent, items,
      file, chat, image, current, thread, prefs, installed,
    })
    const verdict = evaluatePreFlight({
      onlyCompact, request, accepted, kind, phone, searchable,
      artOK, withPicture, reuseRecent: !!reuseRecent, items, file, chat, image, current, intent, installed,
    })
    if (verdict.stop) {
      handlePreFlight(verdict, onlyCompact, request)
      return
    }
    assist(undefined)
    if (!onlyCompact && current && !settings[kind]) change(selection(settings, kind, current))
    const ctrl = new AbortController()
    active.current = ctrl
    const signal = ctrl.signal
    let base = thread, text = '', frame = 0, asked = false, saving = false, local = false, keepToolTrace = false, trimmed = false
    let nextTitle: string | undefined, replyHeading: string | undefined, extension: unknown, revision: Revision | undefined
    let render: import('./art').Render | undefined, picture: string | undefined, morePictures: string[] | undefined
    let edition: Awaited<ReturnType<typeof import('./edition').prepareEdit>> | undefined
    const task = new Progress(thread, kind)
    task.reservedAsset = nextAsset(thread, items) + (file?.kind === 'text' ? 1 : 0)
    task.photo = items.find((a) => a.kind === 'photo')?.url
    task.documentName = file?.kind === 'text' ? file.name : undefined
    task.plain = !!task.documentName
    let usedModel = intent.planning && image ? image : current
    let resultId = thread.id
    const other = () => currentThread.current !== thread.id
    const complete = (message: string) => {
      if (other()) notify({ id: resultId, message })
    }
    mentionAt(undefined)
    fail('')
    close()
    pinned.current = true
    const saveReply = async (
      result: Pick<Turn, 'content' | 'picture' | 'usage' | 'incomplete' | 'failure' | 'sources' | 'verifiedSearch'>
    ) => {
      if (!current) return
      task.sending = false
      task.note('本机保存中')
      const nextThread = buildCommitPayload({
        base, role, items, extension, local, keepToolTrace, desktopJob: intent.desktopJob, file,
        planning: intent.planning, current, usedModel, prefs, prefsStable: prefsValue.current === prefs,
        replyHeading, revision, trimmed, kind, task, render, chat,
        memoryPrivate: !!intent.memory?.private, memoryActive: !!intent.memory, request, picture,
        web: intent.web, desktop, nextTitle, result,
      })
      const saved = await commit(nextThread, thread)
      resultId = saved.id
      if (resultId !== thread.id) {
        migrate(thread.id, resultId)
        storeFiles((old) => {
          if (!old[thread.id]) return old
          const next = { ...old, [resultId]: old[thread.id] }
          delete next[thread.id]
          return next
        })
      }
    }
    const restoreDraftIfUnchanged = () => {
      restoreEmpty(request, kind, thread.id)
      if (file) storeFiles((old) => (old[thread.id] ? old : { ...old, [thread.id]: items }))
    }
    try {
      notify(undefined)
      if (!onlyCompact) {
        pending(request)
        editDraft('')
        if (!thread.turns.length) move(thread.id)
        attach(undefined)
        skip('')
        asked = true
      }
      setStage(task)
      if (intent.stateReply) {
        local = true
        saving = true
        await saveReply({ content: intent.stateReply })
        return
      }
      if (intent.memory) {
        local = true
        if (intent.memory.next && !(await savePrefs(intent.memory.next))) {
          throw new Error('本机未保存，请检查空间或重新打开记忆设置。')
        }
        saving = true
        await saveReply({ content: intent.memory.reply })
        return
      }
      const deliver = async (raw: string) => {
        if (!edition || !file) throw new Error('没有可编辑的原稿。')
        task.note('写入文件副本')
        revision = await edition.apply(raw)
        signal.throwIfAborted()
        return formatEditionDelivery(revision.changes, desktop, nextAsset(thread, items), revision)
      }
      if (!onlyCompact && kind === 'chat' && file?.kind === 'text') {
        const { editIntent, prepareEdit, canWrite } = await import('./edition')
        if (editIntent(request) && canWrite(file)) {
          if (items.length !== 1) throw new Error('要写回文件的话，一次选一份就好。移除其他附件再发吧。')
          task.note('检查文件格式')
          edition = await prepareEdit(file, request)
          signal.throwIfAborted()
          if (!edition.target) {
            local = true
            saving = true
            await saveReply({ content: await deliver('') })
            complete('文件已修改')
            return
          }
        }
      }
      if (!onlyCompact && desktop && !edition && !intent.planning && kind === 'chat' && file?.kind === 'text') {
        windowed([], [], sentText, settings.budget)
        if (excerpts.size) task.note('已在本机选取相关原文')
      }
      if (!onlyCompact && withPicture) {
        const cap = Math.min(1680000, 1880000 - new Blob([sentText]).size)
        if (cap < 280000) throw new Error('本次图文太长，分两次发吧。')
        const edge = desktop && !intent.planning && !intent.ocr && kind === 'chat'
          ? imageEdge(request, items.filter((a) => a.kind === 'photo').length)
          : undefined
        const packed = await packPictures(items, cap, edge)
        picture = packed[0]
        morePictures = packed.length > 1 ? packed.slice(1) : undefined
        task.photo = picture
        signal.throwIfAborted()
      }
      if (!edition && (onlyCompact || (kind === 'chat' && autoCompact)) && compactable && chat) {
        base = await compactConversation({ user, base, chat, chats, budget: settings.budget, desktop, compactable, signal, task, installed })
        if (onlyCompact) {
          resultId = (await commit(base)).id
          complete('会话已压缩')
          return
        }
      }
      if (!current || onlyCompact) return
      const detail =
        !intent.planning && !intent.desktopJob && !edition && kind === 'chat' && installed?.conversation
          ? await installed.conversation({
              user, request, model: current, image, search: intent.web, budget: settings.budget,
              photos: intent.ocr ? [picture, ...(morePictures ?? [])].filter((x): x is string => !!x) : [],
              thread: base, task, signal,
            })
          : undefined
      if (detail?.ocr) {
        picture = undefined
        morePictures = undefined
      }
      const rendered = await prepareRenderSpec({
        user, planning: intent.planning, desktop, chat, image, chats, effort,
        request, items, withPicture, reuseRecent: !!reuseRecent, previousPicture, picture, morePictures, prior, signal, task,
      })
      render = rendered.render
      picture = rendered.picture
      const payload = buildExecutionPayload({
        kind, desktop, budget: settings.budget, effort, request, sentText, thread, base, priorWindow, history,
        prefs, prefix, items, file, current, image, searchable, intent, detail, editionTarget: edition?.target,
        render, picture, morePictures,
      })
      trimmed = payload.trimmed
      const renderText = (value: string) => {
        if (signal.aborted || edition) return
        text = value && payload.wantTitle ? readTitle(value, true).body : value || ''
        if (!frame) {
          frame = requestAnimationFrame(() => {
            frame = 0
            if (isMounted.current && !signal.aborted) setPartial(text)
          })
        }
      }
      const agentImages = [picture, ...(morePictures ?? [])].filter((x): x is string => !!x)
      const imageOperation = picture ? '改图' : '生图'
      const result =
        intent.desktopJob && installed?.run
          ? await installed.run({
              user, thread: base, prompt: request, model: current, messages: payload.messages,
              images: agentImages.length ? agentImages : undefined,
              budget: settings.budget,
              effort, signal, task, update: renderText,
              onChange: (data, name) => {
                extension = data
                if (name) nextTitle = name
              },
            })
          : await generate(user, payload.options, signal, renderText, { task, operation: render ? imageOperation : '对话', models: render ? images : chats })
      if (!isMounted.current) return
      signal.throwIfAborted()
      const editionText = edition ? await deliver(result.content) : undefined
      const meta = applyTitleAndNotice({ result: result as { content: string; localNotice?: string }, wantTitle: payload.wantTitle, desktop, file, editionText })
      if (meta.nextTitle) nextTitle = meta.nextTitle
      replyHeading = meta.replyHeading
      if (meta.isLocal) {
        local = true
        keepToolTrace = true
      }
      saving = true
      usedModel = result.model
      const returned = result.picture ? '图片已返回' : '回答完成'
      task.note(local ? '已记录本机状态' : returned)
      await saveReply(result)
      const completed = result.picture ? '图片已生成' : '回答已完成'
      complete(local ? '本机状态已更新' : completed)
    } catch (err) {
      if (!isMounted.current) return
      if (err instanceof PortalError && err.status === 401) {
        if (asked && !saving && !text && !task.touched) restoreDraftIfUnchanged()
        expire()
        return
      }
      const reason = signal.aborted ? '已停止生成。' : errorText(err)
      if (asked && !saving) {
        if (task.operation === '对话' || task.operation === '生图' || task.operation === '改图') usedModel = task.model
        task.note(signal.aborted ? '已停止' : '未完成')
        if (!text && !task.touched) restoreDraftIfUnchanged()
        await saveReply({ content: text, incomplete: true, failure: reason, sources: task.sources.length ? task.sources : undefined })
        complete(reason)
      } else if (other()) complete(reason)
      if (!other()) fail(reason)
    } finally {
      cancelAnimationFrame(frame)
      active.current = undefined
      if (isMounted.current) {
        setStage(undefined)
        pending('')
        setPartial('')
        requestAnimationFrame(() => {
          if (pinned.current && document.activeElement === document.body && matchMedia('(pointer:fine)').matches) input.current?.focus()
        })
      }
    }
  }

  const openPicker = (k: Kind) => {
    open(false)
    setFocusGroup(true)
    show(k)
  }
  const models = (
    <ModelButtons
      chat={chat} image={image} opened={panel} disabled={loading || routingLocked}
      effort={efforts.find(([v]) => v === effort)?.[1]}
      open={openPicker}
    />
  )
  const tools = null
  const requestDelete = (entry: Entry) => {
    if (stage?.thread.id === entry.id) {
      fail('请先停止当前进行中的任务再删除。')
      return
    }
    open(false)
    setDeleteTarget(entry)
    show('delete')
  }
  const editActions = thread.turns.length > 0 && (
    <button type="button" className="icon" disabled={busy} aria-label="删除对话" onClick={() => requestDelete(thread)}>
      <Trash2 />
      {phone && '删除'}
    </button>
  )
  const nearEnd = () => {
    const el = feed.current
    if (el) {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
      setJump(!pinned.current)
    }
  }
  const handleHintAction = (action: Help['action']) => {
    assist(undefined)
    if (action === 'routeArt') {
      agreeArt(true)
      input.current?.focus()
    } else if (action === 'refresh') refresh((n) => n + 1)
    else if (action === 'chat' || action === 'image') {
      if ((withPicture || reuseRecent) && action === 'chat' && chats.some((m) => m.capabilities?.vision)) filtered('vision')
      if ((withPicture || reuseRecent) && action === 'image' && images.some((m) => m.capabilities?.edit)) filtered('edit')
      openPicker(action)
    } else if (action !== 'clear') show(action)
  }

  return (
    <div
      onDragEnter={(e) => {
        if (!panel && !mobile && !locked && !processing && e.dataTransfer.types.includes('Files')) dragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) dragging(false)
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragging(false)
        if (!panel && !mobile) void upload([...e.dataTransfer.files])
      }}
      data-phone={phone || undefined}
      data-drawer-rail={(narrowDrawer && !!installed?.rail) || undefined}
      className={`studio${collapsed ? ' collapsed' : ''}${mobile ? ' drawer' : ''}`}
    >
      {mobile && <button type="button" aria-label="关闭侧栏" className="shade" onClick={() => open(false)} />}
      <WorkbenchSidebar
        sidebar={sidebar} narrowDrawer={narrowDrawer} mobile={mobile} phone={phone} busy={busy}
        routingLocked={routingLocked} user={user} account={account} thread={thread} history={history}
        historySize={historySize} groups={settings.groups} threadGroups={settings.threadGroups}
        threadOrder={settings.threadOrder} stage={stage} models={models} tools={tools}
        editActions={editActions} onToggleSidebar={toggleSidebar} onNavigate={(id) => void navigate(id)}
        onMoreHistory={() => setHistorySize((n) => n + 60)}
        onUpdateSettings={change}
        onRequestDelete={requestDelete}
        onSync={() => void sync().catch(() => fail('刷新会话失败。'))}
        onSignOut={installed ? () => { active.current?.abort(); void installed?.signOut() } : undefined}
        onOpenPanel={(p) => { open(false); show(p) }}
        onOpenUsage={() => { setPeriod('today'); show('usage') }}
      />
      <main inert={mobile}>
        {ready && <Atmosphere empty={empty} hold={!!preview} />}
        {installed?.rail ? (
          <installed.rail
            thread={thread} count={count} budget={settings.budget} busy={busy} locked={routingLocked}
            expanded={narrowDrawer ? mobile : !collapsed} toggle={toggleSidebar} reveal={reveal}
            create={() => void navigate()} inspect={() => show('context')} remove={() => requestDelete(thread)}
          />
        ) : (
          <header className="topline">
            <button type="button" className="icon reveal" ref={reveal} aria-controls="workspace-menu"
              aria-expanded={phone ? mobile : !collapsed} aria-label="展开侧栏" onClick={toggleSidebar}>
              {phone ? <Menu /> : <PanelLeft />}
            </button>
            <button type="button" className="icon quick-new" aria-label="新建对话" disabled={routingLocked} onClick={() => void navigate()}>
              <Plus />
            </button>
            <div className="title">
              {onTask && stage && (
                <StatusShortcut task={stage} onInspect={() => { pinned.current = false; setJump(true) }} />
              )}
              <h1>{thread.title || (phone ? role.name : pageName)}</h1>
              {!phone && editActions}
              {phone && (
                <button type="button" className="phone-model" aria-label="当前模型设置" disabled={loading || routingLocked} onClick={() => openPicker(kind)}>
                  <span dir="auto">{current?.name || (kind === 'chat' ? '选择对话模型' : '选择生图模型')}</span>
                  <ChevronDown />
                </button>
              )}
            </div>
            <button type="button" className={`meter${limit ? ' high' : ''}`} aria-label="上下文与缓存" disabled={routingLocked} onClick={() => show('context')}>
              <CircleGauge /> <span>上下文</span> {Math.ceil((count / settings.budget) * 100)}%
            </button>
          </header>
        )}
        {!empty && (
          <div ref={feed} className="feed" onScroll={nearEnd} onLoadCapture={() => { if (pinned.current && feed.current) feed.current.scrollTop = feed.current.scrollHeight }}>
            <div className="read">
              {visible.length < thread.turns.length && (
                <button type="button" className="plain earlier" onClick={() => {
                  const el = feed.current
                  if (!el) return
                  const h = el.scrollHeight
                  expand((n) => n + historyBatch)
                  requestAnimationFrame(() => { el.scrollTop += el.scrollHeight - h })
                }}>
                  显示更早的 {Math.min(historyBatch, thread.turns.length - visible.length)} 轮
                </button>
              )}
              {visible.map((turn, index) => (
                <div key={turn.id}>
                  <Answer
                    turn={turn}
                    roleAvatar={turn.faceIndex !== undefined ? thread.portraits?.[turn.faceIndex] : undefined}
                    onFile={routingLocked ? undefined : (document) => {
                      try { addFiles([document]); input.current?.focus() } catch (e) { fail(errorText(e)) }
                    }}
                    person={account}
                    model={turn.model.multiplier !== undefined ? turn.model : (known.get(modelID(turn.kind, turn.model)) ?? turn.model)}
                    hideFailure={!!error && last === turn && turn.failure === error && !serviceFailure}
                    onRetry={
                      serviceFailure && last === turn && !busy && !loading && kind === 'chat' && !file && !turn.content &&
                      !turn.items?.length && !turn.extension && !turn.documentName && !turn.source && draft.trim() === turn.prompt
                        ? () => void run()
                        : undefined
                    }
                    onSwitch={serviceFailure && last === turn && !busy ? () => openPicker('chat') : undefined}
                    onPhoto={routingLocked ? undefined : choosePhoto}
                    reuse={routingLocked || hasDraft(kind) || file ? undefined : reuse}
                  />
                  {thread.summary?.through === thread.turns.length - visible.length + index + 1 && (
                    <button type="button" className="break" onClick={() => show('context')} disabled={busy}>
                      以上内容已压缩　查看摘要
                    </button>
                  )}
                </div>
              ))}
              {stage && onTask && <WorkStatus role={role} task={stage} prompt={prompt} partial={partial} person={account} preview={view} />}
            </div>
          </div>
        )}
        {jump && !empty && (
          <div className="jumpline">
            <button type="button" className="icon jump" aria-label="回到底部" onClick={() => {
              pinned.current = true
              if (feed.current) feed.current.scrollTop = feed.current.scrollHeight
            }}>
              <ArrowDown />
            </button>
          </div>
        )}
        <WorkbenchComposer
          user={user} empty={empty} phone={phone} desktop={desktop} kind={kind} draft={draft} placeholder={placeholder}
          stage={stage} onTask={onTask}
          finished={finished} thread={thread} history={history} read={read} role={role} drag={drag} query={query}
          mention={mention} routingLocked={routingLocked} locked={locked} busy={busy} ready={ready} loading={loading}
          syncing={syncing} processing={processing} panel={panel} items={items} queued={queued} excerpts={excerpts}
          file={file} withPicture={withPicture} reuseRecent={!!reuseRecent} agent={agent} roomForUpload={roomForUpload}
          models={models} tools={tools} catalogError={catalogError} error={error}
          serviceFailure={serviceFailure} hint={hint} warning={warning} limit={limit} autoCompact={autoCompact}
          last={last} settings={settings} initial={initial} current={current} hasDraft={hasDraft} input={input}
          pickFile={pickFile} onOpenPanel={show} onNavigate={(id) => void navigate(id)}
          onDismissFinished={() => notify(undefined)} onMentionAt={mentionAt} onType={type}
          onUpload={(files) => void upload(files)} onAddFiles={addFiles}
          onRemoveItem={(code) => { attach(queued.filter((v) => v.code !== code)); ignore([...ignored, code || '']) }}
          onViewPhoto={view} onSkipArt={skip}
          onStop={() => active.current?.abort()} onRun={() => void run()}
          onOpenUsage={() => { setPeriod('today'); show('usage') }}
          onRefreshModels={() => refresh((v) => v + 1)} onFail={fail} onOpenPicker={openPicker}
          onHintAction={handleHintAction} onDismissHint={() => assist(undefined)} onReuse={reuse}
        />
      </main>
      <WorkbenchDialogs
        user={user} panel={panel} preview={preview} closePreview={() => view('')}
        consent={consent} clearConsent={() => confirmSend(undefined)} withPicture={withPicture} focusGroup={focusGroup}
        catalogError={catalogError} settings={settings} chat={chat} image={image} directChoice={directChoice}
        chats={chats} images={images} guided={guided} loading={loading} busy={busy}
        persistent={persistent} period={period} prefs={prefs} pool={pool} thread={thread} deleteTitle={deleteTarget?.title} count={count}
        compactable={!!compactable}
        close={close} change={change} refreshModels={() => refresh((v) => v + 1)} fail={fail}
        savePrefs={savePrefs}
        onPoolChange={setPool}
        onOpenProviders={() => { close(); show('provider') }}
        onPoolFinish={(focusGroupName, targetKind) => {
          const derived = poolModels(pool)
          const bucket = targetKind === 'image' ? derived.image : derived.chat
          const target =
            (focusGroupName ? bucket.find((m) => m.group === focusGroupName) : undefined) ??
            bucket[0] ??
            derived.chat[0] ??
            derived.image[0]
          if (!target) { close(); return }
          pickDirect(target)
          setFocusGroup(true)
          show(targetKind ?? (derived.chat.length ? 'chat' : 'image'))
        }}
        onCompact={() => void run(true)}
        onUndoSummary={() => { close(); void commit({ ...thread, summary: undefined }) }}
        onDeleteThread={() => {
          const target = deleteTarget ?? thread
          close()
          void removeEntry(target, () => {
            if (finished?.id === target.id) notify(undefined)
            if (target.id === thread.id) {
              move()
              attach(undefined)
            } else {
              storeFiles((old) => {
                if (!old[target.id]) return old
                const next = { ...old }
                delete next[target.id]
                return next
              })
            }
            const pruned = pruneRemovedThread(settings.threadGroups, settings.threadOrder, target.id)
            if (pruned.threadGroups || pruned.threadOrder) change(pruned)
          })
        }}
      />
    </div>
  )
}
