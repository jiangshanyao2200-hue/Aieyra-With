import { ArrowLeft, Check } from 'lucide-react'
import { useState } from 'react'
import { local } from './local'
import { multiplier } from './messages'
import { CONTEXT_PRESETS, formatContextTokens } from './provider-pool'
import { effortOptions, isDesktopBudget, modelID, selection, type Model, type Settings } from './session'

export type Parameters = {
  settings: Settings
  desktopContext?: boolean
  apply: (result: { settings: Partial<Settings> }) => void
}

function Row({ title, options, value, pick }: {
  title: string
  options: string[][]
  value: string
  pick: (s: string) => void
}) {
  return (
    <div className="setting-row" role="group" aria-label={title}>
      <b>{title}</b>
      <div>
        {options.map(([id, label]) => (
          <button type="button" key={id} aria-pressed={value === id} onClick={() => pick(id)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}

export function Options({ model, settings, desktopContext, apply, back }: Parameters & {
  model: Model
  back: () => void
}) {
  const desktop = desktopContext || !!local
  const choices = selection(settings, 'chat', model)
  const saved = settings.parameters?.[modelID('chat', model)]
  const [effort, setEffort] = useState(
    saved === undefined && model.defaultEffort ? model.defaultEffort : choices.effort ?? ''
  )
  const [budget, setBudget] = useState(settings.budget)
  const efforts = effortOptions(model)
  const presets = desktop ? CONTEXT_PRESETS : [8192, 16384, 32768, 65536, 131072, 262144]
  const budgets = [...new Set<number>([
    ...presets,
    ...(desktop && isDesktopBudget(settings.budget) ? [settings.budget] : []),
    ...(desktop && model.contextWindow && isDesktopBudget(model.contextWindow) ? [model.contextWindow] : []),
  ])].sort((a, b) => a - b)
  return (
    <section className="setting-page">
      <button className="setting-back" type="button" onClick={back} aria-label="返回模型列表">
        <ArrowLeft />
        <span>
          <small>{model.group} {multiplier(model.multiplier)}</small>
          <strong dir="auto" title={model.name}>{model.name}</strong>
        </span>
      </button>
      <div className="setting-fields">
        {efforts.length > 1
          ? <Row title="推理强度" options={efforts} value={effort} pick={setEffort} />
          : <p>当前模型使用默认推理设置。</p>}
        <Row title="上下文预算" options={budgets.map(tokens => [
          String(tokens), formatContextTokens(tokens) + (model.contextWindow === tokens ? ' · 推荐' : ''),
        ])} value={String(budget)} pick={v => setBudget(Number(v))} />
      </div>
      <div className="sheet-foot">
        <button type="button" className="primary"
          onClick={() => apply({ settings: { ...selection(settings, 'chat', model, effort), budget } })}>
          <Check />使用此模型
        </button>
      </div>
    </section>
  )
}
