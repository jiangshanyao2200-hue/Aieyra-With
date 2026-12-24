import {
  Check,
  ChevronDown,
  X,
  Download,
  ImagePlus,
  MessageCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { useState, useRef } from 'react'

import { Dialog } from './dialog'
import type { Kind } from './session'

export function Choice({
  label,
  value,
  items,
  change,
  disabled = false,
}: {
  label: string
  value: string
  items: string[][]
  change: (value: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type='button'
        className='option'
        aria-haspopup='dialog'
        aria-expanded={open}
        aria-label={label}
        data-value={value}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <span>{label}</span>
        <strong>{items.find(([id]) => id === value)?.[1]}</strong>
        <ChevronDown />
      </button>
      {open && (
        <Dialog title={label} close={() => setOpen(false)}>
          <div
            className='choices'
            onKeyDown={(e) => {
              if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
              const buttons = [...e.currentTarget.querySelectorAll('button')]
              const i = buttons.indexOf(e.target as HTMLButtonElement)
              e.preventDefault()
              buttons[
                (i + (e.key === 'ArrowUp' ? -1 : 1) + buttons.length) %
                  buttons.length
              ]?.focus()
            }}
          >
            {items.map(([id, text]) => (
              <button
                key={id}
                data-value={id}
                type='button'
                aria-pressed={id === value}
                autoFocus={id === value}
                onClick={() => {
                  change(id)
                  setOpen(false)
                }}
              >
                {text}
                {label === '推理强度' && id && (
                  <small aria-hidden='true' className='effort-code'>
                    {id}
                  </small>
                )}
                {id === value && <Check />}
              </button>
            ))}
          </div>
        </Dialog>
      )}
    </>
  )
}

export function Viewer({
  picture,
  close,
  choose,
}: {
  picture: string
  close: () => void
  choose?: (kind: Kind) => void
}) {
  const [zoom, scale] = useState(1)
  const frame = useRef<HTMLDialogElement>(null)
  function adjust(value: number) {
    scale(Math.max(1, Math.min(4, value)))
  }
  return (
    <dialog
      ref={(el) => {
        frame.current = el
        if (el && !el.open) el.showModal()
      }}
      className='viewer'
      aria-label='图片预览'
      onCancel={close}
    >
      <div className='view-controls'>
        <button
          className='icon'
          type='button'
          aria-label='缩小'
          disabled={zoom <= 1}
          onClick={() => adjust(zoom - 0.5)}
        >
          <ZoomOut />
        </button>
        <button type='button' aria-label='适应窗口' onClick={() => scale(1)}>
          {zoom * 100}%
        </button>
        <button
          className='icon'
          type='button'
          aria-label='放大'
          disabled={zoom >= 4}
          onClick={() => adjust(zoom + 0.5)}
        >
          <ZoomIn />
        </button>
        <button
          type='button'
          className='icon'
          aria-label='关闭预览'
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div
        className='view-canvas'
        onDoubleClick={() => adjust(zoom === 1 ? 2 : 1)}
      >
        <div style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}>
          <img src={picture} alt='预览大图' />
        </div>
      </div>
      <div className='view-actions'>
        {choose && (
          <>
            <button
              type='button'
              className='plain'
              onClick={() => choose('chat')}
            >
              <MessageCircle />
              问图
            </button>
            <button
              type='button'
              className='plain'
              onClick={() => choose('image')}
            >
              <ImagePlus />
              改图
            </button>
          </>
        )}
        <a
          href={picture}
          className='plain'
          download={`Aieyra.${picture.split(';')[0].slice(11)}`}
        >
          <Download />
          下载
        </a>
      </div>
    </dialog>
  )
}
