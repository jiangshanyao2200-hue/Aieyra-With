import {
  addWork,
  canvasDirectory,
  clean,
  documentToMarkdown,
  documentWordCount,
  findWorkByRef,
  markdownToPages,
  type Board,
  type Page,
  type Work,
} from './works'
import {
  createContainer,
  dissolveContainer,
  findContainerByRef,
  moveWorksToContainer,
  moveWorkToTrash,
  organizeBoard,
  permanentlyDeleteWork,
  renameContainer,
  restoreFromTrash,
  worksInContainer,
} from './workspace/board-ops'
import { computeBoardLayout } from './workspace/canvas-layout'
import type { WorkspaceToolContext, WorkspaceToolResult } from './workspace-tools'

export function collectSourceWorks(board: Board, rawCodes: unknown): Work[] {
  if (!Array.isArray(rawCodes)) return []
  const found: Work[] = []
  for (const raw of rawCodes) {
    if (typeof raw !== 'string') continue
    const w = findWorkByRef(board.works, raw)
    if (w && !found.some((x) => x.id === w.id)) found.push(w)
  }
  return found
}

function resolveDocPages(args: Record<string, unknown>, docTitle?: string): Page[] | undefined {
  if (Array.isArray(args.pages) && args.pages.length) {
    return (args.pages as { title?: string; body: string }[]).map((p) => ({
      title: clean(p.title ?? '', 180),
      body: clean(p.body, 60000, true),
    }))
  }
  if (typeof args.markdown === 'string' && args.markdown.trim()) {
    return markdownToPages(args.markdown, docTitle)
  }
  return undefined
}

function applyHunkEdits(
  pages: Page[],
  edits: { before: string; after: string }[]
): { ok: true } | { ok: false; error: string; summary: string } {
  let applied = 0
  for (const hunk of edits) {
    if (typeof hunk?.before !== 'string' || !hunk.before.length || typeof hunk?.after !== 'string') {
      return {
        ok: false,
        error: 'edits 中的 before 必须为非空原文字符串，after 必须为字符串。',
        summary: '局部替换参数无效',
      }
    }
    let matched = false
    for (const page of pages) {
      if (page.body.includes(hunk.before)) {
        page.body = clean(page.body.replace(hunk.before, () => hunk.after), 60000, true)
        matched = true
        applied++
        break
      }
      if (page.title && page.title.includes(hunk.before)) {
        page.title = clean(page.title.replace(hunk.before, () => hunk.after), 180)
        matched = true
        applied++
        break
      }
    }
    if (!matched) {
      return {
        ok: false,
        error: `未在文档中找到待替换片段：“${hunk.before.slice(0, 40)}”。请先用 document_read 核对最新正文。`,
        summary: '局部替换未匹配原文',
      }
    }
  }
  return applied ? { ok: true } : { ok: false, error: '未应用任何修改。', summary: '未修改文档' }
}

export function runDocumentCreate(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): WorkspaceToolResult {
  const title = clean(args.title, 90, true)
  const pages = resolveDocPages(args, title)
  if (!pages?.length) {
    return {
      ok: false,
      output: JSON.stringify({ ok: false, error: 'document_create 需要提供 markdown 或 pages。' }),
      summary: '缺少文档正文',
    }
  }
  const board = ctx.getBoard()
  const sources = collectSourceWorks(board, args.source_codes)
  const subtype = args.subtype === 'novel' ? 'novel' : 'document'
  const works = [...board.works]
  const layout = computeBoardLayout(board)
  const firstSource = sources[0]
  const anchorRect = firstSource?.containerId
    ? layout.containers.get(firstSource.containerId) ?? layout.workRects.get(firstSource.id)
    : firstSource
      ? layout.workRects.get(firstSource.id)
      : undefined
  const created = addWork(
    works,
    title,
    { kind: 'document', subtype, pages, revision: 1 },
    {
      sourceIds: sources.map((s) => s.id),
      anchor: anchorRect ? { x: anchorRect.x + anchorRect.w - 340 + 24, y: anchorRect.y } : undefined,
    }
  )
  ctx.commit({ ...board, works }, true)
  ctx.focusWork(created.id)
  const chars = documentWordCount(pages)
  return {
    ok: true,
    workIds: [created.id],
    meta: `${pages.length} 节 · ${chars} 字 · r1`,
    summary: `已创建文档 ${created.code} · ${title}`,
    output: JSON.stringify({
      ok: true,
      code: created.code,
      title,
      revision: 1,
      sections: pages.length,
      chars,
    }),
  }
}

export function runDocumentRead(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): WorkspaceToolResult {
  const work = findWorkByRef(ctx.getBoard().works, String(args.code ?? ''))
  if (!work || work.kind !== 'document') {
    return {
      ok: false,
      output: JSON.stringify({ ok: false, error: `未找到文档 ${String(args.code ?? '')}。` }),
      summary: '未找到目标文档',
    }
  }
  const section = typeof args.section === 'number' ? args.section : undefined
  if (section !== undefined) {
    const page = work.pages[section - 1]
    if (!page) {
      return {
        ok: false,
        output: JSON.stringify({
          ok: false,
          error: `文档共 ${work.pages.length} 节，第 ${section} 节不存在。`,
        }),
        summary: '章节号超出范围',
      }
    }
    return {
      ok: true,
      summary: `已读取 ${work.code} 第 ${section} 节`,
      output: JSON.stringify({
        ok: true,
        code: work.code,
        title: work.title,
        revision: work.revision,
        section,
        totalSections: work.pages.length,
        heading: page.title,
        body: page.body.slice(0, 24000),
        truncated: page.body.length > 24000,
      }),
    }
  }
  const full = documentToMarkdown(work.title, work.pages)
  return {
    ok: true,
    summary: `已读取文档 ${work.code}（${documentWordCount(work.pages)} 字）`,
    output: JSON.stringify({
      ok: true,
      code: work.code,
      title: work.title,
      revision: work.revision,
      totalSections: work.pages.length,
      sections: work.pages.map((p, i) => ({ index: i + 1, title: p.title, chars: p.body.length })),
      markdown: full.slice(0, 24000),
      truncated: full.length > 24000,
    }),
  }
}

export function runDocumentEdit(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): WorkspaceToolResult {
  const board = ctx.getBoard()
  const work = findWorkByRef(board.works, String(args.code ?? ''))
  if (!work || work.kind !== 'document') {
    return {
      ok: false,
      output: JSON.stringify({ ok: false, error: `未找到文档 ${String(args.code ?? '')}。` }),
      summary: '未找到目标文档',
    }
  }
  let nextPages = work.pages.map((p) => ({ ...p }))
  const nextTitle =
    typeof args.title === 'string' && args.title.trim() ? clean(args.title, 90, true) : work.title
  const edits = Array.isArray(args.edits)
    ? (args.edits as { before: string; after: string }[])
    : undefined
  const incomingPages = resolveDocPages(args)

  if (edits?.length) {
    const applied = applyHunkEdits(nextPages, edits)
    if (!applied.ok) {
      return {
        ok: false,
        output: JSON.stringify({ ok: false, error: applied.error }),
        summary: applied.summary,
      }
    }
  } else if (typeof args.section === 'number') {
    if (args.section < 1 || args.section > nextPages.length || !incomingPages?.length) {
      return {
        ok: false,
        output: JSON.stringify({
          ok: false,
          error: `指定章节号无效（当前共 ${nextPages.length} 节）或缺少替换内容。`,
        }),
        summary: '章节替换参数无效',
      }
    }
    if (nextPages.length - 1 + incomingPages.length > 200) {
      return {
        ok: false,
        output: JSON.stringify({ ok: false, error: '文档最多支持 200 个章节。' }),
        summary: '章节数超出上限',
      }
    }
    nextPages.splice(args.section - 1, 1, ...incomingPages)
  } else if (args.append === true) {
    if (!incomingPages?.length) {
      return {
        ok: false,
        output: JSON.stringify({ ok: false, error: '续写需要提供 markdown 或 pages。' }),
        summary: '缺少续写内容',
      }
    }
    if (nextPages.length + incomingPages.length > 200) {
      return {
        ok: false,
        output: JSON.stringify({ ok: false, error: '续写后章节总数超过 200 节上限。' }),
        summary: '章节数超出上限',
      }
    }
    nextPages = [...nextPages, ...incomingPages]
  } else if (incomingPages?.length) {
    nextPages = incomingPages
  } else if (nextTitle === work.title) {
    return {
      ok: false,
      output: JSON.stringify({ ok: false, error: '请提供 edits、pages、markdown 或新 title。' }),
      summary: '缺少文档修改内容',
    }
  }

  const nextRevision = work.revision + 1
  const updated: Work = {
    ...work,
    title: nextTitle,
    pages: nextPages,
    revision: nextRevision,
    updatedAt: Date.now(),
  }
  ctx.commit({ ...board, works: board.works.map((w) => (w.id === work.id ? updated : w)) }, true)
  ctx.focusWork(work.id)
  const chars = documentWordCount(nextPages)
  return {
    ok: true,
    workIds: [work.id],
    meta: `${nextPages.length} 节 · ${chars} 字 · r${nextRevision}`,
    summary: `已更新文档 ${work.code} · ${nextTitle}（r${nextRevision}）`,
    output: JSON.stringify({
      ok: true,
      code: work.code,
      title: nextTitle,
      revision: nextRevision,
      sections: nextPages.length,
      chars,
    }),
  }
}

export function runCanvasManage(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): WorkspaceToolResult {
  const board = ctx.getBoard()
  const action = String(args.action ?? '')
  if (action === 'list') {
    const refs = board.refs.flatMap((id) => board.works.filter((w) => w.id === id))
    const dir = canvasDirectory(board.works, refs, board.containers)
    const containers = (board.containers ?? []).map((c) => ({
      code: c.code,
      title: c.title,
      count: worksInContainer(board, c.id).length,
      members: worksInContainer(board, c.id).map((m) => m.code),
    }))
    return {
      ok: true,
      summary: `已查看画布目录（${dir.length} 件作品${containers.length ? ` · ${containers.length} 个容器` : ''}）`,
      output: JSON.stringify({
        ok: true,
        count: dir.length,
        containers,
        trashCount: (board.trash ?? []).length,
        items: dir,
      }),
    }
  }
  if (action === 'organize') {
    const next = organizeBoard(board)
    ctx.commit(next, true)
    ctx.fitWorks?.(next.works)
    return {
      ok: true,
      summary: `已整理画布布局（${next.works.length} 件作品）`,
      output: JSON.stringify({ ok: true, organized: next.works.length }),
    }
  }
  if (action === 'create_container') {
    const codes = Array.isArray(args.work_codes) ? args.work_codes : []
    const ids = codes
      .map((c) => findWorkByRef(board.works, String(c))?.id)
      .filter((id): id is string => !!id)
    const created = createContainer(board, String(args.title ?? ''), { workIds: ids })
    ctx.commit(created.board, true)
    ctx.focusWork(created.container.id)
    return {
      ok: true,
      summary: `已创建图片容器 ${created.container.code} · ${created.container.title}`,
      output: JSON.stringify({
        ok: true,
        container: created.container.code,
        title: created.container.title,
        moved: ids.length,
      }),
    }
  }
  if (action === 'move_to_container') {
    const codes = Array.isArray(args.work_codes)
      ? args.work_codes
      : args.code
        ? [args.code]
        : []
    const ids = codes
      .map((c) => findWorkByRef(board.works, String(c))?.id)
      .filter((id): id is string => !!id)
    if (!ids.length) {
      return { ok: false, output: JSON.stringify({ ok: false, error: '未找到要移动的图片。' }), summary: '未找到目标图片' }
    }
    const targetC =
      typeof args.container_code === 'string' && args.container_code.trim()
        ? findContainerByRef(board.containers, args.container_code)
        : undefined
    if (args.container_code && !targetC) {
      return { ok: false, output: JSON.stringify({ ok: false, error: `未找到容器 ${String(args.container_code)}。` }), summary: '未找到目标容器' }
    }
    ctx.commit(moveWorksToContainer(board, ids, targetC?.id), true)
    return {
      ok: true,
      workIds: ids,
      summary: targetC ? `已将 ${ids.length} 张图片移入 ${targetC.code}` : `已将 ${ids.length} 张图片移出容器`,
      output: JSON.stringify({ ok: true, moved: ids.length, container: targetC?.code ?? null }),
    }
  }
  if (action === 'dissolve_container') {
    const c = findContainerByRef(board.containers, String(args.container_code ?? args.code ?? ''))
    if (!c) return { ok: false, output: JSON.stringify({ ok: false, error: '未找到指定容器。' }), summary: '未找到容器' }
    ctx.commit(dissolveContainer(board, c.id), true)
    return { ok: true, summary: `已解散容器 ${c.code}（图片已放回画布）`, output: JSON.stringify({ ok: true, dissolved: c.code }) }
  }
  if (action === 'restore') {
    const code = String(args.code ?? '').trim().replace(/^@/, '').toUpperCase()
    const item = (board.trash ?? []).find((t) => t.work.code.toUpperCase() === code || t.work.id === code)
    if (!item) return { ok: false, output: JSON.stringify({ ok: false, error: '回收站中未找到该作品。' }), summary: '回收站未找到目标' }
    ctx.commit(restoreFromTrash(board, item.work.id), true)
    return { ok: true, workIds: [item.work.id], summary: `已从回收站还原 ${item.work.code}`, output: JSON.stringify({ ok: true, restored: item.work.code }) }
  }

  const targetContainer = findContainerByRef(board.containers, String(args.container_code ?? args.code ?? ''))
  if (targetContainer && action === 'rename') {
    const nextTitle = clean(args.title, 90, true)
    ctx.commit(renameContainer(board, targetContainer.id, nextTitle), true)
    return { ok: true, summary: `已重命名容器 ${targetContainer.code} 为 ${nextTitle}`, output: JSON.stringify({ ok: true, code: targetContainer.code, title: nextTitle }) }
  }
  if (targetContainer && action === 'focus') {
    ctx.focusWork(targetContainer.id)
    return { ok: true, summary: `已定位到容器 ${targetContainer.code} · ${targetContainer.title}`, output: JSON.stringify({ ok: true, focused: targetContainer.code }) }
  }

  const target = findWorkByRef(board.works, String(args.code ?? ''))
  if (!target) {
    return {
      ok: false,
      output: JSON.stringify({ ok: false, error: `未找到编号 ${String(args.code ?? '')}。` }),
      summary: '未找到目标作品',
    }
  }
  if (action === 'focus') {
    ctx.focusWork(target.id)
    return {
      ok: true,
      workIds: [target.id],
      summary: `已定位到 ${target.code} · ${target.title}`,
      output: JSON.stringify({ ok: true, focused: target.code }),
    }
  }
  if (action === 'rename') {
    const nextTitle = clean(args.title, 90, true)
    ctx.commit(
      {
        ...board,
        works: board.works.map((w) =>
          w.id === target.id ? { ...w, title: nextTitle, updatedAt: Date.now() } : w
        ),
      },
      true
    )
    return {
      ok: true,
      workIds: [target.id],
      summary: `已重命名 ${target.code} 为 ${nextTitle}`,
      output: JSON.stringify({ ok: true, code: target.code, title: nextTitle }),
    }
  }
  if (action === 'trash') {
    ctx.commit(moveWorkToTrash(board, target.id), true)
    return {
      ok: true,
      summary: `已将 ${target.code} 移至画布回收站`,
      output: JSON.stringify({ ok: true, trashed: target.code }),
    }
  }
  if (action === 'delete') {
    ctx.commit(permanentlyDeleteWork(board, target.id), true)
    return {
      ok: true,
      summary: `已彻底删除 ${target.code} · ${target.title}`,
      output: JSON.stringify({ ok: true, deleted: target.code }),
    }
  }
  return { ok: false, output: JSON.stringify({ ok: false, error: '未知画布操作。' }), summary: '未知操作' }
}
