import DOMPurify from 'dompurify'
import { Marked } from 'marked'

import { resource, resourceName, type Resource } from './resources'

const markdown = new Marked({
  breaks: true,
  async: false,
  renderer: {
    html() {
      return ''
    },
    image({ href, text }) {
      const safe = resource(href, text, true)
      if (!safe) return '图片地址不可用'
      // Emit just a label and an inert URL. No image or network is created during parsing.
      return `<a title="attachment" href="${safe.url
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')}">${safe.label
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')}</a>`
    },
  },
})
export function markup(
  text: string,
  live = false,
  preview?: (item: Resource) => void
) {
  const html = markdown.parse(text, { async: false })
  // Only inert text formatting. Do not fetch remote markdown images or allow
  // executable HTML, forms, embedded documents or custom handlers.
  const fragment = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      'p',
      'strong',
      'em',
      'blockquote',
      'ul',
      'ol',
      'li',
      'del',
      'pre',
      'code',
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'table',
      'tbody',
      'thead',
      'tr',
      'th',
      'td',
      'br',
      'hr',
      'a',
    ],
    ALLOWED_ATTR: ['href', 'title', 'start', 'class'],
    ALLOW_DATA_ATTR: false,
    RETURN_DOM_FRAGMENT: true,
  })
  if (!fragment) {
    const plain = document.createDocumentFragment()
    plain.append(document.createTextNode(text))
    return plain
  }
  for (const el of fragment.querySelectorAll('[class]')) {
    if (
      el.tagName !== 'CODE' ||
      !/^language-[a-z0-9+-]{1,18}$/i.test(el.className)
    ) {
      el.removeAttribute('class')
    }
  }
  let actions = 0
  for (const a of fragment.querySelectorAll('a')) {
    const url = a.getAttribute('href') ?? ''
    const file = resource(url, a.textContent ?? '', a.title === 'attachment')
    if (!file || live || !preview || actions >= 48) {
      a.replaceWith(...a.childNodes)
      continue
    }
    actions++
    const action = document.createElement('button')
    action.type = 'button'
    action.title = `查看来源　${file.host}`
    if (file.kind === 'link') {
      action.className = 'inline-link'
      action.append(...a.childNodes)
    } else {
      action.className = 'media-card'
      action.dataset.kind = file.kind
      const label = document.createElement('strong')
      label.dir = 'auto'
      label.textContent = file.label
      const caption = document.createElement('small')
      caption.textContent = `${resourceName[file.kind]}　${file.host}`
      action.append(label, caption)
    }
    action.addEventListener('click', () => preview(file))
    a.replaceWith(action)
  }
  for (const table of fragment.querySelectorAll('table')) {
    const box = document.createElement('div')
    box.className = 'table-scroll'
    box.tabIndex = 0
    table.replaceWith(box)
    box.append(table)
  }
  // Add controls only after sanitization, and copy the literal code as plain text.
  for (const pre of fragment.querySelectorAll('pre')) {
    const code = pre.querySelector('code')
    if (!code) continue
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'copy-code'
    button.textContent = '复制代码'
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(code.textContent ?? '')
        button.textContent = '已复制'
      } catch {
        button.textContent = '请手动复制'
      }
      window.setTimeout(() => {
        button.textContent = '复制代码'
      }, 1800)
    })
    const box = document.createElement('div')
    box.className = 'snippet'
    pre.replaceWith(box)
    const head = document.createElement('div')
    head.className = 'code-bar'
    const language = code.className.match(/^language-([a-z0-9+-]{1,18})$/i)?.[1]
    head.append(language || '代码')
    if (!live) head.append(button)
    box.append(head, pre)
  }
  return fragment
}
