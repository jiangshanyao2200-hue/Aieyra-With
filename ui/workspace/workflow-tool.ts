import {
  executeImage26Tasks,
  planWorkspaceImageTasks,
  resolveImageModelFromPool,
  type Image26AspectRatio,
  type Image26Background,
  type Image26Complexity,
  type Image26Format,
  type Image26InputFidelity,
  type Image26Moderation,
  type Image26Operation,
  type Image26Quality,
  type Image26Resolution,
} from '../image-gen-26'
import { addWork, clean, workFeedback, type ImageSlot } from '../works'
import type { WorkspaceToolContext, WorkspaceToolResult } from '../workspace-tools'
import type { EnqueueImageJobInput } from './image-jobs'
import {
  createContainer,
  deletePromptTemplate,
  findContainerByRef,
  findTemplateByRef,
  savePromptTemplate,
  worksInContainer,
} from './board-ops'
import {
  buildImageDigest,
  formatImageDigestLine,
  makeAnnotatedContactSheet,
  renderCanvasOverview,
  type SheetItem,
} from './canvas-render'
import { drawingSources, inferRequestedAspectRatio } from './image-targets'

type BatchItemInput = {
  title?: string
  prompt: string
  model?: string
  group?: string
  operation?: Image26Operation
  source_codes?: string[]
  aspect_ratio?: Image26AspectRatio
  size?: string
  resolution?: Image26Resolution
  quality?: Image26Quality
  complexity?: Image26Complexity
  output_format?: Image26Format
  background?: Image26Background
  input_fidelity?: Image26InputFidelity
  moderation?: Image26Moderation
}

export async function runImageBatchWorkflow(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): Promise<WorkspaceToolResult> {
  const pool = ctx.imageModels?.length ? ctx.imageModels : ctx.imageModel ? [ctx.imageModel] : []
  const batchDefaultModel = resolveImageModelFromPool(
    pool,
    ctx.imageModel,
    typeof args.model === 'string' ? args.model : undefined,
    typeof args.group === 'string' ? args.group : undefined
  )
  if (!batchDefaultModel?.name?.trim()) {
    const err = '未选择生图模型，请先在输入框下方「配置」中选择生图模型。'
    return { ok: false, output: JSON.stringify({ ok: false, error: err }), summary: err }
  }
  if (!Array.isArray(args.items) || !args.items.length || args.items.length > 12) {
    const err = '工作流 items 须包含 1–12 项批量绘图任务。'
    return { ok: false, output: JSON.stringify({ ok: false, error: err }), summary: err }
  }

  const boardBefore = ctx.getBoard()
  const items = args.items as BatchItemInput[]
  // Pre-validate every item's targets before creating any container or submitting billable calls.
  for (const item of items) {
    drawingSources(boardBefore, item.source_codes, ctx, true)
  }
  const batchTitle = clean(
    typeof args.title === 'string' && args.title.trim() ? args.title : `工作流批次 · ${items.length} 张`,
    90,
    true
  )
  let targetContainerId: string | undefined
  let targetContainerCode: string | undefined

  if (typeof args.target_container_code === 'string' && args.target_container_code.trim()) {
    const existing = findContainerByRef(boardBefore.containers, args.target_container_code)
    if (existing) {
      targetContainerId = existing.id
      targetContainerCode = existing.code
    }
  }
  let createdNewContainer = false
  if (!targetContainerId && items.length >= 2) {
    const created = createContainer(ctx.getBoard(), batchTitle)
    ctx.commit(created.board, false)
    targetContainerId = created.container.id
    targetContainerCode = created.container.code
    createdNewContainer = true
  }

  // Decoupled async background batch dispatch: enqueue all N items to run in parallel in the background!
  if (ctx.imageJobManager) {
    const curBoard = ctx.getBoard()
    const nextWorks = [...curBoard.works]
    const enqueueItems: EnqueueImageJobInput[] = []
    const createdWorks: Array<{ id: string; code: string; title: string }> = []
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      const itemTitle = clean(item.title?.trim() || `${batchTitle} #${i + 1}`, 90, true)
      const { sources, images: refImages } = drawingSources(curBoard, item.source_codes, ctx, true)
      const itemModel =
        resolveImageModelFromPool(pool, batchDefaultModel, item.model, item.group) ?? batchDefaultModel
      const requestedRatio =
        (item.aspect_ratio as Image26AspectRatio | undefined) ??
        (!item.size ? inferRequestedAspectRatio(ctx.request) : undefined)
      const tasks = planWorkspaceImageTasks(itemModel, {
        operation: item.operation ?? (refImages.length ? 'edit' : 'generate'),
        prompt: String(item.prompt ?? ''),
        title: itemTitle,
        size: item.size,
        aspect_ratio: requestedRatio,
        resolution: item.resolution,
        quality: item.quality,
        complexity: item.complexity,
        output_format: item.output_format,
        background: item.background,
        input_fidelity: item.input_fidelity,
        moderation: item.moderation,
        count: 1,
        referenceImages: refImages,
      })
      const slot: ImageSlot = {
        id: crypto.randomUUID(),
        src: '',
        prompt: tasks[0].prompt,
        label: itemTitle,
        status: 'generating',
        meta: {
          model: itemModel.name,
          group: itemModel.group,
          size: tasks[0].size,
          quality: tasks[0].quality,
          ...(tasks[0].complexity ? { complexity: tasks[0].complexity } : {}),
          format: tasks[0].format,
          ...(tasks[0].background ? { background: tasks[0].background } : {}),
          ...(tasks[0].inputFidelity ? { inputFidelity: tasks[0].inputFidelity } : {}),
        },
      }
      const work = addWork(
        nextWorks,
        itemTitle,
        { kind: 'image', images: [slot], operation: tasks[0].operation },
        {
          sourceIds: sources.map((s) => s.id),
          anchor: sources[0] ? { x: sources[0].x, y: sources[0].y } : undefined,
        }
      )
      if (targetContainerId) work.containerId = targetContainerId
      ctx.knownWorkCodes?.set(work.code.toUpperCase(), work.id)
      createdWorks.push({ id: work.id, code: work.code, title: itemTitle })
      enqueueItems.push({
        user: ctx.user,
        model: itemModel,
        fallbackModels: pool,
        healthTracker: ctx.imageHealth,
        task: tasks[0],
        referenceImages: refImages,
        workId: work.id,
        workCode: work.code,
        slotIndex: 0,
        title: itemTitle,
        containerId: targetContainerId,
        containerCode: targetContainerCode,
        createdContainerId: createdNewContainer ? targetContainerId : undefined,
      })
    }
    ctx.commit({ ...curBoard, works: nextWorks }, false)
    await ctx.flush(true)
    ctx.signal.throwIfAborted()
    ctx.focusWork(targetContainerId ?? createdWorks[0].id)
    ctx.onPhase?.('draw')

    const continuousState =
      args.continuous === true
        ? ctx.imageJobManager.configureContinuous(
            typeof args.continuous_goal === 'string' && args.continuous_goal.trim()
              ? args.continuous_goal
              : ctx.request || batchTitle,
            typeof args.max_waves === 'number' ? args.max_waves : 4
          )
        : undefined
    const dispatched = ctx.imageJobManager.enqueueBatch({
      batchId: ctx.turnBatchId,
      title: batchTitle,
      boardBefore,
      items: enqueueItems,
      containerId: targetContainerId,
      containerCode: targetContainerCode,
      createdContainerId: createdNewContainer ? targetContainerId : undefined,
      autoInspect: args.verify_contact_sheet !== false,
      sealImmediately: !ctx.turnBatchId,
    })
    return {
      ok: true,
      workIds: createdWorks.map((w) => w.id),
      meta: [batchDefaultModel.name, targetContainerCode ? `容器 ${targetContainerCode}` : ''].filter(Boolean).join(' · ') || undefined,
      summary: `已派发 ${createdWorks.length} 张生图${targetContainerCode ? `（容器 ${targetContainerCode}）` : ''}`,
      output: JSON.stringify({
        ok: true,
        async: true,
        dispatched: true,
        batch_id: dispatched.batchId,
        ...(targetContainerCode ? { container: targetContainerCode } : {}),
        ...(continuousState ? { continuous: continuousState } : {}),
        jobs: dispatched.jobs.map((j) => ({
          job_id: j.id,
          code: j.workCode,
          title: j.title,
          size: j.size,
          status: j.status,
        })),
        instruction:
          '批量生图任务已在后台并行启动，请勿阻塞等待或立即调用 view_canvas_image。请简短告知用户已开始绘制并可继续聊天或追加任务；本批全部完成后系统会自动回传通知给你，届时再批量 view_canvas_image 检查验收。',
      }),
    }
  }

  const createdIds: string[] = []
  const completedItems: { code: string; title: string; sourceCodes?: string[] }[] = []
  const failedItems: { index: number; title: string; error: string }[] = []
  const sheetInputs: SheetItem[] = []
  let activeSlotWorkId: string | undefined

  const cleanupIncomplete = (finalCleanup = false) => {
    const latest = ctx.getBoard()
    let changed = false
    let nextWorks = latest.works
    let nextContainers = latest.containers
    if (activeSlotWorkId) {
      const filtered = nextWorks.filter((w) => w.id !== activeSlotWorkId)
      if (filtered.length !== nextWorks.length) {
        nextWorks = filtered
        changed = true
      }
      activeSlotWorkId = undefined
    }
    if (finalCleanup && createdNewContainer && targetContainerId && createdIds.length === 0 && nextContainers) {
      const filteredContainers = nextContainers.filter((c) => c.id !== targetContainerId)
      if (filteredContainers.length !== nextContainers.length) {
        nextContainers = filteredContainers.length ? filteredContainers : undefined
        changed = true
      }
    }
    if (changed) {
      ctx.commit({ ...latest, works: nextWorks, containers: nextContainers }, false)
    }
  }

  ctx.onPhase?.('draw')

  for (let i = 0; i < items.length; i++) {
    ctx.signal.throwIfAborted()
    const item = items[i]
    const itemTitle = clean(item.title?.trim() || `${batchTitle} #${i + 1}`, 90, true)
    ctx.onStatus?.(`工作流批量执行 · ${i + 1} / ${items.length} · ${itemTitle}`)
    try {
      const curBoard = ctx.getBoard()
      const { sources, images: refImages } = drawingSources(curBoard, item.source_codes, ctx, true)
      const itemModel =
        resolveImageModelFromPool(pool, batchDefaultModel, item.model, item.group) ?? batchDefaultModel
      const requestedRatio =
        (item.aspect_ratio as Image26AspectRatio | undefined) ??
        (!item.size ? inferRequestedAspectRatio(ctx.request) : undefined)
      const tasks = planWorkspaceImageTasks(itemModel, {
        operation: item.operation ?? (refImages.length ? 'edit' : 'generate'),
        prompt: String(item.prompt ?? ''),
        title: itemTitle,
        size: item.size,
        aspect_ratio: requestedRatio,
        resolution: item.resolution,
        quality: item.quality,
        complexity: item.complexity,
        output_format: item.output_format,
        background: item.background,
        input_fidelity: item.input_fidelity,
        moderation: item.moderation,
        count: 1,
        referenceImages: refImages,
      })
      const slot: ImageSlot = {
        id: crypto.randomUUID(),
        src: '',
        prompt: tasks[0].prompt,
        label: itemTitle,
        status: 'generating',
        meta: {
          model: itemModel.name,
          group: itemModel.group,
          size: tasks[0].size,
          quality: tasks[0].quality,
          ...(tasks[0].complexity ? { complexity: tasks[0].complexity } : {}),
          format: tasks[0].format,
          ...(tasks[0].background ? { background: tasks[0].background } : {}),
          ...(tasks[0].inputFidelity ? { inputFidelity: tasks[0].inputFidelity } : {}),
        },
      }
      const nextWorks = [...curBoard.works]
      const work = addWork(
        nextWorks,
        itemTitle,
        { kind: 'image', images: [slot], operation: tasks[0].operation },
        {
          sourceIds: sources.map((s) => s.id),
          anchor: sources[0] ? { x: sources[0].x, y: sources[0].y } : undefined,
        }
      )
      if (targetContainerId) work.containerId = targetContainerId
      activeSlotWorkId = work.id
      ctx.knownWorkCodes?.set(work.code.toUpperCase(), work.id)
      ctx.commit({ ...curBoard, works: nextWorks }, false)
      // Require durable save before submitting any billable generation order.
      try {
        await ctx.flush(true)
      } catch (flushErr) {
        cleanupIncomplete(true)
        const msg = flushErr instanceof Error ? flushErr.message : '保存画布失败，已停止提交绘图请求。'
        failedItems.push({ index: i + 1, title: itemTitle, error: msg })
        break
      }

      const { results, errors } = await executeImage26Tasks({
        user: ctx.user,
        model: itemModel,
        tasks,
        referenceImages: refImages,
        fallbackModels: pool,
        healthTracker: ctx.imageHealth,
        signal: ctx.signal,
      })
      const done = results[0]
      if (!done) {
        activeSlotWorkId = undefined
        const latest = ctx.getBoard()
        ctx.commit({ ...latest, works: latest.works.filter((w) => w.id !== work.id) }, false)
        failedItems.push({ index: i + 1, title: itemTitle, error: errors[0]?.message || '生成失败' })
        continue
      }
      activeSlotWorkId = undefined
      const latest = ctx.getBoard()
      const updatedWorks = latest.works.map((w) =>
        w.id === work.id && w.kind === 'image'
          ? {
              ...w,
              images: [
                {
                  ...w.images[0],
                  src: done.src,
                  width: done.width,
                  height: done.height,
                  revisedPrompt: done.revisedPrompt,
                  status: 'ready' as const,
                  meta: done.meta,
                },
              ],
              updatedAt: Date.now(),
            }
          : w
      )
      ctx.commit({ ...latest, works: updatedWorks }, false)
      await ctx.flush(false)
      createdIds.push(work.id)
      completedItems.push({
        code: work.code,
        title: itemTitle,
        ...(sources.length ? { sourceCodes: sources.map((s) => s.code) } : {}),
      })
      sheetInputs.push({ code: work.code, title: itemTitle, src: done.src })
    } catch (err) {
      cleanupIncomplete(false)
      if (ctx.signal.aborted) {
        cleanupIncomplete(true)
        if (createdIds.length) ctx.pushUndo?.(boardBefore)
        await ctx.flush(false)
        throw err
      }
      failedItems.push({
        index: i + 1,
        title: itemTitle,
        error: err instanceof Error ? err.message : '执行失败',
      })
    }
  }
  cleanupIncomplete(true)

  if (createdIds.length) {
    ctx.pushUndo?.(boardBefore)
    await ctx.flush(true)
    ctx.focusWork(targetContainerId ?? createdIds[0])
  }

  const verifySheet = args.verify_contact_sheet !== false && ctx.vision && sheetInputs.length >= 2
  const contactSheet = verifySheet ? await makeAnnotatedContactSheet(sheetInputs, ctx.signal) : undefined
  const ok = completedItems.length > 0
  const imageSummary = completedItems.map((c) => `- ${c.code}「${c.title}」`).join('\n')

  return {
    ok,
    workIds: createdIds,
    images: contactSheet ? [contactSheet] : undefined,
    ...(contactSheet ? { imageDetail: 'low' as const, imageSummary } : {}),
    meta: [
      `完成 ${completedItems.length}/${items.length}`,
      targetContainerCode ? `已归入 ${targetContainerCode}` : '',
      contactSheet ? '已附拼接验收图' : '',
    ]
      .filter(Boolean)
      .join(' · '),
    summary: ok
      ? `工作流完成 ${completedItems.length}/${items.length} 张${targetContainerCode ? `（已归入 ${targetContainerCode}）` : ''}`
      : `工作流未完成（${failedItems[0]?.error || '全部失败'}）`,
    output: JSON.stringify({
      ok,
      container: targetContainerCode,
      completed: completedItems,
      failed: failedItems,
      hasContactSheet: !!contactSheet,
    }),
  }
}

export async function runViewCanvasOverview(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): Promise<WorkspaceToolResult> {
  const board = ctx.getBoard()
  const containerCode = typeof args.container_code === 'string' ? args.container_code.trim() : ''
  const containers = board.containers ?? []

  if (containerCode) {
    const container = findContainerByRef(containers, containerCode)
    if (!container) {
      return {
        ok: false,
        output: JSON.stringify({ ok: false, error: `未找到图片容器 ${containerCode}。` }),
        summary: '未找到目标容器',
      }
    }
    const members = worksInContainer(board, container.id)
    const sheetItems: SheetItem[] = members.flatMap((w) => {
      if (w.kind !== 'image') return []
      const src = w.images.find((s) => s.src)?.src
      if (!src) return []
      const fb = workFeedback(w)
      return [{ code: w.code, title: w.title, src, grade: fb?.grade, score: fb?.score }]
    })
    const sheet = ctx.vision && sheetItems.length ? await makeAnnotatedContactSheet(sheetItems, ctx.signal) : undefined
    const digests = members.map((w) => buildImageDigest(w, container))
    const imageSummary = `容器 ${container.code}「${container.title}」(${members.length} 张)：\n${digests.map(formatImageDigestLine).join('\n')}`
    return {
      ok: true,
      images: sheet ? [sheet] : undefined,
      ...(sheet ? { imageDetail: 'low' as const, imageSummary } : {}),
      summary: `已查看容器 ${container.code}（${members.length} 张）`,
      output: JSON.stringify({
        ok: true,
        container: { code: container.code, title: container.title, count: members.length },
        items: digests,
        renderedSheet: !!sheet,
      }),
    }
  }

  const overviewImage = ctx.vision ? await renderCanvasOverview(board, ctx.signal) : undefined
  const rated = board.works
    .map((w) => {
      const fb = workFeedback(w)
      return fb ? { code: w.code, title: w.title, grade: fb.grade, comment: fb.comment?.slice(0, 60) } : undefined
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
  const overviewSummary = `画布全局概览：${containers.length} 个容器、${board.works.length} 件作品、回收站 ${(board.trash ?? []).length} 件`

  return {
    ok: true,
    images: overviewImage ? [overviewImage] : undefined,
    ...(overviewImage ? { imageDetail: 'low' as const, imageSummary: overviewSummary } : {}),
    summary: `已感知画布全局（${containers.length} 个容器 · ${board.works.length} 件作品）`,
    output: JSON.stringify({
      ok: true,
      containers: containers.map((c) => ({
        code: c.code,
        title: c.title,
        members: worksInContainer(board, c.id).map((m) => m.code),
      })),
      totalWorks: board.works.length,
      trashCount: (board.trash ?? []).length,
      templateCount: (board.templates ?? []).length,
      ratedWorks: rated,
      renderedOverview: !!overviewImage,
    }),
  }
}

export function runPromptTemplateTool(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): WorkspaceToolResult {
  const board = ctx.getBoard()
  const action = String(args.action ?? 'list')
  if (action === 'list') {
    const list = (board.templates ?? []).map((t) => ({
      code: t.code,
      name: t.name,
      version: t.version,
      prompt: t.prompt,
      rules: t.rules,
      refCodes: t.refWorkIds.map((id) => board.works.find((w) => w.id === id)?.code).filter(Boolean),
    }))
    return {
      ok: true,
      summary: `已读取提示词模板（${list.length} 份）`,
      output: JSON.stringify({ ok: true, templates: list }),
    }
  }
  if (action === 'save') {
    const existing = typeof args.code === 'string' ? findTemplateByRef(board.templates, args.code) : undefined
    const refWorkIds = Array.isArray(args.ref_codes)
      ? args.ref_codes
          .map((c) => board.works.find((w) => w.code.toUpperCase() === String(c).trim().replace(/^@/, '').toUpperCase())?.id)
          .filter((id): id is string => !!id)
      : existing?.refWorkIds ?? []
    const saved = savePromptTemplate(board, {
      id: existing?.id,
      name: String(args.name ?? existing?.name ?? ''),
      prompt: String(args.prompt ?? existing?.prompt ?? ''),
      rules: typeof args.rules === 'string' ? args.rules : existing?.rules,
      notes: typeof args.notes === 'string' ? args.notes : existing?.notes,
      refWorkIds,
    })
    ctx.commit(saved.board, true)
    return {
      ok: true,
      summary: `${existing ? '已优化' : '已创建'}提示词模板 ${saved.template.code} · ${saved.template.name}`,
      output: JSON.stringify({ ok: true, template: saved.template }),
    }
  }
  if (action === 'delete') {
    const existing = findTemplateByRef(board.templates, String(args.code ?? ''))
    if (!existing) {
      return {
        ok: false,
        output: JSON.stringify({ ok: false, error: '未找到指定提示词模板。' }),
        summary: '未找到目标模板',
      }
    }
    ctx.commit(deletePromptTemplate(board, existing.id), true)
    return {
      ok: true,
      summary: `已删除提示词模板 ${existing.code}`,
      output: JSON.stringify({ ok: true, deleted: existing.code }),
    }
  }
  return { ok: false, output: JSON.stringify({ ok: false, error: '未知模板操作。' }), summary: '未知模板操作' }
}
