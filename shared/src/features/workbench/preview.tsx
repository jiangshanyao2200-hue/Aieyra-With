import { Copy, Play, ImageIcon } from 'lucide-react'
import { useState } from 'react'

import { Dialog } from './dialog'
import { type Resource, resourceName } from './resources'

export function ResourcePreview({
  file,
  close,
}: {
  file: Resource
  close: () => void
}) {
  const [active, setActive] = useState(file.local && file.preview)
  const [copied, setCopied] = useState('')
  const [failed, setFailed] = useState(false)
  const { kind, url, local } = file
  function renderMedia() {
    if (!local) {
      return (
        <iframe
          title={file.label}
          sandbox='allow-scripts'
          referrerPolicy='no-referrer'
          src={`/workbench-media#${encodeURIComponent(JSON.stringify([kind, url]))}`}
        />
      )
    }
    const props = {
      src: url,
      onError: () => setFailed(true),
      'aria-label': file.label,
    }
    if (kind === 'image') return <img {...props} alt={file.label} />
    if (kind === 'audio') return <audio controls {...props} />
    return <video controls playsInline {...props} />
  }
  return (
    <Dialog title={resourceName[kind]} close={close}>
      <div className='media-panel'>
        <strong dir='auto'>{file.label}</strong>
        <span>{file.host}</span>
        {active && !failed && renderMedia()}
        {failed && <span role='status'>此媒体暂时无法预览</span>}
        <div className='resource-url' dir='ltr'>
          {url}
        </div>
        {file.preview && !active && (
          <p>预览时浏览器将连接上述来源，对方会看到你的 IP 地址。</p>
        )}
        <div className='sheet-foot'>
          <button
            type='button'
            className='plain'
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(url)
                setCopied('已复制')
              } catch {
                setCopied('请手动复制')
              }
            }}
          >
            <Copy />
            {copied || '复制地址'}
          </button>
          {file.preview && !active && (
            <button
              type='button'
              className='primary'
              onClick={() => setActive(true)}
            >
              {kind === 'image' ? <ImageIcon /> : <Play />} 加载
              {resourceName[kind]}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
