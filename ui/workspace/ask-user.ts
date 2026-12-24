import { clean, type Board } from '../works'
import type { WorkspaceToolContext, WorkspaceToolResult } from '../workspace-tools'
import { findContainerByRef } from './board-ops'

export type AskUserOption = {
  id: string
  label: string
  description?: string
  workCode?: string
}

export type AskUserRequest = {
  id: string
  question: string
  detail?: string
  options: AskUserOption[]
  allowMultiple: boolean
  allowCustom: boolean
  placeholder?: string
}

export type AskUserAnswer = {
  selectedIds: string[]
  selectedLabels: string[]
  selectedWorkCodes: string[]
  customText?: string
}

export function normalizeAskUserRequest(args: Record<string, unknown>, board: Board): AskUserRequest {
  const question = typeof args.question === 'string' ? args.question.trim() : ''
  if (!question) throw Error('ask_user 需要提供清晰的 question 提问内容。')

  const rawOptions = Array.isArray(args.options) ? args.options : []
  const seenIds = new Set<string>()
  const options: AskUserOption[] = []

  for (let i = 0; i < Math.min(rawOptions.length, 8); i++) {
    const item = rawOptions[i] as Record<string, unknown> | undefined
    if (!item || typeof item !== 'object') continue
    const label = typeof item.label === 'string' ? clean(item.label, 80, true) : ''
    if (!label) continue
    const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 40) : `opt_${i + 1}`
    const id = seenIds.has(rawId) ? `${rawId}_${i + 1}` : rawId
    seenIds.add(id)
    const description =
      typeof item.description === 'string' && item.description.trim()
        ? item.description.trim().slice(0, 140)
        : undefined
    const rawCode =
      typeof item.work_code === 'string' && item.work_code.trim()
        ? item.work_code.trim().replace(/^@/, '').toUpperCase()
        : undefined
    const matchedWork = rawCode ? board.works.find((w) => w.code.toUpperCase() === rawCode) : undefined
    const matchedContainer = rawCode && !matchedWork ? findContainerByRef(board.containers, rawCode) : undefined
    const validCode = matchedWork?.code ?? matchedContainer?.code
    options.push({
      id,
      label,
      ...(description ? { description } : {}),
      ...(validCode ? { workCode: validCode } : {}),
    })
  }

  const allowCustom = args.allow_custom !== false
  if (!options.length && !allowCustom) {
    throw Error('ask_user 至少需要提供一个可选项或开启自定义输入。')
  }

  return {
    id: crypto.randomUUID(),
    question: question.slice(0, 240),
    ...(typeof args.detail === 'string' && args.detail.trim() ? { detail: args.detail.trim().slice(0, 360) } : {}),
    options,
    allowMultiple: args.allow_multiple === true,
    allowCustom,
    ...(typeof args.placeholder === 'string' && args.placeholder.trim()
      ? { placeholder: args.placeholder.trim().slice(0, 80) }
      : {}),
  }
}

export function formatAskUserSummary(answer: AskUserAnswer): string {
  const parts: string[] = []
  if (answer.selectedLabels.length) parts.push(answer.selectedLabels.join('、'))
  if (answer.customText?.trim()) parts.push(`「${answer.customText.trim().slice(0, 60)}」`)
  return parts.length ? `用户回复：${parts.join(' · ')}` : '用户已确认'
}

export async function runAskUserTool(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): Promise<WorkspaceToolResult> {
  if (!ctx.askUser) {
    const err = '当前运行环境不支持交互式提问，请直接在回复中向用户确认。'
    return { ok: false, output: JSON.stringify({ ok: false, error: err }), summary: err }
  }
  const board = ctx.getBoard()
  const req = normalizeAskUserRequest(args, board)

  // Navigate the canvas to the first candidate work/container so the user sees it right away
  const firstCode = req.options.find((o) => o.workCode)?.workCode
  if (firstCode) {
    const work = board.works.find((w) => w.code.toUpperCase() === firstCode)
    const container = !work ? findContainerByRef(board.containers, firstCode) : undefined
    if (work) ctx.focusWork(work.id)
    else if (container) ctx.focusWork(container.id)
  }

  ctx.onPhase?.('wait')
  ctx.onStatus?.('等待你的选择或回复…')
  const answer = await ctx.askUser(req, ctx.signal)
  ctx.signal.throwIfAborted()

  const latest = ctx.getBoard()
  const chosenWorkIds: string[] = []
  for (const code of answer.selectedWorkCodes) {
    const upper = code.trim().replace(/^@/, '').toUpperCase()
    const work = latest.works.find((w) => w.code.toUpperCase() === upper)
    if (work) {
      chosenWorkIds.push(work.id)
      ctx.knownWorkCodes?.set(work.code.toUpperCase(), work.id)
      continue
    }
    const container = findContainerByRef(latest.containers, upper)
    if (container) {
      for (const m of latest.works) {
        if (m.containerId === container.id) {
          chosenWorkIds.push(m.id)
          ctx.knownWorkCodes?.set(m.code.toUpperCase(), m.id)
        }
      }
    }
  }
  if (chosenWorkIds.length === 1) ctx.focusWork(chosenWorkIds[0])

  const summary = formatAskUserSummary(answer)
  return {
    ok: true,
    summary,
    ...(chosenWorkIds.length ? { workIds: chosenWorkIds } : {}),
    output: JSON.stringify({
      ok: true,
      question: req.question,
      selected_ids: answer.selectedIds,
      selected_labels: answer.selectedLabels,
      selected_work_codes: answer.selectedWorkCodes,
      custom_reply: answer.customText?.trim() || '',
    }),
  }
}
