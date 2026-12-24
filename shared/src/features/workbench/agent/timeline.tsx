import { BookOpen, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import type { Thread } from '../session'
import { chapters } from './archive'
import './agent.css'

function Original({ thread, start, end }: { thread: Thread; start: number; end: number }) {
  const [show, open] = useState(false)
  return (
    <details onToggle={(e) => open(e.currentTarget.open)}>
      <summary>查看原文</summary>
      {show &&
        thread.turns.slice(start, end).map((t) => (
          <article key={t.id}>
            <strong>你</strong>
            <p>{t.prompt}</p>
            <strong>{t.roleName || 'Eyra'}</strong>
            <p>{t.content || t.failure}</p>
          </article>
        ))}
    </details>
  )
}

export function Timeline({ thread }: { thread: Thread }) {
  const archive = chapters(thread)
  if (!archive.length) return null
  return (
    <section className="ey-archive">
      <h3>记忆时间线</h3>
      {[...archive].reverse().map((c) => (
        <details key={c.id}>
          <summary>
            <BookOpen />
            {c.level ? `第 ${c.level + 1} 层` : '摘要'}
            <span>
              第 {c.start + 1} 至 {c.through} 轮
            </span>
            <ChevronDown />
          </summary>
          <p>{c.text}</p>
          <Original thread={thread} start={c.start} end={c.through} />
        </details>
      ))}
    </section>
  )
}
