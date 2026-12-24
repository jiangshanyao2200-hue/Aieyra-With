import { local } from './local'
import { Choice } from './controls'
import { Dialog } from './dialog'
import { latestUsage, type Settings, type Thread } from './session'

export { Dialog } from './dialog'
export function ContextPanel({
  settings,
  change,
  count,
  thread,
  canCompact,
  working = false,
  compact,
  undo,
  close,
}: {
  settings: Settings
  change: (p: Partial<Settings>) => void
  count: number
  thread: Thread
  canCompact: boolean
  working?: boolean
  compact: () => void
  undo: () => void
  close: () => void
}) {
  const BudgetEditor = local?.budgetEditor
  const latest = latestUsage(thread)
  return (
    <Dialog title='上下文与缓存' close={close}>
      {BudgetEditor
        ? <BudgetEditor value={settings.budget} apply={budget => change({budget})} busy={working}/>
        : <div className='sheet-line'>
        <Choice
          label='对话预算'
          value={String(settings.budget)}
          change={(v) => change({ budget: Number(v) })}
          items={[8, 16, 32, 64, 128, 256].map((n) => [
            String(n * 1024),
            `${String(n)}K tokens`,
          ])}
        />
      </div>}
      <progress
        max={settings.budget}
        value={Math.min(count, settings.budget)}
      />
      <p>
        本轮预计文本输入 {count.toLocaleString()}{' '}
        tokens。图片用量以模型回执为准。续聊不会自动重发原件，用 @ 引用需要复查的素材。
      </p>
      {latest && (
        <div className='wb-usage-grid' aria-label='上轮用量'>
          <div><span>输入</span><b>{latest.input.toLocaleString()}</b></div>
          <div><span>输出</span><b>{latest.output.toLocaleString()}</b></div>
          <div><span>缓存命中</span><b>{typeof latest.cached==='number'?latest.cached.toLocaleString():'未上报'}</b></div>
          {typeof latest.cached==='number' && latest.input>0 && latest.cached<=latest.input && (
            <div className='wb-hit'><progress max={latest.input} value={latest.cached}/><b>{(100*latest.cached/latest.input).toFixed(1)}%</b></div>
          )}
        </div>
      )}
      <label className='sheet-line'>
        达到预算的 80% 时自动压缩
        <input
          type='checkbox'
          checked={settings.auto}
          onChange={(e) => change({ auto: e.target.checked })}
        />
      </label>
      <p>
        压缩会调用对话模型生成摘要，另行计费。最近一轮保持原样，历史原文仍留在本机。摘要可能遗漏细节。
      </p>
      {thread.summary && (
        <details>
          <summary>查看当前摘要</summary>
          <p className='preserve'>{thread.summary.text}</p>
        </details>
      )}
      {local?.timeline && <local.timeline thread={thread}/>}
      {!canCompact && <p>至少需要两轮未压缩的完整对话。</p>}
      <div className='sheet-foot'>
        {thread.summary ? (
          <button
            type='button'
            className='plain'
            disabled={working}
            onClick={undo}
          >
            恢复全文上下文
          </button>
        ) : (
          <span />
        )}
        <button
          type='button'
          className='primary'
          disabled={!canCompact || working}
          onClick={compact}
        >
          压缩会话
        </button>
      </div>
    </Dialog>
  )
}
