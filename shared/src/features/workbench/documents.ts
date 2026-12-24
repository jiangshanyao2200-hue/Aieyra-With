const unsupported = '无法读取文档。请检查是否加密、损坏或内容过大。'
const large = '文档文字超过 96,000 字符，请拆分后上传。'
const check = (text: string) => {
  if (text.length > 96000) throw new Error(large)
  if (!text.trim() || text.includes('\0')) {
    throw new Error('未读到文字，扫描件可截图后请 Eyra 识图。')
  }
  return text
}
async function office(data: ArrayBuffer, extension: string) {
  const worker = new Worker(new URL('./office.worker.ts', import.meta.url), {
    type: 'module',
  })
  const parts = await new Promise<Record<string, string>>((resolve, reject) => {
    const abort = () => {
      worker.terminate()
      reject(new Error(unsupported))
    }
    const timer = setTimeout(abort, 12000)
    worker.addEventListener('message', (e) => {
      clearTimeout(timer)
      worker.terminate()
      if (e.data) resolve(e.data)
      else abort()
    })
    worker.addEventListener('error', () => {
      clearTimeout(timer)
      abort()
    })
    worker.postMessage(data, [data])
  })
  const xml = (s: string) => {
    const doc = new DOMParser().parseFromString(s, 'application/xml')
    if (
      doc.querySelectorAll('parsererror').length ||
      doc.doctype ||
      doc.querySelectorAll('*').length > 120000
    ) {
      throw new Error(unsupported)
    }
    return doc
  }
  const nodes = (root: Document | Element, tag: string) => [
    ...root.getElementsByTagNameNS('*', tag),
  ]
  const plain = (root: Element) =>
    nodes(root, 't')
      .map((t) => t.textContent)
      .join('')
  const names = Object.keys(parts).sort((a, b) =>
    a.localeCompare(b, 'en', { numeric: true })
  )
  let text = ''
  const append = (s: string) => {
    text += `${s}\n`
    if (text.length > 96000) throw new Error(large)
  }
  if (extension === 'xlsx') {
    const shared = parts['xl/sharedStrings.xml']
      ? nodes(xml(parts['xl/sharedStrings.xml']), 'si').map(plain)
      : []
    for (const name of names.filter((k) => k.startsWith('xl/worksheets/'))) {
      append(`[${name.split('/').pop()?.split('.')[0]}]`)
      for (const row of nodes(xml(parts[name]), 'row')) {
        const cells = []
        let rowLength = 0
        for (const c of row.children) {
          if (c.localName !== 'c') continue
          const raw = nodes(c, 'v')[0]?.textContent ?? ''
          const kind = c.getAttribute('t')
          let value = raw
          if (kind === 's') value = shared[Number(raw)] ?? ''
          else if (kind === 'inlineStr') value = plain(c)
          if (value) {
            rowLength += value.length + (c.getAttribute('r')?.length ?? 0) + 2
            if (text.length + rowLength > 96000) throw new Error(large)
            cells.push(`${c.getAttribute('r') ?? ''}=${value.slice(0, 96001)}`)
          }
          if (cells.length > 1000 || value.length > 96000) {
            throw new Error(large)
          }
        }
        if (cells.length) append(cells.join('\t'))
      }
    }
  } else {
    for (const name of names.filter((k) =>
      extension === 'docx'
        ? k === 'word/document.xml'
        : k.startsWith('ppt/slides/')
    )) {
      for (const p of nodes(xml(parts[name]), 'p')) append(plain(p))
    }
  }
  return check(text)
}
async function pdf(data: ArrayBuffer) {
  const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist')
  GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/build/pdf.worker.min.mjs',
    import.meta.url
  ).href
  const task = getDocument({
    data: new Uint8Array(data),
    disableFontFace: true,
    useWorkerFetch: false,
    useWasm: false,
    isOffscreenCanvasSupported: false,
    maxImageSize: 8000000,
    stopAtErrors: true,
  })
  const timer = setTimeout(() => void task.destroy(), 25000)
  let text = ''
  try {
    const doc = await task.promise
    if (doc.numPages > 100) throw new Error('PDF 请控制在 100 页以内。')
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      for (const part of content.items) {
        if ('str' in part) text += part.str + (part.hasEOL ? '\n' : ' ')
        if (text.length > 96000) throw new Error(large)
      }
      text += '\n'
      page.cleanup()
    }
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message === large || error.message.includes('100 页'))
    ) {
      throw error
    }
    throw new Error(unsupported)
  } finally {
    clearTimeout(timer)
    await task.destroy()
  }
  return check(text)
}
export async function readDocument(file: File, ext: string) {
  if (file.size > 10 * 1024 * 1024) throw new Error('文档请控制在 10 MB 以内。')
  const data = await file.arrayBuffer()
  if (ext === 'pdf') return pdf(data)
  if (/^(?:docx|xlsx|pptx)$/u.test(ext)) return office(data, ext)
  if (data.byteLength > 384000) throw new Error(large)
  let text = ''
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    throw new Error('请上传 UTF-8 编码的文本。')
  }
  return check(text)
}
