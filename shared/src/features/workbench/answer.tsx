import {
  Check,
  Clock3,
  ChartNoAxesColumn,
  AtSign,
  ScanEye,
  ImagePlus,
  ScrollText,
  Copy,
  Download,
  ImageIcon,
  TextCursorInput,
  ChevronRight,
  FileText,
  Monitor,
} from 'lucide-react'
import { memo, useMemo, useState, useLayoutEffect, useRef } from 'react'

import { textDownload } from './attachments'
import { Viewer } from './controls'
import { Dialog } from './dialog'
import { safePicture, externalLink } from './generate'
import { readReply, multiplier } from './messages'
import { ResourcePreview } from './preview'
import { resource, type Resource } from './resources'
import { localReceipt, type Turn, type Kind, type Model } from './session'
import { clock } from './progress'
import { local as host } from './local'
import { LogBody } from './work-log'

// Most short messages do not need the Markdown parser or sanitizer bundle.
type Renderer = typeof import('./rich-text').markup
let renderer: Renderer | undefined
const renderText: Renderer = (text, live, open) => {
  if (renderer && text.length <= 140000) {
    try {
      return renderer(text, live, open)
    } catch {
      /* Text remains readable. */
    }
  }
  return plainText(text)
}
function useRenderer(text: string, plain = false): Renderer {
  const format =
    !plain &&
    text.length <= 140000 &&
    /[\n*_~\x60[\]<>#|]|https?:|^\s*(?:[-+] |\d+[.)] )/imu.test(text)
  const [ready, setReady] = useState(!!renderer)
  useLayoutEffect(() => {
    if (!format || ready) return
    let mounted = true
    void import('./rich-text')
      .then((module) => {
        renderer = module.markup
        if (mounted) setReady(true)
      })
      .catch(() => {})
    return () => {
      mounted = false
    }
  }, [format, ready])
  return format && ready && renderer ? renderText : plainText
}
function plainText(text: string) {
  const fragment = document.createDocumentFragment()
  const p = document.createElement('p')
  p.className = 'preserve'
  p.textContent = text
  fragment.append(p)
  return fragment
}

export function WorkPulse() {
  return (
    <span className="work-pulse" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  )
}

// Reconcile stable blocks, painting just the new tail of streamed text. Use a
// bounded cadence for Markdown layout and avoid rewriting already read blocks.
export const StreamingText = memo(function StreamingText({
  text,
  plain = false,
}: {
  text: string
  plain?: boolean
}) {
  const markup = useRenderer(text, plain)
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(text)
  const painted = useRef(0)
  latest.current = text
  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    function paint() {
      if (!el) return
      const str = latest.current
      const start = performance.now()
      const feed = el.closest('.feed')
      const follow =
        feed && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 82
      const fragment = markup(str, true)
      let i = 0
      while (
        i < el.childNodes.length &&
        i < fragment.childNodes.length &&
        el.childNodes[i].isEqualNode(fragment.childNodes[i])
      ) {
        i++
      }
      const old = [...el.childNodes].slice(i)
      const nodes = [...fragment.childNodes].slice(i)
      const before = old.map((n) => n.textContent ?? '').join('')
      let overlap = 0
      const after = nodes.map((n) => n.textContent ?? '').join('')
      if (after.startsWith(before)) overlap = before.length
      for (const n of old) n.remove()
      el.append(...nodes)
      if (
        nodes.length &&
        str.length < 32000 &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        const last = el.lastElementChild
        if (last && !last.matches('.snippet,.table-scroll')) {
          const walker = document.createTreeWalker(last, NodeFilter.SHOW_TEXT)
          let tail: Text | undefined
          while (walker.nextNode()) tail = walker.currentNode as Text
          if (tail && tail.length) {
            let from = Math.max(
              0,
              tail.length - Math.min(70, after.length - overlap)
            )
            if (from < tail.length) {
              if (from > 0 && /[\uDC00-\uDFFF]/u.test(tail.data[from])) from--
              const addition = from ? tail.splitText(from) : tail
              const span = document.createElement('span')
              span.className = 'incoming'
              addition.replaceWith(span)
              span.append(addition)
            }
          }
        }
      }
      if (feed && follow) feed.scrollTop = feed.scrollHeight
      painted.current = start
    }
    const gap = latest.current.length > 24000 ? 240 : 68
    const until = painted.current + gap - performance.now()
    if (!painted.current || until <= 0) {
      paint()
      return
    }
    const id = window.setTimeout(paint, until)
    return () => window.clearTimeout(id)
  }, [text, markup])
  return <div className="preserve live-body" ref={host} aria-live="off" />
})

function CopyText({ text }: { text: string }) {
  const [state, set] = useState('')
  return (
    <button
      type="button"
      className="plain"
      title="复制"
      aria-label="复制"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          set('已复制')
        } catch {
          set('请手动复制')
        }
        setTimeout(() => set(''), 1800)
      }}
    >
      {state ? <Check /> : <Copy />}
      {state}
    </button>
  )
}

export type Speaker = { name: string; avatar: string }
export function Face({ person }: { person?: Speaker }) {
  const [failed, hide] = useState(false)
  if (!person) return <span className="face eyra-face" aria-hidden="true" />
  const image =
    person.avatar &&
    /^data:image\/(?:png|jpeg|webp);base64,/i.test(person.avatar)
  return image && !failed ? (
    <img
      alt=""
      loading="lazy"
      decoding="async"
      className="face person-face"
      src={person.avatar}
      onError={() => hide(true)}
    />
  ) : (
    <span aria-hidden="true" className="face person-face">
      {[...(person.name || '我')][0]}
    </span>
  )
}
const sentTime = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
export function You({ person, at }: { person: Speaker; at?: number }) {
  return (
    <div className="speaker-you">
      {typeof at === 'number' &&
        Number.isFinite(at) &&
        at > 0 &&
        at <= 8640000000000000 && (
          <time dateTime={new Date(at).toISOString()}>
            {sentTime.format(at)}
          </time>
        )}
      <strong dir="auto">{person.name || '我'}</strong>
      <Face person={person} />
    </div>
  )
}
export function Eyra({
  model,
  status,
  role,
}: {
  model?: Model
  status?: string
  role?: Speaker
}) {
  return (
    <div className="author" role={status ? 'status' : undefined}>
      <Face person={role?.avatar ? role : undefined} />
      <div className="byline">
        <strong>{role?.name || 'Eyra'}</strong>
        {model && (
          <span className="model-credit">
            <b>{model.group}</b>
            {model.multiplier !== undefined && (
              <em>{multiplier(model.multiplier)}</em>
            )}
            <span>{model.name}</span>
          </span>
        )}
      </div>
      {status && (
        <span className="writing">
          <WorkPulse />
          {status}
        </span>
      )}
    </div>
  )
}
const Formatted = memo(function Formatted({
  text,
  open,
  plain,
}: {
  text: string
  open: (file: Resource) => void
  plain: boolean
}) {
  const markup = useRenderer(text, plain)
  const target = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    target.current?.replaceChildren(markup(text, false, open))
  }, [text, markup, open])
  return <div className="bubble" ref={target} />
})
function downloadReport(title: string, content: HTMLElement) {
  // Reuse the already sanitized DOM; the standalone file has no active content.
  const doc = document.implementation.createHTMLDocument(title)
  const policy = doc.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content =
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
  const charset = doc.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  doc.head.prepend(charset, policy)
  const viewport = doc.createElement('meta')
  viewport.name = 'viewport'
  viewport.content = 'width=device-width, initial-scale=1'
  const style = doc.createElement('style')
  style.textContent =
    'body{margin:auto;padding:5vw;max-width:760px;color:#252238;background:#faf9fd;font:16px/1.85 system-ui,sans-serif;overflow-wrap:anywhere}header{color:#76568f;font-size:14px;letter-spacing:.12em;border-bottom:1px solid #ddd4eb;padding-bottom:20px}h1,h2,h3{line-height:1.4;margin-top:1.65em}h1{font-size:1.85em}pre,.table-scroll{overflow:auto}code{background:#ece7f6}pre{padding:14px;border-radius:10px;background:#ece7f6}table{border-collapse:collapse;width:100%}th,td{padding:8px;border:1px solid #dcd8e4}th{background:#ebe6f8}blockquote{border-left:3px solid #ac83d7;padding-left:16px;margin:1em 0}a{color:#664097}'
  doc.head.append(viewport, style)
  const header = doc.createElement('header')
  header.textContent = 'Eyra  /  工作台报告'
  const main = content.cloneNode(true) as HTMLElement
  main
    .querySelectorAll('.media-card,.inline-link')
    .forEach((n) => n.replaceWith(n.textContent ?? ''))
  main.querySelectorAll('button,.code-bar').forEach((n) => n.remove())
  doc.body.append(header, main)
  const blob = new Blob(['<!doctype html>', doc.documentElement.outerHTML], {
    type: 'text/html;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${title.replaceAll(/[^\p{L}\p{N} _.-]/gu, '').slice(0, 55) || 'Eyra'}.html`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
function Report({
  info,
  incomplete,
}: {
  info: { title: string; body: string }
  incomplete?: boolean
}) {
  const [open, set] = useState(false)
  const [media, select] = useState<Resource>()
  const markdownBody = info.body.startsWith(`${info.title}\n`)
    ? `# ${info.body}`
    : info.body
  const markup = useRenderer(open ? markdownBody : '')
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (open) {
      body.current?.replaceChildren(markup(markdownBody, false, select))
    }
  }, [markdownBody, open, markup])
  return (
    <>
      <button className="report-link" type="button" onClick={() => set(true)}>
        <span className="report-icon">
          <FileText />
        </span>
        <span>
          <strong>{info.title}</strong>
          <small>
            {incomplete ? '未完成' : '报告'}　{' '}
            {info.body.length.toLocaleString()} 字符　点击阅读
          </small>
        </span>
        <ChevronRight />
      </button>
      {open && (
        <Dialog title="Eyra 的报告" close={() => set(false)}>
          <div className="report-controls">
            <span>
              {incomplete ? '未完成　' : ''}
              {info.body.length.toLocaleString()} 字符
            </span>
            <button
              type="button"
              className="plain"
              onClick={() => {
                if (body.current) downloadReport(info.title, body.current)
              }}
            >
              <Download />
              保存 HTML
            </button>
          </div>
          <div className="markdown report-body" ref={body} />
          {media && (
            <ResourcePreview file={media} close={() => select(undefined)} />
          )}
        </Dialog>
      )}
    </>
  )
}
// Each slot is stable while a streamed bubble grows, including identical messages.
const slot = ['first', 'second', 'third', 'tail']
export const LiveReply = memo(function LiveReply({
  text,
  plain,
}: {
  text: string
  plain: boolean
}) {
  const display = readReply(text, true, '', plain)
  return (
    <div className="reply-stack">
      {display.parts.map((part, i) => (
        <StreamingText key={slot[i]} text={part} plain={plain} />
      ))}
      {display.report && (
        <div className="report-link drafting">
          <span className="report-icon">
            <FileText />
          </span>
          <span>
            <strong>{display.report.title}</strong>
            <small>
              正在写报告　{Math.ceil(display.report.body.length / 50) * 50}{' '}
              字符左右
            </small>
          </span>
          <WorkPulse />
        </div>
      )}
    </div>
  )
})

function SentMaterials({
  turn,
  source,
  onPreview,
}: {
  turn: Turn
  source?: string
  onPreview: (url: string) => void
}) {
  if (turn.items?.length) {
    return (
      <div className="sent-materials">
        {turn.items.map((a) =>
          a.kind === 'photo' ? (
            <button key={a.code} type="button" aria-label={`预览参考图 ${a.code}`} onClick={() => onPreview(a.url)}>
              <img alt="参考图" loading="lazy" src={a.url} />
              <small>{a.code}</small>
            </button>
          ) : (
            <button key={a.code} type="button" disabled={!a.blob} onClick={() => void import('./edition').then((m) => m.takeFile(a))}>
              <b>{a.code}</b>
              {a.name}
            </button>
          )
        )}
      </div>
    )
  }
  return (
    <>
      {source?.startsWith('data:') && (
        <button className="sent-photo" type="button" aria-label="预览参考图" onClick={() => onPreview(source)}>
          <img src={source} alt="参考图" loading="lazy" />
        </button>
      )}
      {turn.documentName && <div className="sent-file">{turn.documentName}</div>}
    </>
  )
}

function PictureBlock({
  turn,
  picture,
  onPhoto,
  onPreview,
}: {
  turn: Turn
  picture: string
  onPhoto?: (url: string, kind: Kind) => void
  onPreview: (url: string) => void
}) {
  const [showPrompt, peek] = useState(false)
  return (
    <div className="picture-block">
      <button className="print" type="button" aria-label="查看大图" onClick={() => onPreview(picture)}>
        <img alt={turn.prompt} src={picture} loading="lazy" />
      </button>
      <div className="picture-actions">
        {onPhoto && (
          <button type="button" onClick={() => onPhoto(picture, 'chat')}>
            <AtSign />
            基于此图继续
          </button>
        )}
        <a className="download" href={picture} download={['Aieyra-', turn.at, '.', picture.split(';')[0].slice(11)].join('')}>
          <Download />
          下载原图
        </a>
        {onPhoto && (
          <>
            <button type="button" onClick={() => onPhoto(picture, 'chat')}>
              <ScanEye />
              问图
            </button>
            <button type="button" onClick={() => onPhoto(picture, 'image')}>
              <ImagePlus />
              改图
            </button>
          </>
        )}
        <button type="button" onClick={() => peek(true)}>
          <ScrollText />
          提示词
        </button>
      </div>
      {showPrompt && (
        <Dialog title="提示词" close={() => peek(false)}>
          <p className="preserve">{turn.imagePrompt || turn.prompt}</p>
          <small>{[turn.planner, turn.render?.size, turn.render?.quality, turn.render?.format, turn.render?.complexity].filter(Boolean).join('　')}</small>
          <div className="sheet-foot">
            <CopyText text={turn.imagePrompt || turn.prompt} />
          </div>
          {turn.content && turn.content !== turn.imagePrompt && (
            <details>
              <summary>模型修订</summary>
              <p>{turn.content}</p>
            </details>
          )}
        </Dialog>
      )}
    </div>
  )
}

function ReplyReceipt({
  turn,
  localRecord,
  copyText,
  reuse,
}: {
  turn: Turn
  localRecord: boolean
  copyText: string
  reuse?: (turn: Turn) => void
}) {
  const [detail, expand] = useState<'trace' | 'usage'>()
  const usage = turn.usage
  return (
    <>
      <div className="receipt" data-expanded={!!detail}>
        {turn.trace && (
          <button
            className="plain log-control"
            type="button"
            aria-expanded={detail === 'trace'}
            aria-label="工作记录"
            title="工作记录"
            onClick={() => expand(detail === 'trace' ? undefined : 'trace')}
          >
            <Clock3 />
            <span>工作记录</span>
            <time>{clock(turn.trace.elapsed)}</time>
          </button>
        )}
        {turn.content && <CopyText text={localRecord ? turn.content : copyText} />}
        {!turn.incomplete && reuse && (
          <button type="button" className="plain" title="复用提示词" aria-label="复用提示词" onClick={() => reuse(turn)}>
            <TextCursorInput />
          </button>
        )}
        {usage && (
          <button
            type="button"
            className="plain"
            aria-label="用量明细"
            title="用量明细"
            aria-expanded={detail === 'usage'}
            onClick={() => expand(detail === 'usage' ? undefined : 'usage')}
          >
            <ChartNoAxesColumn />
          </button>
        )}
      </div>
      {detail === 'trace' && turn.trace && (
        <div className="work-log detail-sheet">
          <LogBody trace={turn.trace} prompt={turn.incomplete ? turn.imagePrompt : undefined} />
        </div>
      )}
      {detail === 'usage' && usage && (
        <div className="token-sheet detail-sheet">
          <span>
            输入 <b>{usage.input.toLocaleString()}</b>
          </span>
          <span>
            输出 <b>{usage.output.toLocaleString()}</b>
          </span>
          <span>
            缓存命中 <b>{typeof usage.cached === 'number' ? usage.cached.toLocaleString() : '未上报'}</b>
            {typeof usage.cached === 'number' && usage.input > 0 && usage.cached <= usage.input && (
              <strong> {((usage.cached / usage.input) * 100).toFixed(1)}%</strong>
            )}
          </span>
        </div>
      )}
    </>
  )
}

function renderInlineLead(text: string) {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)
  let offset = 0
  return parts.map((seg) => {
    const start = offset
    offset += seg.length
    if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 2) {
      return <code key={`c-${start}`}>{seg.slice(1, -1)}</code>
    }
    if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
      return <strong key={`b-${start}`}>{seg.slice(2, -2)}</strong>
    }
    return seg
  })
}

export const Answer = memo(function Answer({
  turn,
  person,
  model,
  reuse,
  onPhoto,
  roleAvatar,
  hideFailure = false,
  onRetry,
  onSwitch,
  onFile,
}: {
  roleAvatar?: string
  hideFailure?: boolean
  onRetry?: () => void
  onSwitch?: () => void
  onFile?: (file: import('./edition').TextFile) => void
  onPhoto?: (url: string, kind: Kind) => void
  turn: Turn
  person: Speaker
  model: Model
  reuse?: (turn: Turn) => void
}) {
  const picture = useMemo(() => safePicture(turn.picture ?? ''), [turn.picture])
  const [view, preview] = useState('')
  const [media, select] = useState<Resource>()
  const [tools, reveal] = useState(false)
  const reply = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (!tools) return
    const dismiss = (e: PointerEvent) => {
      if (e.target instanceof Node && !reply.current?.contains(e.target)) reveal(false)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [tools])
  const remote = picture?.startsWith('https://') ? resource(picture, '生成的图片', true) : undefined
  const source = useMemo(() => safePicture(turn.source ?? ''), [turn.source])
  const display = useMemo(
    () => readReply(turn.content, false, turn.prompt, !!turn.documentName || turn.kind !== 'chat'),
    [turn.content, turn.prompt, turn.documentName, turn.kind]
  )
  const localRecord = !!host && localReceipt(turn)
  const sources = turn.sources?.filter((link) => externalLink(link))
  const copyText = [...display.parts, display.report?.body].filter(Boolean).join('\n\n')
  return (
    <article className="exchange">
      {media && <ResourcePreview file={media} close={() => select(undefined)} />}
      <You person={person} at={turn.at} />
      <SentMaterials turn={turn} source={source} onPreview={preview} />
      <div className="question preserve">{turn.prompt}</div>
      <section
        className="reply"
        ref={reply}
        data-tools={tools}
        aria-label={localRecord && !turn.lead ? '本机记录' : `${turn.roleName || 'Eyra'} 的回复`}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) reveal(false)
        }}
        onClick={(e) => {
          if (!(e.target instanceof Element) || e.target.closest('button,a,details,dialog,pre,.table-scroll') || window.getSelection()?.toString()) {
            return
          }
          if (e.target.closest('.bubble,.byline') && window.matchMedia('(hover:none)').matches) reveal((v) => !v)
        }}
      >
        {(!localRecord || turn.lead) && (
          <Eyra
            model={turn.local && !turn.lead ? undefined : model}
            role={{ name: turn.roleName || 'Eyra', avatar: roleAvatar || turn.roleAvatar || '' }}
          />
        )}
        {turn.trimmed && <small className="window-note">本次只带入了最近的完整对话，原文仍保留。</small>}
        {turn.pictureCode && <small className="window-note">图片 {turn.pictureCode}</small>}
        {turn.lead && <div className="image-lead bubble">{renderInlineLead(turn.lead)}</div>}
        {turn.trace?.switched && <div className="work-switch">本次已切换至 {turn.trace.switched}</div>}
        {host?.receipt && !!turn.extension && <host.receipt turn={turn} />}
        {localRecord && turn.content && (
          <div className="local-notice" role="note" aria-label="本机状态">
            <span>
              <Monitor aria-hidden="true" />
              本机
            </span>
            <div>{turn.content}</div>
          </div>
        )}
        {!localRecord && turn.kind === 'chat' && (
          <div className="markdown reply-stack">
            {display.parts.map((part, i) => (
              <Formatted key={slot[i]} text={part} open={select} plain={!!turn.documentName} />
            ))}
            {display.report && <Report info={display.report} incomplete={turn.incomplete} />}
          </div>
        )}
        {picture?.startsWith('data:') && <PictureBlock turn={turn} picture={picture} onPhoto={onPhoto} onPreview={preview} />}
        {view && (
          <Viewer
            picture={view}
            close={() => preview('')}
            choose={onPhoto ? (k) => { preview(''); onPhoto(view, k) } : undefined}
          />
        )}
        {turn.searched && (
          <div className="sources">
            {sources?.length ? (
              sources.map((link, index) => (
                <button type="button" key={link} onClick={() => select(resource(link))}>
                  <b>{index + 1}</b> {new URL(link).hostname.replace(/^www\./u, '')}
                </button>
              ))
            ) : (
              <span>{turn.verifiedSearch ? '已联网检索' : '上游未返回检索凭据，无法确认联网'}</span>
            )}
          </div>
        )}
        {remote && (
          <button className="external" type="button" onClick={() => select(remote)}>
            <ImageIcon /> 查看生成图片　{remote.host}
          </button>
        )}
        {turn.revision && (
          <div className="file-result">
            <strong>
              {turn.revision.file.code}　{turn.revision.file.name}
            </strong>
            <details>
              <summary>查看改动　{turn.revision.changes} 处</summary>
              <pre>{turn.revision.preview}</pre>
              {turn.revision.changes > 12 && <small>预览前 12 处改动</small>}
            </details>
            <div>
              <button type="button" onClick={() => void import('./edition').then((m) => turn.revision && m.takeFile(turn.revision.file))}>
                下载副本
              </button>
              <button type="button" disabled={!onFile} onClick={() => turn.revision && onFile?.(turn.revision.file)}>
                继续编辑
              </button>
            </div>
          </div>
        )}
        {!turn.revision && !localRecord && !!turn.content && turn.documentName && !turn.incomplete && (
          <button type="button" className="plain download-text" onClick={() => textDownload(turn.content, turn.documentName)}>
            <Download />
            下载 TXT
          </button>
        )}
        {turn.failure && !hideFailure && (
          <div className="work-failed" role={onSwitch ? 'alert' : undefined}>
            <span title={turn.incomplete ? '本轮未计入上下文' : undefined}>{onSwitch ? '模型服务暂时不可用' : turn.failure}</span>
            {onRetry && <button type="button" onClick={onRetry}>重试</button>}
            {onSwitch && <button type="button" onClick={onSwitch}>切换模型</button>}
          </div>
        )}
        {turn.incomplete && (!turn.failure || hideFailure) && <span className="interrupted">未完成　不计入上下文</span>}
        <button type="button" className="tap-info" aria-label="消息操作" aria-expanded={tools} onClick={() => reveal(!tools)}>
          •••
        </button>
        <ReplyReceipt turn={turn} localRecord={localRecord} copyText={copyText} reuse={reuse} />
      </section>
    </article>
  )
})
