import { ChevronDown, MessageCircle, Image as ImageIcon } from 'lucide-react'

import { multiplier } from './messages'
import type { Kind, Model } from './session'

export function ModelButtons({
  chat,
  image,
  opened,
  disabled,
  effort,
  open,
}: {
  chat?: Model
  image?: Model
  opened?: string
  disabled: boolean
  effort?: string
  open: (k: Kind) => void
}) {
  const render = (k: Kind, m: Model | undefined, option?: string) => {
    const label = k === 'chat' ? '对话' : '生图'
    const selected = k === 'chat'
    const name = m?.name || label
    const description = m
      ? [m.name, m.group, multiplier(m.multiplier), option]
          .filter(Boolean)
          .join('　')
      : `选择${label}模型`
    const Icon = k === 'chat' ? MessageCircle : ImageIcon
    return (
      <button
        type='button'
        className='engine'
        data-trigger={k}
        aria-pressed={selected}
        aria-haspopup='dialog'
        aria-expanded={opened === k}
        aria-label={`选择${label}模型`}
        aria-description={description}
        title={description}
        disabled={disabled}
        onClick={() => open(k)}
      >
        <Icon aria-hidden='true' />
        <span dir='auto'>{name}</span>
        <ChevronDown aria-hidden='true' />
      </button>
    )
  }
  return (
    <div className='engine-pair' role='group' aria-label='模型选择'>
      {render('chat', chat, effort)}
      {render('image', image, '由 Eyra 构思并调用')}
    </div>
  )
}
