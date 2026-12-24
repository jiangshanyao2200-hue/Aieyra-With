import { LoaderCircle, Square, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PortalError } from '@/features/home/portal-api'
import { containsCredential } from '@/features/workbench/intents'
import { disconnect } from '@/features/workbench/provider'
import { Reader } from './artwork'
import { ErrorBoundary } from './error-boundary'
import type { Activity, Phase, WorkspaceControls } from './frame'
import { ImageModelHealthTracker } from './image-gen-26'
import { allowed, exportWork } from './office'
import { who } from './sign-in'
import { WorkspaceCanvas } from './workspace-canvas'
import { WorkspaceChat } from './workspace-chat'
import type { WorkspaceLiveDraft, WorkspaceLiveStats } from './workspace-agent'
import type { AskUserAnswer, AskUserRequest } from './workspace-tools'
import {
  extractDroppedFilesAndFolders,
  importFilesToBoard,
  sendWorkspaceTurn,
  storage,
  useBoardSync,
  useViewport,
  useWorkspaceModels,
  type Stored,
} from './workspace-hooks'
import { download, type ExportImageFormat } from './workspace-media'
import {
  addArchiveFolder,
  createContainer,
  deleteArchiveFolder,
  deletePromptTemplate,
  deployArchiveToCanvas,
  dissolveContainer,
  emptyTrash,
  findContainerByRef,
  linkWorks,
  mergeWorksIntoNewContainer,
  moveContainerToTrash,
  moveWorkOutOfContainer,
  moveWorksToContainer,
  moveWorkToTrash,
  organizeBoard,
  permanentlyDeleteWork,
  renameContainer,
  restoreFromTrash,
  restoreTrashGroup,
  savePromptTemplate,
  topLevelWorks,
  unlinkWorks,
  updateImageFeedback,
  worksInContainer,
} from './workspace/board-ops'
import { CanvasContextMenu, type CanvasContextTarget } from './workspace/canvas-context-menu'
import { copyImageToClipboard } from './workspace/canvas-render'
import {
  WorkspaceImageJobManager,
  type ImageBatchCompletion,
  type ImageQueueSnapshot,
} from './workspace/image-jobs'
import { BuiltinImageViewer } from './workspace/image-viewer'
import { buildMentionOptions } from './workspace/mentions'
import { ArchiveLibraryDialog, type ArchiveInitial } from './workspace/prompt-dialogs'
import {
  clean,
  emptyBoard,
  fromDraft,
  type ArchiveCategory,
  type ImageContainer,
  type PromptTemplate,
  type ToolTrace,
  type Work,
} from './works'
import './canvas.css'
import './workspace/workspace.css'

const tell = (page: string) =>
  parent.postMessage({ app: 'with-canvas', page }, location.origin)

type Confirmation = { title: string; detail: string; label: string; accept: () => void }

function Confirm({ question, dismiss }: { question: Confirmation; dismiss: () => void }) {
  const modal = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = modal.current!
    if (!el.open) el.showModal()
    return () => {
      if (el.open) el.close()
    }
  }, [])
  return (
    <dialog
      ref={modal}
      className="ws-confirm"
      aria-labelledby="confirm-title"
      aria-describedby="confirm-detail"
      onCancel={dismiss}
    >
      <h2 id="confirm-title">{question.title}</h2>
      <div id="confirm-detail">
        {question.detail.split('\n').map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </div>
      <footer>
        <button type="button" onClick={dismiss}>取消</button>
        <button
          type="button"
          className="film-primary"
          onClick={() => {
            dismiss()
            question.accept()
          }}
        >
          {question.label}
        </button>
      </footer>
    </dialog>
  )
}

function Boot() {
  const [account, set] = useState<{ user: number; saved: Stored }>()
  const [issue, warn] = useState('')
  const [corruptBackup, setCorruptBackup] = useState<{ user: number; rev: number; raw: unknown }>()
  const [active, focus] = useState(false)
  const [attempt, retry] = useState(0)

  useEffect(() => {
    const ctrl = new AbortController()
    let current = 0
    let checking = false
    const close = () => {
      ctrl.abort()
      disconnect()
      set(undefined)
      warn('请先确认工作台的登录状态，再重新载入画布。')
    }
    const verify = async () => {
      if (checking || ctrl.signal.aborted) return
      checking = true
      try {
        const { id } = await who(ctrl.signal)
        if (current && current !== id) throw Error('account-changed')
        if (current || ctrl.signal.aborted) return
        current = id
        const saved = await storage<Stored>(id, '')
        if (!ctrl.signal.aborted) {
          try {
            setCorruptBackup(undefined)
            set({ user: id, saved: { rev: saved.rev, data: fromDraft(saved.data) } })
          } catch (parseErr) {
            setCorruptBackup({ user: id, rev: saved.rev, raw: saved.data })
            warn(`本机画布数据解析异常（${parseErr instanceof Error ? parseErr.message : '格式已损坏'}），可先导出原始备份或重建空白画布。`)
          }
        }
      } catch (e) {
        if (ctrl.signal.aborted) return
        const authLost =
          (e instanceof PortalError && (e.status === 401 || e.status === 403)) ||
          (e instanceof Error && e.message === 'account-changed')
        if (!current || authLost) close()
      } finally {
        checking = false
      }
    }
    void verify()
    const channel = new BroadcastChannel('aieyra.portal.session')
    channel.onmessage = close
    window.addEventListener('focus', verify, { signal: ctrl.signal })
    window.addEventListener(
      'message',
      (e) => {
        if (e.source !== parent || e.origin !== location.origin || e.data?.app !== 'canvas-state') return
        focus(!!e.data.active)
      },
      { signal: ctrl.signal }
    )
    window.addEventListener(
      'keydown',
      (e) => {
        if (
          e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey &&
          ['1', '2'].includes(e.key) && !document.querySelector('dialog[open]')
        ) {
          e.preventDefault()
          tell(e.key === '1' ? 'home' : 'desk')
        }
      },
      { signal: ctrl.signal }
    )
    tell('ready')
    return () => {
      channel.close()
      ctrl.abort()
    }
  }, [attempt])

  if (!account) {
    return (
      <main className="film-loading">
        {issue || '正在载入画布…'}
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          {corruptBackup && (
            <>
              <button
                type="button"
                onClick={() => {
                  download(
                    new Blob([JSON.stringify(corruptBackup.raw ?? {}, null, 2)], { type: 'application/json' }),
                    'Aieyra-workspace-backup.json'
                  )
                }}
              >
                导出原始备份
              </button>
              <button
                type="button"
                onClick={() => {
                  const blank = emptyBoard()
                  void storage<number>(corruptBackup.user, '-save', { previous: corruptBackup.rev, content: blank })
                    .then((nextRev) => {
                      setCorruptBackup(undefined)
                      warn('')
                      set({ user: corruptBackup.user, saved: { rev: nextRev, data: blank } })
                    })
                    .catch(() => warn('重置画布失败，请稍后重试。'))
                }}
              >
                重建空白画布
              </button>
            </>
          )}
          {issue && (
            <button type="button" onClick={() => { warn(''); retry((n) => n + 1) }}>
              重新载入
            </button>
          )}
        </div>
      </main>
    )
  }
  return (
    <ErrorBoundary
      label="Workspace 画布遇到异常"
      onBackup={() =>
        download(new Blob([JSON.stringify(account.saved.data)], { type: 'application/json' }), 'Aieyra-workspace-backup.json')
      }
    >
      <Canvas key={account.user} {...account} active={active} />
    </ErrorBoundary>
  )
}

function Canvas({ user, saved, active }: { user: number; saved: Stored; active: boolean }) {
  const sync = useBoardSync(user, saved)
  const { board, latest, commit, patchBoard, flush } = sync
  const [question, ask] = useState<Confirmation>()
  const [job, setJob] = useState('')
  const [notice, setNotice] = useState('')
  const [activity, setActivity] = useState<Activity>()
  const [liveText, setLiveText] = useState('')
  const [liveTools, setLiveTools] = useState<ToolTrace[]>([])
  const [liveDraft, setLiveDraft] = useState<WorkspaceLiveDraft>()
  const [liveStats, setLiveStats] = useState<WorkspaceLiveStats>()
  const [pendingAsk, setPendingAsk] = useState<
    { request: AskUserRequest; resolve: (answer: AskUserAnswer) => void } | undefined
  >()
  const [panel, setPanel] = useState(true)
  const [railWidth, setRailWidth] = useState(388)
  const [settings, setSettings] = useState(false)
  const [menu, setMenu] = useState(false)
  const [renamingContainerId, setRenamingContainerId] = useState('')
  const [infoOpenFor, setInfoOpenFor] = useState<{ workId: string; signal: number }>()
  const [ctxMenu, setCtxMenu] = useState<CanvasContextTarget>()
  const [archiveModal, setArchiveModal] = useState<{ open: true; initial?: ArchiveInitial } | undefined>()
  const [dropping, setDropping] = useState(false)
  const [selected, setSelected] = useState('')
  const [readerState, setReaderState] = useState<{ id: string; edit?: boolean }>()
  const [pick, setPick] = useState<number | null>(null)
  const [scopedContainerId, setScopedContainerId] = useState<string | undefined>()
  const [cursor, setCursor] = useState(0)

  const task = useRef<AbortController | null>(null)
  const imageInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const videoInput = useRef<HTMLInputElement>(null)
  const restoreInput = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  const [imageQueue, setImageQueue] = useState<ImageQueueSnapshot>({
    jobs: [],
    activeCount: 0,
    runningCount: 0,
    queuedCount: 0,
    completedInWave: 0,
    totalInWave: 0,
    continuous: null,
  })
  const imageManagerRef = useRef<WorkspaceImageJobManager | null>(null)
  const imageHealthRef = useRef<ImageModelHealthTracker | null>(null)
  const pendingCallbacksRef = useRef<ImageBatchCompletion[]>([])
  const pendingCallbackTimerRef = useRef<number | null>(null)
  const modelsRef = useRef<ReturnType<typeof useWorkspaceModels> | null>(null)
  const drainCallbacksRef = useRef<() => void>(() => {})

  if (!imageHealthRef.current) {
    imageHealthRef.current = new ImageModelHealthTracker()
  }

  if (!imageManagerRef.current) {
    imageManagerRef.current = new WorkspaceImageJobManager({
      concurrency: 3,
      getBoard: () => latest.current,
      commit,
      pushUndo: sync.pushUndo,
      flush,
      onBatchSettled: (completion) => {
        pendingCallbacksRef.current.push(completion)
        if (pendingCallbackTimerRef.current !== null) {
          window.clearTimeout(pendingCallbackTimerRef.current)
        }
        pendingCallbackTimerRef.current = window.setTimeout(() => {
          pendingCallbackTimerRef.current = null
          drainCallbacksRef.current()
        }, 30)
      },
    })
  }

  const { works, draft } = board
  const containers = board.containers ?? []
  const templates = board.templates ?? []
  const archiveFolders = board.archiveFolders ?? []
  const trash = board.trash ?? []
  const freeWorks = useMemo(() => topLevelWorks(board), [board])
  const refs = board.refs.flatMap((id) => works.filter((w) => w.id === id))
  const openWork = readerState ? works.find((w) => w.id === readerState.id) : undefined
  const locked = !!(openWork || question || archiveModal)
  const lockedRef = useRef(locked)
  lockedRef.current = locked
  const busy = !!job

  function tryCommit(fn: () => void) {
    try {
      fn()
    } catch (err) {
      setNotice(err instanceof Error ? err.message : '操作未能完成。')
    }
  }
  const models = useWorkspaceModels(user, board, patchBoard)
  modelsRef.current = models

  const vp = useViewport({
    latest,
    busy,
    onSelect: setSelected,
    onOpenWork: (id) => setReaderState({ id }),
    onOpenTemplate: (id) => {
      const tpl = latest.current.templates?.find((t) => t.id === id)
      if (tpl) setArchiveModal({ open: true, initial: { id: tpl.id } })
    },
    onPushUndo: sync.pushUndo,
    onPatchBoard: (p) => patchBoard(p),
    onDropToContainer: (workId, containerId, before) => {
      sync.pushUndo(before)
      commit(moveWorksToContainer(latest.current, [workId], containerId), false)
      setNotice('已放入图片容器')
    },
    onMergeWorks: (sourceId, targetId, before) => {
      sync.pushUndo(before)
      const merged = mergeWorksIntoNewContainer(latest.current, sourceId, targetId)
      commit(merged.board, false)
      setSelected(merged.container.id)
      setNotice(`已合并为容器 ${merged.container.code}`)
    },
    onExtractFromContainer: (workId, dropX, dropY, before) => {
      sync.pushUndo(before)
      commit(moveWorkOutOfContainer(latest.current, workId, dropX, dropY), false)
      setSelected(workId)
      setNotice('已移出容器')
    },
    onLinkWorks: (sourceId, targetId, before) => {
      sync.pushUndo(before)
      commit(linkWorks(latest.current, sourceId, targetId), false)
      setNotice('已建立画布连线')
    },
    onTrashWork: (workId, before) => {
      sync.pushUndo(before)
      commit(moveWorkToTrash(latest.current, workId), false)
      setNotice('已移入左下角回收站')
    },
  })

  const scopedContainer = scopedContainerId ? containers.find((c) => c.id === scopedContainerId) : undefined
  const mentionQuery = pick !== null ? draft.slice(pick + 1) : ''
  const mentionOptions = useMemo(
    () => (pick === null ? [] : buildMentionOptions(works, containers, templates, mentionQuery, scopedContainer?.id)),
    [pick, works, containers, templates, mentionQuery, scopedContainer?.id]
  )

  useEffect(() => {
    const mgr = imageManagerRef.current
    if (!mgr) return
    return mgr.subscribe(setImageQueue)
  }, [])

  const activityStartedRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    let effectiveActivity: Activity | undefined = activity
    if (activity) {
      activityStartedRef.current = activity.started
    } else if (imageQueue.activeCount > 0) {
      const earliestJob = imageQueue.jobs
        .filter((j) => j.status === 'running' || j.status === 'queued')
        .reduce((min, j) => Math.min(min, j.startedAt ?? j.createdAt), Number.POSITIVE_INFINITY)
      const started =
        activityStartedRef.current ??
        (Number.isFinite(earliestJob) ? earliestJob : Date.now())
      activityStartedRef.current = started
      effectiveActivity = { phase: 'draw', started }
    } else {
      activityStartedRef.current = undefined
    }
    const controls: WorkspaceControls = { activity: effectiveActivity }
    parent.postMessage({ app: 'with-canvas', page: 'controls', user, controls }, location.origin)
  }, [user, activity, imageQueue.activeCount, imageQueue.jobs])

  useEffect(() => () => {
    task.current?.abort()
    if (pendingCallbackTimerRef.current !== null) {
      window.clearTimeout(pendingCallbackTimerRef.current)
      pendingCallbackTimerRef.current = null
    }
    pendingCallbacksRef.current = []
    imageManagerRef.current?.dispose()
    parent.postMessage({ app: 'with-canvas', page: 'controls', user }, location.origin)
  }, [user])

  useEffect(() => {
    if (!active) {
      ask(undefined)
      setSettings(false)
      setMenu(false)
      setCtxMenu(undefined)
      setRenamingContainerId('')
      setPick(null)
      setScopedContainerId(undefined)
      void flush()
    }
  }, [active])

  useEffect(() => {
    if (!locked) {
      if (pendingCallbacksRef.current.length > 0 && !task.current) {
        if (pendingCallbackTimerRef.current !== null) window.clearTimeout(pendingCallbackTimerRef.current)
        pendingCallbackTimerRef.current = window.setTimeout(() => {
          pendingCallbackTimerRef.current = null
          drainCallbacksRef.current()
        }, 45)
      }
      return
    }
    setMenu(false)
    setCtxMenu(undefined)
    setPick(null)
    setScopedContainerId(undefined)
    setSettings(false)
  }, [locked])

  useEffect(() => {
    if (pick === null) return
    const ctrl = new AbortController()
    const dismiss = () => {
      setPick(null)
      setScopedContainerId(undefined)
    }
    window.addEventListener(
      'pointerdown',
      (e) => {
        const el = e.target instanceof Element ? e.target : null
        if (!el || !el.closest('.mentions, textarea[aria-label="与创作 Agent 对话"], button[aria-label="引用画布作品"]')) {
          dismiss()
        }
      },
      { signal: ctrl.signal, capture: true }
    )
    window.addEventListener('blur', dismiss, { signal: ctrl.signal })
    return () => ctrl.abort()
  }, [pick])

  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (sync.data.current.next || task.current || (imageManagerRef.current?.getSnapshot().activeCount ?? 0) > 0) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [])

  function travel(reverse: boolean) {
    if (task.current) return
    const prior = sync.stepHistory(reverse)
    if (!prior) return
    setReaderState(undefined)
    setRenamingContainerId('')
    setSelected('')
    setPick(null)
    vp.fitItems(prior.works, prior.containers)
    setNotice('')
  }

  async function runAction(
    label: string,
    fn: (signal: AbortSignal) => Promise<void>,
    phase: Phase = 'work'
  ) {
    if (task.current) return
    const controller = new AbortController()
    task.current = controller
    setActivity({ phase, started: Date.now() })
    setJob(label)
    setNotice('')
    setMenu(false)
    setCtxMenu(undefined)
    setPick(null)
    setScopedContainerId(undefined)
    setSettings(false)
    if (phase !== 'export') setReaderState(undefined)
    try {
      await fn(controller.signal)
    } catch (e) {
      setNotice(
        controller.signal.aborted
          ? '已停止。已完成的作品和图片已保留。'
          : (e as Error).message || '操作未完成。'
      )
    } finally {
      task.current = null
      setActivity(undefined)
      setJob('')
      setLiveText('')
      setLiveTools([])
      setLiveDraft(undefined)
      setLiveStats(undefined)
      setPendingAsk(undefined)
      void flush()
      if (pendingCallbacksRef.current.length > 0) {
        if (pendingCallbackTimerRef.current !== null) {
          window.clearTimeout(pendingCallbackTimerRef.current)
        }
        pendingCallbackTimerRef.current = window.setTimeout(() => {
          pendingCallbackTimerRef.current = null
          drainCallbacksRef.current()
        }, 45)
      }
    }
  }

  function revealChat() {
    setPanel(true)
    setSettings(false)
    requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
  }

  function handleType(text: string) {
    const ids = new Set(latest.current.refs)
    const curWorks = latest.current.works
    // Keep inline @CODE tokens so multi-image instructions like "@IMG-01 ... @IMG-02" retain exact order!
    const normalized = text.replace(/@([^@，。！？、,\s]+)(?=[，。！？、,\s])/gu, (token, name: string) => {
      const matches = curWorks.filter(
        (w) => w.title === name || w.code.toLowerCase() === name.toLowerCase()
      )
      if (matches.length !== 1 || ids.size >= 12) return token
      ids.add(matches[0].id)
      return `@${matches[0].code}`
    })
    patchBoard({ draft: normalized, refs: [...ids] })
    const last = normalized.lastIndexOf('@')
    if (last >= 0 && !/[\s@]/.test(normalized.slice(last + 1))) {
      setPick(last)
      // Auto-scope second '@' to the most recently referenced container in the draft!
      const priorText = normalized.slice(0, last)
      const grpMatches = [...priorText.matchAll(/@(GRP-\d+)/gi)]
      if (grpMatches.length && !scopedContainerId) {
        const lastGrp = findContainerByRef(latest.current.containers, grpMatches[grpMatches.length - 1][1])
        if (lastGrp) setScopedContainerId(lastGrp.id)
      }
    } else {
      setPick(null)
      setScopedContainerId(undefined)
    }
    setCursor(0)
  }

  function insertMentionToken(token: string, extraRefIds: string[]) {
    const cur = latest.current
    const nextRefs = Array.from(new Set([...cur.refs, ...extraRefIds])).slice(0, 12)
    const baseDraft = pick === null ? (cur.draft ? `${cur.draft.trimEnd()} ` : '') : cur.draft.slice(0, pick)
    patchBoard({ refs: nextRefs, draft: `${baseDraft}@${token} ` })
    setPick(null)
    setScopedContainerId(undefined)
    setReaderState(undefined)
    revealChat()
  }

  function quote(w: Work) {
    if (busy) return
    if (refs.length >= 12 && !board.refs.includes(w.id)) {
      setNotice('一次最多引用 12 件作品。')
      return
    }
    setSelected(w.id)
    insertMentionToken(w.code, [w.id])
  }

  function quoteContainer(c: ImageContainer) {
    if (busy) return
    const memberIds = worksInContainer(latest.current, c.id).map((m) => m.id)
    setSelected(c.id)
    insertMentionToken(c.code, memberIds)
  }

  function quoteTemplate(t: PromptTemplate) {
    if (busy) return
    insertMentionToken(t.code, t.refWorkIds)
  }

  function importFiles(files: FileList | File[] | null, opts?: { folderName?: string }) {
    const items = files ? Array.from(files) : []
    if (!items.length || busy || locked) return
    void runAction('导入文件', async (signal) => {
      const res = await importFilesToBoard(items, signal, () => latest.current, commit, {
        folderName: opts?.folderName,
        autoGroupImages: true,
      })
      vp.fitItems(res.list, latest.current.containers)
      setSelected(res.firstId)
      if (res.containerId) setNotice('多张图片已自动归入图片容器')
      if (innerWidth <= 660) setPanel(false)
    })
  }

  function openArchiveForWork(w: Work, category: ArchiveCategory, slotIndex = 0) {
    if (w.kind !== 'image') return
    const slot = w.images[slotIndex] ?? w.images.find((s) => s.src)
    setArchiveModal({
      open: true,
      initial: {
        createNew: true,
        category,
        name: w.title,
        prompt: slot?.prompt || '',
        refWorkIds: [w.id],
        samples: slot?.src
          ? [{ id: slot.id, src: slot.src, title: w.title, prompt: slot.prompt || '', width: slot.width, height: slot.height }]
          : [],
      },
    })
  }

  function openArchiveForContainer(c: ImageContainer, category: ArchiveCategory) {
    const members = worksInContainer(latest.current, c.id).filter(
      (w): w is Extract<Work, { kind: 'image' }> => w.kind === 'image'
    )
    const samples = members.flatMap((w) => {
      const slot = w.images.find((s) => s.src)
      return slot
        ? [{ id: slot.id, src: slot.src, title: w.title, prompt: slot.prompt || '', width: slot.width, height: slot.height }]
        : []
    })
    const combinedPrompt = samples.map((s) => s.prompt.trim()).filter(Boolean)[0] || ''
    setArchiveModal({
      open: true,
      initial: {
        createNew: true,
        category,
        name: c.title,
        prompt: combinedPrompt,
        refWorkIds: members.map((m) => m.id),
        samples,
      },
    })
  }

  function buildAskUserHandler() {
    return (request: AskUserRequest, sig: AbortSignal) =>
      new Promise<AskUserAnswer>((resolve, reject) => {
        if (sig.aborted) {
          reject(new DOMException('Aborted', 'AbortError'))
          return
        }
        const onAbort = () => {
          setPendingAsk((cur) => (cur?.request.id === request.id ? undefined : cur))
          reject(new DOMException('Aborted', 'AbortError'))
        }
        sig.addEventListener('abort', onAbort, { once: true })
        setPanel(true)
        setPendingAsk({
          request,
          resolve: (answer) => {
            sig.removeEventListener('abort', onAbort)
            setPendingAsk(undefined)
            resolve(answer)
          },
        })
      })
  }

  function formatBatchCallbackPayload(batches: ImageBatchCompletion[]): {
    display: string
    prompt: string
    inspectCodes: string[]
    focusId?: string
  } {
    const allCompleted = batches.flatMap((b) => b.completed)
    const allFailed = batches.flatMap((b) => b.failed)
    const totalCancelled = batches.reduce((n, b) => n + b.cancelled, 0)
    const containers = [...new Set(batches.map((b) => b.containerCode).filter((x): x is string => !!x))]
    const inspectCodes = allCompleted.map((c) => c.workCode)
    const focusId = batches.at(-1)?.containerId ?? allCompleted[0]?.workId
    const latestContinuous = [...batches].reverse().find((b) => b.continuous)?.continuous

    let display = ''
    if (allCompleted.length === 1 && !allFailed.length) {
      display = `生图已完成 · ${inspectCodes[0]}`
    } else if (allCompleted.length > 0 && !allFailed.length) {
      display = `生图已完成 · ${allCompleted.length} 张（${inspectCodes.join('、')}）`
    } else {
      const displayParts: string[] = []
      if (allCompleted.length) displayParts.push(`完成 ${allCompleted.length} 张（${inspectCodes.join('、')}）`)
      if (allFailed.length) displayParts.push(`失败 ${allFailed.length} 张`)
      if (containers.length) displayParts.push(`容器 ${containers.join('、')}`)
      display = `生图回传 · ${displayParts.join(' · ') || '批次结束'}`
    }

    const lines: string[] = ['[生图完成回传]']
    if (allCompleted.length) {
      lines.push(
        `已完成 ${allCompleted.length} 张${containers.length ? `（容器 ${containers.join('、')}）` : ''}：`
      )
      for (const item of allCompleted) {
        const dims = item.width && item.height ? `${item.width}x${item.height}` : item.size
        const fallbackNote = item.fallbackFrom ? `，自愈切换自 ${item.fallbackFrom}` : ''
        lines.push(`- ${item.workCode}「${item.title}」（实际 ${dims}，目标 ${item.size}，模型 ${item.modelName}${fallbackNote}）`)
      }
    }
    if (allFailed.length) {
      lines.push(`失败 ${allFailed.length} 张：`)
      for (const f of allFailed) {
        lines.push(`- ${f.workCode}「${f.title}」：${f.error}`)
      }
    }
    if (totalCancelled > 0) {
      lines.push(`另已取消 ${totalCancelled} 张。`)
    }
    if (inspectCodes.length === 1) {
      lines.push(
        `请立即调用 view_canvas_image(codes=${JSON.stringify(inspectCodes)}, mode="single") 实际查看成品画面质量，并用简洁自然的话汇报验收结果。`
      )
    } else if (inspectCodes.length > 1) {
      lines.push(
        `请立即调用 view_canvas_image(codes=${JSON.stringify(inspectCodes)}, mode="contact_sheet") 批量查看全部成品并简短验收汇报。`
      )
    } else {
      lines.push('本批未能产出可用图片，请直面上述失败原因并告知用户下一步建议，不要盲目重试。')
    }
    if (latestContinuous) {
      if (latestContinuous.active && latestContinuous.wave < latestContinuous.maxWaves) {
        lines.push(
          `[持续生图进行中 · 第 ${latestContinuous.wave}/${latestContinuous.maxWaves} 轮 · 目标：${latestContinuous.goal}] 看图验收后，如未被用户叫停且仍需继续，请结合刚检查到的画面效果优化提示词并继续调用 image_gen 或 image_batch_workflow（保留 continuous=true）派发下一轮。`
        )
      } else {
        lines.push(
          `[持续生图已达本轮授权上限 · 第 ${latestContinuous.wave}/${latestContinuous.maxWaves} 轮] 看图验收后请简短总结成果并询问用户是否要继续下一批，本轮不再自动派发。`
        )
      }
    }
    return { display, prompt: lines.join('\n'), inspectCodes, focusId }
  }

  drainCallbacksRef.current = () => {
    if (task.current || pendingAsk || lockedRef.current || !pendingCallbacksRef.current.length) return
    const curModels = modelsRef.current
    const chatModel = curModels?.chatModel
    if (!chatModel) return
    const batches = pendingCallbacksRef.current.splice(0, pendingCallbacksRef.current.length)
    const payload = formatBatchCallbackPayload(batches)
    if (payload.focusId) vp.focusWork(payload.focusId)
    void runAction(
      payload.inspectCodes.length > 1 ? '批量查验刚生成的图片…' : '查验刚生成的图片…',
      (signal) =>
        sendWorkspaceTurn({
          user,
          chatModel,
          imageModel: curModels.imageModel,
          imageModels: curModels.bar.imageModels,
          imageHealth: imageHealthRef.current ?? undefined,
          effort: curModels.bar.preferences.effort,
          budget: curModels.bar.preferences.budget,
          refs: [],
          request: payload.prompt,
          systemCallbackDisplay: payload.display,
          autoInspectCallback: true,
          inspectCodes: payload.inspectCodes,
          imageJobManager: imageManagerRef.current ?? undefined,
          signal,
          getBoard: () => latest.current,
          commit,
          pushUndo: sync.pushUndo,
          flush,
          focusWork: vp.focusWork,
          fitWorks: (w) => vp.fitItems(w, latest.current.containers),
          askUser: buildAskUserHandler(),
          onLiveText: setLiveText,
          onLiveTools: setLiveTools,
          onLiveDraft: setLiveDraft,
          onLiveStats: setLiveStats,
          onPhase: (phase) =>
            setActivity((a) => (a ? { ...a, phase } : { phase, started: Date.now() })),
          onStatus: setJob,
        }),
      'send'
    )
  }

  function sendPromptText(customText?: string, customRefs?: Work[]) {
    const request = (customText ?? draft).trim()
    if (!request || busy || question) return
    if (containsCredential(request)) {
      setNotice('请移除密钥或兑换码再发送。')
      return
    }
    if (!models.chatModel) {
      setPanel(true)
      setNotice('请点击输入框下方「配置」选择对话模型。')
      return
    }
    const chosenRefs = customRefs ? [...customRefs] : [...refs]
    const chatModel = models.chatModel
    setPick(null)
    setScopedContainerId(undefined)
    void runAction(
      '正在发送请求…',
      (signal) =>
        sendWorkspaceTurn({
          user,
          chatModel,
          imageModel: models.imageModel,
          imageModels: models.bar.imageModels,
          imageHealth: imageHealthRef.current ?? undefined,
          effort: models.bar.preferences.effort,
          budget: models.bar.preferences.budget,
          refs: chosenRefs,
          request,
          imageJobManager: imageManagerRef.current ?? undefined,
          signal,
          getBoard: () => latest.current,
          commit,
          pushUndo: sync.pushUndo,
          flush,
          focusWork: vp.focusWork,
          fitWorks: (w) => vp.fitItems(w, latest.current.containers),
          askUser: buildAskUserHandler(),
          onLiveText: setLiveText,
          onLiveTools: setLiveTools,
          onLiveDraft: setLiveDraft,
          onLiveStats: setLiveStats,
          onPhase: (phase) =>
            setActivity((a) => (a ? { ...a, phase } : { phase, started: Date.now() })),
          onStatus: setJob,
        }),
      'send'
    )
  }

  function requestPermanentDelete(w: Work) {
    ask({
      title: '彻底删除作品？',
      label: '彻底删除',
      detail: `将永久删除「${w.code} · ${w.title}」及其图片数据，不会进入回收站且无法恢复。`,
      accept: () => {
        setReaderState(undefined)
        commit(permanentlyDeleteWork(latest.current, w.id), true)
        setSelected('')
        setNotice(`已彻底删除 ${w.code}`)
      },
    })
  }

  function handleCopyImage(w: Work) {
    if (w.kind !== 'image') return
    const src = w.images.find((s) => s.src)?.src
    if (!src) return
    void copyImageToClipboard(src)
      .then(() => setNotice(`已复制 ${w.code} 图片到剪贴板，可直接粘贴`))
      .catch((e) => setNotice(e instanceof Error ? e.message : '复制图片失败'))
  }

  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  const pasteHandlerRef = useRef<(e: ClipboardEvent) => void>(() => {})
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if (!active || e.isComposing || locked || document.querySelector('dialog[open]')) return
    if (e.key === 'Escape') {
      if (ctxMenu) { setCtxMenu(undefined); return }
      if (pick !== null) { setPick(null); setScopedContainerId(undefined); return }
      if (menu) { setMenu(false); return }
      if (renamingContainerId) { setRenamingContainerId(''); return }
      if (settings) { setSettings(false); return }
      if (innerWidth <= 660) {
        setPanel(false)
        setSettings(false)
        setPick(null)
        setScopedContainerId(undefined)
      }
      return
    }
    if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable]')) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !busy) {
      e.preventDefault()
      travel(e.shiftKey)
    }
  }
  pasteHandlerRef.current = (e: ClipboardEvent) => {
    if (active && !document.querySelector('dialog[open]') && e.clipboardData?.files.length) {
      e.preventDefault()
      importFiles(e.clipboardData.files)
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandlerRef.current(e)
    const onPaste = (e: ClipboardEvent) => pasteHandlerRef.current(e)
    window.addEventListener('paste', onPaste)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  return (
    <main
      className="film right-chat"
      style={{ '--rail-width': `${railWidth}px` } as React.CSSProperties}
      data-panel={panel}
      data-drop={dropping}
      onDragOver={(e) => { e.preventDefault(); if (!busy && !locked) setDropping(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropping(false) }}
      onDrop={(e) => {
        e.preventDefault()
        setDropping(false)
        if (busy || locked) return
        void extractDroppedFilesAndFolders(e.dataTransfer)
          .then(({ files, folderName }) => importFiles(files, { folderName }))
          .catch(() => setNotice('拖入素材读取失败，请重试。'))
      }}
    >
      <input
        hidden
        ref={imageInput}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => { importFiles(e.target.files); e.target.value = '' }}
      />
      <input
        hidden
        ref={fileInput}
        type="file"
        multiple
        accept={allowed}
        onChange={(e) => { importFiles(e.target.files); e.target.value = '' }}
      />
      <input
        hidden
        ref={videoInput}
        type="file"
        accept="video/*"
        onChange={(e) => {
          const picked = e.target.files?.[0]
          e.target.value = ''
          if (picked) setNotice('当前版本专注图片与文档创作，视频素材处理即将开放。')
        }}
      />
      <input
        hidden
        ref={restoreInput}
        type="file"
        accept=".json"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          ask({
            title: '导入画布',
            label: '确认导入',
            detail: '将替换当前画布作品与对话。可以撤销这次操作。',
            accept() {
              void runAction('导入画布', async (signal) => {
                if (file.size > 96 * 1024 * 1024) throw Error('画布文件过大。')
                let raw: unknown
                try {
                  raw = JSON.parse(await file.text())
                } catch {
                  throw Error('画布文件不是有效的 JSON 格式。')
                }
                if (!raw || typeof raw !== 'object') throw Error('请选择有效的 With 画布文件。')
                const next = fromDraft(raw)
                signal.throwIfAborted()
                imageManagerRef.current?.cancelAll({ silent: true })
                pendingCallbacksRef.current = []
                sync.data.current.conflict = false
                commit(next, true)
                vp.fitItems(next.works, next.containers)
                setSelected('')
                setRenamingContainerId('')
              })
            },
          })
        }}
      />
      {question && <Confirm question={question} dismiss={() => ask(undefined)} />}
      {panel && (
        <button
          type="button"
          aria-label="返回画布"
          className="canvas-scrim"
          onClick={() => {
            setPanel(false)
            setSettings(false)
            setPick(null)
            setScopedContainerId(undefined)
          }}
        />
      )}

      {/* Left / Main Infinite Canvas */}
      <WorkspaceCanvas
        stageRef={vp.stage}
        board={board}
        works={works}
        topWorks={freeWorks}
        containers={containers}
        templates={templates}
        trash={trash}
        trashDropActive={vp.trashDropActive}
        overlapTarget={vp.overlapTarget}
        wiring={vp.wiring}
        extractDrag={vp.extractDrag}
        resizingContainerId={vp.resizingContainerId}
        renamingContainerId={renamingContainerId}
        infoOpenFor={infoOpenFor}
        refIds={board.refs}
        selected={selected}
        view={vp.view}
        busy={busy}
        menu={menu}
        active={active}
        onPointerDown={vp.onPointerDown}
        onContainerResizePointerDown={vp.onContainerResizePointerDown}
        onResetContainerWidth={(id) => {
          patchBoard(
            {
              containers: (latest.current.containers ?? []).map((c) =>
                c.id === id ? { ...c, width: undefined, updatedAt: Date.now() } : c
              ),
            },
            true
          )
          setNotice('已恢复容器自动宽度排版')
        }}
        onMemberPointerDown={vp.onMemberPointerDown}
        onPortPointerDown={vp.onPortPointerDown}
        onPointerMove={vp.onPointerMove}
        onPointerUp={vp.onPointerUp}
        onLostCapture={vp.onLostCapture}
        onWheel={(deltaY, x, y) => vp.zoom(Math.exp(-deltaY * 0.0012), x, y)}
        onCanvasContext={(e, canvasX, canvasY) => {
          setCtxMenu({ kind: 'canvas', canvasX, canvasY, x: e.clientX, y: e.clientY })
        }}
        onOpen={(id) => setReaderState({ id })}
        onFocusWork={vp.focusWork}
        onRename={(id, title) =>
          patchBoard(
            { works: latest.current.works.map((w) => (w.id === id ? { ...w, title, updatedAt: Date.now() } : w)) },
            true
          )
        }
        onRenameContainer={(id, title) => {
          setRenamingContainerId('')
          tryCommit(() => commit(renameContainer(latest.current, id, title), true))
        }}
        onCancelRenameContainer={() => setRenamingContainerId('')}
        onQuote={quote}
        onQuoteContainer={quoteContainer}
        onQuoteTemplate={quoteTemplate}
        onEditTemplate={(t) => setArchiveModal({ open: true, initial: { id: t.id } })}
        onWorkContext={(e, w) => {
          if (busy) return
          e.preventDefault()
          e.stopPropagation()
          setSelected(w.id)
          setCtxMenu({ kind: 'work', work: w, x: e.clientX, y: e.clientY })
        }}
        onContainerContext={(e, c) => {
          if (busy) return
          e.preventDefault()
          e.stopPropagation()
          setSelected(c.id)
          setCtxMenu({ kind: 'container', container: c, x: e.clientX, y: e.clientY })
        }}
        onTemplateContext={(e, t) => {
          if (busy) return
          e.preventDefault()
          e.stopPropagation()
          setSelected(t.id)
          setCtxMenu({ kind: 'template', template: t, x: e.clientX, y: e.clientY })
        }}
        onUpdateFeedback={(workId, patch) => commit(updateImageFeedback(latest.current, workId, patch), false)}
        onUnlinkEdge={(sourceId, targetId) => {
          commit(unlinkWorks(latest.current, sourceId, targetId), true)
          setNotice('已断开连线')
        }}
        onOpenArchive={() => setArchiveModal({ open: true })}
        onRestoreTrash={(workId) => {
          tryCommit(() => {
            commit(restoreFromTrash(latest.current, workId), true)
            setNotice('已还原到画布')
          })
        }}
        onRestoreTrashGroup={(batch) => {
          tryCommit(() => {
            commit(restoreTrashGroup(latest.current, batch), true)
            setNotice('已整组还原原容器与顺序')
          })
        }}
        onPermanentDeleteTrash={(workId) => {
          const item = trash.find((t) => t.work.id === workId)
          if (item) requestPermanentDelete(item.work)
        }}
        onEmptyTrash={() => {
          ask({
            title: '清空回收站？',
            label: '确认清空',
            detail: `将彻底删除回收站中的 ${trash.length} 件作品，无法恢复。`,
            accept: () => {
              commit(emptyTrash(latest.current), true)
            },
          })
        }}
        onFit={() => vp.fitItems(works, containers, templates)}
        onToggleMenu={() => setMenu((v) => !v)}
        onCloseMenu={() => setMenu(false)}
        onExportJson={() => {
          setMenu(false)
          download(new Blob([JSON.stringify(board)], { type: 'application/json' }), 'Aieyra-workspace.json')
        }}
        onImportJson={() => { setMenu(false); restoreInput.current?.click() }}
        onResetCanvas={() => {
          setMenu(false)
          ask({
            title: '清空并重建画布',
            detail: '这会清空当前画布作品、容器、档案与对话记录。如需保留，请先导出画布。',
            label: '确认清空重建',
            accept() {
              imageManagerRef.current?.cancelAll({ silent: true })
              pendingCallbacksRef.current = []
              sync.data.current.conflict = false
              commit(emptyBoard(), true)
              setSelected('')
              setRenamingContainerId('')
              setNotice('')
              setPick(null)
              vp.fitItems([], [], [])
            },
          })
        }}
      />

      {/* Right-Hand Timeline Agent Sidebar */}
      <WorkspaceChat
        board={board}
        works={works}
        containers={containers}
        refs={refs}
        panel={panel}
        settings={settings}
        locked={locked}
        busy={busy}
        job={job}
        dirty={sync.dirty}
        saveError={sync.saveError}
        width={railWidth}
        active={active}
        models={models.bar}
        liveText={liveText}
        liveTools={liveTools}
        liveDraft={liveDraft}
        liveStats={liveStats}
        imageQueue={imageQueue}
        pendingAsk={pendingAsk?.request}
        onAnswerAsk={(ans) => pendingAsk?.resolve(ans)}
        onCancelImageJob={(jobId) => {
          if (imageManagerRef.current?.cancelJob(jobId)) {
            setNotice('已取消该生图任务，其余任务继续进行')
          }
        }}
        onCancelAllImageJobs={() => {
          const n = imageManagerRef.current?.cancelAll({ silent: true }) ?? 0
          pendingCallbacksRef.current = []
          if (n > 0) setNotice('已停止生图。已完成的图片已保留。')
        }}
        onStopContinuous={() => {
          if (imageManagerRef.current?.stopContinuous()) {
            setNotice('已停止持续续画，当前正在生成的图片会继续完成。')
          }
        }}
        pick={pick}
        cursor={cursor}
        mentionOptions={mentionOptions}
        scopedContainer={scopedContainer}
        composerRef={composerRef}
        onTogglePanel={() => { if (panel) { setPanel(false); setSettings(false) } else revealChat() }}
        onToggleSettings={() => setSettings((v) => !v)}
        onOpenGlobalProviders={() => tell('open-providers')}
        onClearDialogue={() =>
          ask({
            title: '清空对话记录',
            label: '确认清空',
            detail: '将清空右侧对话历史，左侧画布作品与容器保留不动。',
            accept: () => { patchBoard({ dialogue: [], refs: [] }, true); setSettings(false) },
          })
        }
        onType={handleType}
        onQuote={quote}
        onUnquote={(w) => patchBoard({ refs: board.refs.filter((id) => id !== w.id) })}
        onEnterMentionContainer={(c) => {
          setScopedContainerId(c.id)
          setCursor(0)
          if (pick !== null) patchBoard({ draft: draft.slice(0, pick + 1) })
        }}
        onBackMentionRoot={() => {
          setScopedContainerId(undefined)
          setCursor(0)
        }}
        onSelectMentionContainer={quoteContainer}
        onSelectMentionTemplate={quoteTemplate}
        onMention={() => {
          if (pick !== null) {
            patchBoard({ draft: draft.slice(0, pick) })
            setPick(null)
            setScopedContainerId(undefined)
          } else {
            handleType(draft + '@')
          }
          composerRef.current?.focus()
        }}
        onAttachKind={(kind) => {
          if (kind === 'image') imageInput.current?.click()
          else if (kind === 'video') videoInput.current?.click()
          else fileInput.current?.click()
        }}
        onSend={() => sendPromptText()}
        onStop={() => task.current?.abort()}
        onCursor={setCursor}
        onFocusWork={vp.focusWork}
        onOpenWork={(id) => setReaderState({ id })}
        onResizeWidth={setRailWidth}
      />

      {ctxMenu && (
        <CanvasContextMenu
          target={ctxMenu}
          containers={containers}
          onClose={() => setCtxMenu(undefined)}
          onOpenWork={(w) => setReaderState({ id: w.id })}
          onOpenWorkInfo={(w) => setInfoOpenFor((prev) => ({ workId: w.id, signal: (prev?.signal ?? 0) + 1 }))}
          onQuoteWork={quote}
          onCopyWork={handleCopyImage}
          onArchiveWork={(w, cat) => openArchiveForWork(w, cat)}
          onExportWork={(w, fmt) =>
            void runAction('导出 ' + w.title, (signal) => exportWork(w, signal, setJob, fmt, 0), 'export')
          }
          onMoveToContainer={(workId, cid) => commit(moveWorksToContainer(latest.current, [workId], cid), true)}
          onNewContainerWithWork={(workId) => {
            tryCommit(() => {
              const w = works.find((x) => x.id === workId)
              const created = createContainer(latest.current, w ? `${w.title.slice(0, 20)} · 集合` : '', {
                x: w?.x,
                y: w?.y,
                workIds: [workId],
              })
              commit(created.board, true)
              setSelected(created.container.id)
            })
          }}
          onTrashWork={(w) => {
            commit(moveWorkToTrash(latest.current, w.id), true)
            setNotice(`已将 ${w.code} 移入回收站`)
          }}
          onDeleteWork={requestPermanentDelete}
          onRenameContainer={(c) => setRenamingContainerId(c.id)}
          onQuoteContainer={quoteContainer}
          onArchiveContainer={(c, cat) => openArchiveForContainer(c, cat)}
          onDissolveContainer={(c) => {
            commit(dissolveContainer(latest.current, c.id), true)
            if (renamingContainerId === c.id) setRenamingContainerId('')
          }}
          onTrashContainer={(c) => {
            commit(moveContainerToTrash(latest.current, c.id), true)
            if (renamingContainerId === c.id) setRenamingContainerId('')
            setNotice(`已将容器 ${c.code} 整组移入回收站`)
          }}
          onEditTemplate={(t) => setArchiveModal({ open: true, initial: { id: t.id } })}
          onQuoteTemplate={quoteTemplate}
          onDeleteTemplate={(t) => {
            commit(deletePromptTemplate(latest.current, t.id), true)
            setNotice(`已删除 ${t.code}`)
          }}
          onCreateContainerAt={(canvasX, canvasY) => {
            tryCommit(() => {
              const created = createContainer(latest.current, '', { x: canvasX, y: canvasY })
              commit(created.board, true)
              setSelected(created.container.id)
            })
          }}
          onCreateCharacterAt={(canvasX, canvasY) => {
            setArchiveModal({ open: true, initial: { createNew: true, category: 'character', x: canvasX, y: canvasY } })
          }}
          onOrganizeBoard={() => {
            const next = organizeBoard(latest.current)
            commit(next, true)
            vp.fitItems(next.works, next.containers, next.templates)
          }}
          onFitBoard={() => vp.fitItems(works, containers, templates)}
        />
      )}

      {(notice || sync.saveError || (busy && !panel)) && (
        <div role="status" className="film-toast">
          {busy && <LoaderCircle />}
          {busy ? job : sync.saveError || notice}
          {!busy && sync.saveError && (
            <button
              type="button"
              onClick={() => { sync.data.current.conflict = false; void flush() }}
            >
              重试保存
            </button>
          )}
          {busy ? (
            <button type="button" aria-label="停止任务" onClick={() => task.current?.abort()}>
              <Square />
            </button>
          ) : (
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => { setNotice(''); sync.reportSaveError('') }}
            >
              <X />
            </button>
          )}
        </div>
      )}

      {openWork && openWork.kind === 'image' && (
        <BuiltinImageViewer
          key={openWork.id}
          work={openWork}
          disabled={busy}
          onClose={() => setReaderState(undefined)}
          onQuote={() => quote(openWork)}
          onTrash={() => {
            setReaderState(undefined)
            commit(moveWorkToTrash(latest.current, openWork.id), true)
            setNotice(`已将 ${openWork.code} 移入回收站`)
          }}
          onExport={(mode?: ExportImageFormat, imgIndex?: number) =>
            void runAction(
              '导出 ' + openWork.title,
              (signal) => exportWork(openWork, signal, setJob, mode, imgIndex),
              'export'
            )
          }
          onCreateTemplate={(slotIndex) => openArchiveForWork(openWork, 'character', slotIndex)}
          onUpdateFeedback={(slotIndex, patch) =>
            commit(updateImageFeedback(latest.current, openWork.id, patch, slotIndex), false)
          }
        />
      )}

      {openWork && openWork.kind !== 'image' && (
        <Reader
          key={openWork.id}
          work={openWork}
          initialEdit={readerState?.edit}
          close={() => setReaderState(undefined)}
          quote={() => quote(openWork)}
          remove={() => {
            setReaderState(undefined)
            commit(moveWorkToTrash(latest.current, openWork.id), true)
            setSelected('')
          }}
          save={(mode?: 'txt' | 'md' | ExportImageFormat, imgIndex?: number) =>
            void runAction(
              '导出 ' + openWork.title,
              (signal) => exportWork(openWork, signal, setJob, mode, imgIndex),
              'export'
            )
          }
          updateDocument={(nextTitle, nextPages) => {
            if (openWork.kind !== 'document') return
            const safeTitle = clean(nextTitle, 90, true)
            const cur = latest.current
            patchBoard(
              {
                works: cur.works.map((w) =>
                  w.id === openWork.id && w.kind === 'document'
                    ? { ...w, title: safeTitle, pages: nextPages, revision: w.revision + 1, updatedAt: Date.now() }
                    : w
                ),
              },
              true
            )
          }}
          disabled={busy}
        />
      )}

      {archiveModal && (
        <ArchiveLibraryDialog
          templates={templates}
          folders={archiveFolders}
          works={works}
          initial={archiveModal.initial}
          onClose={() => setArchiveModal(undefined)}
          onSave={(input) => {
            const saved = savePromptTemplate(latest.current, {
              ...input,
              ...(archiveModal.initial?.x !== undefined && !input.id
                ? { x: archiveModal.initial.x, y: archiveModal.initial.y }
                : {}),
            })
            commit(saved.board, true)
            if (saved.template.x !== undefined) vp.focusWork(saved.template.id)
            setNotice(`已存档：${saved.template.code} · ${saved.template.name}`)
          }}
          onDelete={(id) => {
            commit(deletePromptTemplate(latest.current, id), true)
            setNotice('已删除档案卡')
          }}
          onDeployToCanvas={(tpl) => {
            tryCommit(() => {
              const deployed = deployArchiveToCanvas(latest.current, tpl.id)
              commit(deployed.board, true)
              vp.focusWork(deployed.focusId)
              setNotice(`已放入画布：${tpl.name}`)
            })
          }}
          onUseTemplate={quoteTemplate}
          onAddFolder={(name) => tryCommit(() => commit(addArchiveFolder(latest.current, name), false))}
          onDeleteFolder={(name) => commit(deleteArchiveFolder(latest.current, name), false)}
        />
      )}
    </main>
  )
}

const mount = document.getElementById('studio')!
mount.id = 'film-root'
createRoot(mount).render(<Boot />)
