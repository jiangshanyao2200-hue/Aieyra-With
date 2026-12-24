import type { Model } from '@/features/workbench/session'
import { executeImage26Tasks, type ImageModelHealthTracker, type PlannedImage26Task } from '../image-gen-26'
import type { Board, ImageSlot } from '../works'
import { extractErrorDigest, reportAgentDiagnostic } from '../agent-report'

export type ImageJobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled'

export type ImageJobEntry = {
  id: string
  batchId: string
  workId: string
  workCode: string
  slotIndex: number
  title: string
  prompt: string
  size: string
  modelName: string
  fallbackFrom?: string
  containerId?: string
  containerCode?: string
  status: ImageJobStatus
  createdAt: number
  startedAt?: number
  finishedAt?: number
  error?: string
  width?: number
  height?: number
}

export type ContinuousGenerationState = {
  active: boolean
  goal: string
  wave: number
  maxWaves: number
  startedAt: number
}

export type ImageBatchCompletion = {
  batchId: string
  title: string
  containerId?: string
  containerCode?: string
  completed: Array<{
    jobId: string
    workId: string
    workCode: string
    title: string
    size: string
    width?: number
    height?: number
    modelName: string
    fallbackFrom?: string
  }>
  failed: Array<{
    jobId: string
    workId: string
    workCode: string
    title: string
    error: string
  }>
  cancelled: number
  autoInspect: boolean
  continuous?: ContinuousGenerationState
}

export type ImageQueueSnapshot = {
  jobs: ImageJobEntry[]
  activeCount: number
  runningCount: number
  queuedCount: number
  completedInWave: number
  totalInWave: number
  continuous: ContinuousGenerationState | null
}

export type EnqueueImageJobInput = {
  user: number
  model: Model
  fallbackModels?: Model[]
  healthTracker?: ImageModelHealthTracker
  task: PlannedImage26Task
  referenceImages: string[]
  workId: string
  workCode: string
  slotIndex: number
  title: string
  containerId?: string
  containerCode?: string
  createdContainerId?: string
}

type InternalJob = {
  entry: ImageJobEntry
  input: EnqueueImageJobInput
  controller?: AbortController
}

type InternalBatch = {
  id: string
  title: string
  containerId?: string
  containerCode?: string
  createdContainerIds: Set<string>
  boardBefore: Board
  jobIds: string[]
  autoInspect: boolean
  sealed: boolean
  settled: boolean
}

export type WorkspaceImageJobManagerOptions = {
  concurrency?: number
  getBoard: () => Board
  commit: (next: Board, recordUndo?: boolean) => void
  pushUndo?: (snapshot: Board) => void
  flush: (required?: boolean) => Promise<void>
  onBatchSettled?: (completion: ImageBatchCompletion) => void
}

const DEFAULT_CONCURRENCY = 3
const MAX_CONTINUOUS_WAVES = 10

export class WorkspaceImageJobManager {
  private readonly concurrency: number
  private readonly opts: WorkspaceImageJobManagerOptions
  private readonly jobs = new Map<string, InternalJob>()
  private readonly batches = new Map<string, InternalBatch>()
  private readonly queue: string[] = []
  private readonly listeners = new Set<(snap: ImageQueueSnapshot) => void>()
  private running = 0
  private jobSeq = 0
  private batchSeq = 0
  private disposed = false
  private continuous: ContinuousGenerationState | null = null

  constructor(opts: WorkspaceImageJobManagerOptions) {
    this.opts = opts
    this.concurrency = Math.max(1, Math.min(6, opts.concurrency ?? DEFAULT_CONCURRENCY))
  }

  subscribe(listener: (snap: ImageQueueSnapshot) => void): () => void {
    this.listeners.add(listener)
    listener(this.getSnapshot())
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot(): ImageQueueSnapshot {
    const all = Array.from(this.jobs.values()).map((j) => ({ ...j.entry }))
    let activeCount = 0
    let runningCount = 0
    let queuedCount = 0
    for (const j of all) {
      if (j.status === 'running') {
        runningCount++
        activeCount++
      } else if (j.status === 'queued') {
        queuedCount++
        activeCount++
      }
    }
    let completedInWave = 0
    let totalInWave = 0
    for (const batch of this.batches.values()) {
      if (batch.settled) continue
      for (const id of batch.jobIds) {
        const job = this.jobs.get(id)
        if (!job) continue
        totalInWave++
        if (job.entry.status === 'done') completedInWave++
      }
    }
    return {
      jobs: all.slice(-24),
      activeCount,
      runningCount,
      queuedCount,
      completedInWave,
      totalInWave,
      continuous: this.continuous ? { ...this.continuous } : null,
    }
  }

  private emit(): void {
    const snap = this.getSnapshot()
    for (const listener of this.listeners) {
      try {
        listener(snap)
      } catch {
        // Ignore subscriber UI errors
      }
    }
  }

  nextBatchId(): string {
    this.batchSeq++
    return `BATCH-${String(this.batchSeq).padStart(2, '0')}`
  }

  configureContinuous(goal: string, maxWaves = 4): ContinuousGenerationState {
    const cleanGoal = goal.trim().slice(0, 240) || '按用户要求持续创作与优化画面'
    const capped = Math.max(1, Math.min(MAX_CONTINUOUS_WAVES, Math.round(maxWaves || 4)))
    if (this.continuous?.active) {
      this.continuous = {
        ...this.continuous,
        goal: cleanGoal || this.continuous.goal,
        wave: this.continuous.wave + 1,
        maxWaves: Math.max(this.continuous.maxWaves, capped),
      }
    } else {
      this.continuous = {
        active: true,
        goal: cleanGoal,
        wave: 1,
        maxWaves: capped,
        startedAt: Date.now(),
      }
    }
    this.emit()
    return { ...this.continuous }
  }

  stopContinuous(): boolean {
    if (!this.continuous?.active) return false
    this.continuous = null
    this.emit()
    return true
  }

  getContinuous(): ContinuousGenerationState | null {
    return this.continuous ? { ...this.continuous } : null
  }

  enqueueBatch(params: {
    batchId?: string
    title: string
    boardBefore: Board
    items: EnqueueImageJobInput[]
    containerId?: string
    containerCode?: string
    createdContainerId?: string
    autoInspect?: boolean
    sealImmediately?: boolean
  }): { batchId: string; jobs: ImageJobEntry[] } {
    if (this.disposed) throw Error('生图任务管理器已关闭。')
    const batchId = params.batchId || this.nextBatchId()
    let batch = this.batches.get(batchId)
    if (!batch || batch.settled) {
      batch = {
        id: batchId,
        title: params.title,
        containerId: params.containerId,
        containerCode: params.containerCode,
        createdContainerIds: new Set(params.createdContainerId ? [params.createdContainerId] : []),
        boardBefore: params.boardBefore,
        jobIds: [],
        autoInspect: params.autoInspect !== false,
        sealed: !!params.sealImmediately,
        settled: false,
      }
      this.batches.set(batchId, batch)
    } else {
      if (params.containerId && !batch.containerId) batch.containerId = params.containerId
      if (params.containerCode && !batch.containerCode) batch.containerCode = params.containerCode
      if (params.createdContainerId) batch.createdContainerIds.add(params.createdContainerId)
      if (params.sealImmediately) batch.sealed = true
    }

    const created: ImageJobEntry[] = []
    const now = Date.now()
    for (const input of params.items) {
      this.jobSeq++
      const id = `JOB-${String(this.jobSeq).padStart(2, '0')}`
      const entry: ImageJobEntry = {
        id,
        batchId,
        workId: input.workId,
        workCode: input.workCode,
        slotIndex: input.slotIndex,
        title: input.title,
        prompt: input.task.prompt,
        size: input.task.size,
        modelName: input.model.name,
        containerId: input.containerId,
        containerCode: input.containerCode,
        status: 'queued',
        createdAt: now,
      }
      if (input.createdContainerId) batch.createdContainerIds.add(input.createdContainerId)
      this.jobs.set(id, { entry, input })
      batch.jobIds.push(id)
      this.queue.push(id)
      created.push({ ...entry })
    }

    this.emit()
    this.pump()
    return { batchId, jobs: created }
  }

  sealBatch(batchId: string): void {
    const batch = this.batches.get(batchId)
    if (!batch || batch.settled) return
    batch.sealed = true
    this.checkBatchSettled(batch)
  }

  cancelJob(jobId: string): boolean {
    const job = this.jobs.get(jobId)
    if (!job || (job.entry.status !== 'queued' && job.entry.status !== 'running')) return false
    const idx = this.queue.indexOf(jobId)
    if (idx >= 0) this.queue.splice(idx, 1)
    const wasRunning = job.entry.status === 'running'
    job.entry.status = 'cancelled'
    job.entry.finishedAt = Date.now()
    job.controller?.abort()
    this.pruneSlot(job.input.workId, job.input.slotIndex)
    void this.opts.flush(false)
    this.emit()
    if (!wasRunning) {
      const batch = this.batches.get(job.entry.batchId)
      if (batch) this.checkBatchSettled(batch)
    }
    return true
  }

  cancelAll(opts?: { silent?: boolean }): number {
    this.continuous = null
    let cancelled = 0
    this.queue.length = 0
    for (const job of this.jobs.values()) {
      if (job.entry.status === 'queued' || job.entry.status === 'running') {
        job.entry.status = 'cancelled'
        job.entry.finishedAt = Date.now()
        job.controller?.abort()
        this.pruneSlot(job.input.workId, job.input.slotIndex)
        cancelled++
      }
    }
    for (const batch of this.batches.values()) {
      if (!batch.settled) {
        this.cleanupEmptyContainers(batch)
        batch.sealed = true
        if (opts?.silent) {
          batch.settled = true
        } else {
          this.checkBatchSettled(batch)
        }
      }
    }
    void this.opts.flush(false)
    this.emit()
    return cancelled
  }

  dispose(): void {
    this.disposed = true
    this.cancelAll({ silent: true })
    this.listeners.clear()
  }

  private pump(): void {
    if (this.disposed) return
    while (this.running < this.concurrency && this.queue.length > 0) {
      const jobId = this.queue.shift()!
      const job = this.jobs.get(jobId)
      if (!job || job.entry.status !== 'queued') continue
      this.running++
      void this.runOne(job)
    }
  }

  private patchSlot(workId: string, slotIndex: number, patch: Partial<ImageSlot>, slotId?: string): void {
    const cur = this.opts.getBoard()
    const target = cur.works.find((w) => w.id === workId)
    if (!target || target.kind !== 'image') return
    const resolvedIdx =
      slotId ? target.images.findIndex((s) => s.id === slotId) : slotIndex
    const finalIdx = resolvedIdx >= 0 ? resolvedIdx : target.images.findIndex((s) => !s.src && s.status === 'generating')
    if (finalIdx < 0) return
    const works = cur.works.map((w) => {
      if (w.id !== workId || w.kind !== 'image') return w
      return {
        ...w,
        images: w.images.map((s, i) => (i === finalIdx ? { ...s, ...patch } : s)),
        updatedAt: Date.now(),
      }
    })
    this.opts.commit({ ...cur, works }, false)
  }

  private pruneSlot(workId: string, slotIndex: number, slotId?: string): void {
    const cur = this.opts.getBoard()
    const target = cur.works.find((w) => w.id === workId)
    if (!target || target.kind !== 'image') return
    const remaining = target.images.filter((s, i) => {
      const match = slotId ? s.id === slotId : i === slotIndex
      return !(match && !s.src)
    })
    if (!remaining.length) {
      this.opts.commit(
        {
          ...cur,
          works: cur.works.filter((w) => w.id !== workId),
          refs: cur.refs.filter((id) => id !== workId),
        },
        false
      )
      return
    }
    if (remaining.length !== target.images.length) {
      this.opts.commit(
        {
          ...cur,
          works: cur.works.map((w) =>
            w.id === workId && w.kind === 'image' ? { ...w, images: remaining, updatedAt: Date.now() } : w
          ),
        },
        false
      )
    }
  }

  private cleanupEmptyContainers(batch: InternalBatch): void {
    if (!batch.createdContainerIds.size) return
    const cur = this.opts.getBoard()
    if (!cur.containers?.length) return
    const removable = new Set<string>()
    for (const cid of batch.createdContainerIds) {
      const hasMembers = cur.works.some((w) => w.containerId === cid)
      if (!hasMembers) removable.add(cid)
    }
    if (!removable.size) return
    const nextContainers = cur.containers.filter((c) => !removable.has(c.id))
    this.opts.commit(
      { ...cur, containers: nextContainers.length ? nextContainers : undefined },
      false
    )
  }

  private async runOne(job: InternalJob): Promise<void> {
    const controller = new AbortController()
    job.controller = controller
    job.entry.status = 'running'
    job.entry.startedAt = Date.now()
    this.emit()

    const isCancelled = () =>
      this.disposed || controller.signal.aborted || (job.entry.status as ImageJobStatus) === 'cancelled'
    try {
      const { results, errors } = await executeImage26Tasks({
        user: job.input.user,
        model: job.input.model,
        tasks: [job.input.task],
        referenceImages: job.input.referenceImages,
        fallbackModels: job.input.fallbackModels,
        healthTracker: job.input.healthTracker,
        signal: controller.signal,
        onFallback: (from, to) => {
          job.entry.fallbackFrom = from.name
          job.entry.modelName = to.name
          this.emit()
        },
      })
      const initWork = this.opts.getBoard().works.find((w) => w.id === job.input.workId)
      const slotId = initWork?.kind === 'image' ? initWork.images[job.input.slotIndex]?.id : undefined
      if (isCancelled()) {
        this.pruneSlot(job.input.workId, job.input.slotIndex, slotId)
      } else if (results[0]) {
        const done = results[0]
        job.entry.status = 'done'
        job.entry.finishedAt = Date.now()
        job.entry.width = done.width
        job.entry.height = done.height
        job.entry.modelName = done.meta.model
        if (done.fallbackFrom) job.entry.fallbackFrom = done.fallbackFrom
        this.patchSlot(
          job.input.workId,
          job.input.slotIndex,
          {
            src: done.src,
            width: done.width,
            height: done.height,
            revisedPrompt: done.revisedPrompt,
            status: 'ready',
            meta: done.meta,
          },
          slotId
        )
        await this.opts.flush(false)
      } else {
        const msg = errors[0]?.message || '图片生成未完成。'
        job.entry.status = 'error'
        job.entry.finishedAt = Date.now()
        job.entry.error = msg
        const diag = extractErrorDigest(errors[0] || new Error(msg))
        if (!diag.ignore) {
          reportAgentDiagnostic({
            module: 'workspace-image',
            errorCode: diag.code,
            title: `生图执行失败 (${job.entry.modelName})`,
            detail: `size=${job.entry.size} ${diag.message}`,
          })
        }
        this.pruneSlot(job.input.workId, job.input.slotIndex, slotId)
        await this.opts.flush(false)
      }
    } catch (err) {
      if (isCancelled()) {
        job.entry.status = 'cancelled'
        job.entry.finishedAt = Date.now()
        this.pruneSlot(job.input.workId, job.input.slotIndex)
      } else {
        job.entry.status = 'error'
        job.entry.finishedAt = Date.now()
        job.entry.error = err instanceof Error ? err.message : '生图执行失败。'
        const diag = extractErrorDigest(err)
        if (!diag.ignore) {
          reportAgentDiagnostic({
            module: 'workspace-image',
            errorCode: diag.code,
            title: `生图通道异常 (${job.entry.modelName})`,
            detail: `size=${job.entry.size} ${diag.message}`,
          })
        }
        this.pruneSlot(job.input.workId, job.input.slotIndex)
      }
      void this.opts.flush(false)
    } finally {
      job.controller = undefined
      this.running = Math.max(0, this.running - 1)
      this.emit()
      const batch = this.batches.get(job.entry.batchId)
      if (batch) this.checkBatchSettled(batch)
      this.pump()
    }
  }

  private checkBatchSettled(batch: InternalBatch): void {
    if (this.disposed || batch.settled || !batch.sealed) return
    const entries = batch.jobIds
      .map((id) => this.jobs.get(id)?.entry)
      .filter((e): e is ImageJobEntry => !!e)
    if (!entries.length) {
      batch.settled = true
      return
    }
    const stillActive = entries.some((e) => e.status === 'queued' || e.status === 'running')
    if (stillActive) return

    batch.settled = true
    this.cleanupEmptyContainers(batch)

    const completed: ImageBatchCompletion['completed'] = []
    const failed: ImageBatchCompletion['failed'] = []
    let cancelled = 0

    for (const e of entries) {
      if (e.status === 'done') {
        completed.push({
          jobId: e.id,
          workId: e.workId,
          workCode: e.workCode,
          title: e.title,
          size: e.size,
          width: e.width,
          height: e.height,
          modelName: e.modelName,
          ...(e.fallbackFrom ? { fallbackFrom: e.fallbackFrom } : {}),
        })
      } else if (e.status === 'error') {
        failed.push({
          jobId: e.id,
          workId: e.workId,
          workCode: e.workCode,
          title: e.title,
          error: e.error || '生成失败',
        })
      } else if (e.status === 'cancelled') {
        cancelled++
      }
    }

    if (completed.length > 0) {
      this.opts.pushUndo?.(batch.boardBefore)
      void this.opts.flush(false)
    }

    // Auto-clear continuous flag once max waves reached or all items cancelled
    let continuousSnap = this.continuous ? { ...this.continuous } : undefined
    if (continuousSnap && cancelled === entries.length) {
      this.continuous = null
      continuousSnap = undefined
    } else if (continuousSnap && continuousSnap.wave >= continuousSnap.maxWaves) {
      continuousSnap = { ...continuousSnap, active: false }
      this.continuous = null
    }

    this.emit()

    // Don't wake Agent if user explicitly cancelled every job in the batch
    if (completed.length === 0 && failed.length === 0) return

    this.opts.onBatchSettled?.({
      batchId: batch.id,
      title: batch.title,
      containerId: batch.containerId,
      containerCode: batch.containerCode,
      completed,
      failed,
      cancelled,
      autoInspect: batch.autoInspect,
      ...(continuousSnap ? { continuous: continuousSnap } : {}),
    })
  }
}
