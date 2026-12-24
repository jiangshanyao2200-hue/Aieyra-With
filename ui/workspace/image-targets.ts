import type { Board, Work } from '../works'
import type { WorkspaceToolContext } from '../workspace-tools'
import { worksInContainer } from './board-ops'

// Use only the current user message, never the model's prompt, title or history.
export function analysisOnly(request = ''): boolean {
  const s = request.toLowerCase().trim()
  if (!s) return false
  const text = s.replace(/\s+/g, '')
  if (
    /(?:先别|先不|暂不|不要|不许|不必|无需|不用|禁止|别|不再|不需要)(?:再|直接|帮我|实际|真的|进行|开始|调用|去|任何)*(?:绘制|画|生成图|生成一张|生成新图|生成$|改图|修图|绘图|生图|出图|下单|提交|修改|编辑|重绘|动图)/.test(
      text
    )
  ) {
    return true
  }
  if (
    /(?:仅|只)(?:需|要|想|是|帮我|做|给我|请你|用|进行)*(?:分析|看|聊|讨论|评价|点评|比较|对比|观察|说明|描述|建议|检查|解读|审图|找图|读图|写提示词|读模式|读\b)/.test(
      text
    )
  ) {
    return true
  }
  if (
    /\b(?:do not|don't|never|no)\s+(?:draw|render|generate|edit|image generation|create images?)\b|\b(?:just|only)\s+(?:analy[sz]e|review|compare|describe)|\banalysis only\b/i.test(
      s
    )
  ) {
    return true
  }
  const asksForAction =
    /(?:帮我画|绘制|来一张|重画|重绘|重做|生成(?:一|两|三|四|五|六|图片|图像|海报|新图|角色|封面|[0-9])|改成|改为|换成|做成|修改|替换|去掉|修图|编辑|出图|生图|画一|画两|画个|画张|画幅|画几|画出来|作图|扩图|微调|美化|精修|优化一下|设计一张|做一张|做个图|加上|创建|新建|整理|移动|删除|还原|恢复|重命名|打分|评分|批量)/.test(
      text
    )
  return (
    !asksForAction &&
    /(?:分析|构图如何|怎么样|比较|对比|点评|说说|评价|讨论|解读|哪里有问题|看一下|看看|描述一下)/.test(
      text
    )
  )
}

export function explicitImageDrawIntent(request = ''): boolean {
  if (!request.trim() || analysisOnly(request)) return false
  const text = request.toLowerCase().replace(/\s+/g, '')
  if (/(?:文档|报告|方案|大纲|笔记|小说|周报|合同|表格|整理画布|重命名|回收站|删除|还原|模板|角色库)/.test(text) && !/(?:画一|画张|画个|生图|出图|绘图|改图|修图|重绘|海报|插画|配图)/.test(text)) {
    return false
  }
  return /(?:帮我画|请画|画一张|画个|画张|画幅|画几张|来一张|生成一张|生成图片|生成图像|生成海报|绘制|生图|出图|改图|修图|重绘|重画|画出来|draw|generate\s+(?:an?\s+)?image)/.test(
    text
  )
}

export function inferRequestedAspectRatio(request = ''): '1:1' | '3:2' | '2:3' | '16:9' | '9:16' | undefined {
  const s = request.toLowerCase()
  if (/(?:正方形|正方|方图|方形|1\s*[:：]\s*1|\bsquare\b)/i.test(s)) return '1:1'
  if (/(?:16\s*[:：]\s*9|宽屏|横屏壁纸)/i.test(s)) return '16:9'
  if (/(?:9\s*[:：]\s*16|竖屏|手机壁纸)/i.test(s)) return '9:16'
  if (/(?:3\s*[:：]\s*2|横图|横构图)/i.test(s)) return '3:2'
  if (/(?:2\s*[:：]\s*3|竖图|竖构图)/i.test(s)) return '2:3'
  return undefined
}

export type ImageSelection = {
  explicit: boolean
  ids: string[]
  issue?: string
}

export function imageSelection(board: Board, request: string): ImageSelection {
  const ids = new Set<string>()
  let explicit = false
  let issue: string | undefined
  const direct = [...request.matchAll(/\bIMG-\d+\b/gi)]
  if (direct.length) {
    // A precise member wins over a prior group, stale chips or a duplicate title.
    explicit = true
    for (const [ref] of direct) {
      const w = board.works.find(
        (x) => x.kind === 'image' && x.code.toUpperCase() === ref.toUpperCase()
      )
      if (w) ids.add(w.id)
      else issue = '指定的图片已不在画布，请核对作品编号。'
    }
  } else {
    for (const [ref] of request.matchAll(/\b(?:GRP|TPL)-\d+\b/gi)) {
      const code = ref.toUpperCase()
      const group = board.containers?.find((c) => c.code === code)
      const template = board.templates?.find((t) => t.code === code)
      if (!group && !template) {
        issue = '找不到指定容器或模板，请核对编号。'
        explicit = true
        continue
      }
      const members = group
        ? worksInContainer(board, group.id).map((w) => w.id)
        : template!.refWorkIds
      for (const id of members) {
        const work = board.works.find((w) => w.id === id)
        if (work?.kind === 'image') ids.add(id)
        if (!work) issue = '参考作品已移除，请先还原或重新指定。'
      }
      if (group || members.length) explicit = true
    }
    for (const match of request.matchAll(/[“「《"]([^”」》"\n]+)[”」》"]/g)) {
      const named = board.works.filter((w) => w.kind === 'image' && w.title === match[1])
      if (!named.length) continue
      explicit = true
      if (named.length === 1) ids.add(named[0].id)
      else issue = '画布上有多张同名图，请用 @图片编号确认目标。'
    }
  }
  return { explicit, ids: [...ids], issue }
}

export function drawingSources(
  board: Board,
  rawCodes: unknown,
  ctx: WorkspaceToolContext,
  batch = false
) {
  const codes = rawCodes === undefined ? [] : rawCodes
  if (!Array.isArray(codes) || codes.length > 4) {
    throw Error('单次最多使用 4 个来源作品，未发送绘图请求。')
  }
  const works = new Map<string, Work>()
  const images: string[] = []
  const ids: string[] = []
  for (const raw of codes) {
    const code = typeof raw === 'string' ? raw.trim().replace(/^@/, '').toUpperCase() : ''
    const work = board.works.find((w) => w.code.toUpperCase() === code)
    if (!work) throw Error('找不到指定的来源作品，请先核对画布编号。')
    if (works.has(work.id)) continue
    const known = ctx.knownWorkCodes?.get(code)
    if (known && known !== work.id) {
      throw Error('该编号已被另一件新作品复用，请先核对画布编号。')
    }
    works.set(work.id, work)
    if (work.kind === 'image') {
      const slots = work.images.filter((s) => s.src)
      if (!slots.length) throw Error('引用的图片尚无可用结果，未发送绘图请求。')
      ids.push(work.id)
      images.push(...slots.map((s) => s.src))
    }
  }
  if (images.length > 4) {
    throw Error('一次改图最多带 4 张参考图，请选定图片或分批处理。未发送绘图请求。')
  }
  const selection = ctx.selection ?? imageSelection(board, ctx.request ?? '')
  if (selection.issue) throw Error(selection.issue)
  if (selection.explicit) {
    const order = ids.map((id) => selection.ids.indexOf(id))
    if (
      !ids.length ||
      (!batch && ids.length !== selection.ids.length) ||
      order.some((pos, i) => pos < 0 || (i > 0 && pos <= order[i - 1]))
    ) {
      throw Error('参考图与本次指定的编号或顺序不符，请按本次顺序核对。未发送绘图请求。')
    }
  }
  return { sources: [...works.values()], images, ids }
}

// Read-only lookup for view_canvas_image: independent of draw-order authorization,
// while still protecting against stale reused codes mid-turn.
export function resolveInspectTargets(
  board: Board,
  rawCodes: unknown,
  ctx: Pick<WorkspaceToolContext, 'knownWorkCodes'>
): { works: Work[]; focusTargetId: string; missing: string[] } {
  const list = Array.isArray(rawCodes) ? rawCodes : []
  const works: Work[] = []
  const missing: string[] = []
  const seen = new Set<string>()
  let focusTargetId = ''
  for (const raw of list.slice(0, 12)) {
    const code = typeof raw === 'string' ? raw.trim().replace(/^@/, '').toUpperCase() : ''
    if (!code) continue
    const container = board.containers?.find((c) => c.code.toUpperCase() === code)
    if (container) {
      if (!focusTargetId) focusTargetId = container.id
      for (const m of worksInContainer(board, container.id)) {
        if (m.kind === 'image' && !seen.has(m.id)) {
          seen.add(m.id)
          works.push(m)
        }
      }
      continue
    }
    const work = board.works.find((w) => w.code.toUpperCase() === code)
    if (!work) {
      missing.push(code)
      continue
    }
    const known = ctx.knownWorkCodes?.get(code)
    if (known && known !== work.id) {
      throw Error(`编号 ${code} 已被另一件新作品复用，请先核对画布编号。`)
    }
    if (!focusTargetId) focusTargetId = work.containerId || work.id
    if (!seen.has(work.id)) {
      seen.add(work.id)
      works.push(work)
    }
  }
  return { works, focusTargetId, missing }
}
