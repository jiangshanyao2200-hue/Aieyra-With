import { Unzip, UnzipInflate, zipSync } from 'fflate'
// A new worker per operation. Stream in small pieces, require a bounded, plain presentation.
self.addEventListener(
  'message',
  (
    event: MessageEvent<{ data: ArrayBuffer; changes?: Record<string, string> }>
  ) => {
    try {
      const parts: Record<string, Uint8Array> = Object.create(null)
      const slides: Record<string, string> = Object.create(null)
      const seen = new Set<string>()
      let size = 0,
        count = 0,
        textSize = 0
      const zip = new Unzip((file) => {
        const name = file.name
        if (
          ++count > 1500 ||
          !name ||
          name.length > 240 ||
          name.startsWith('/') ||
          /[\\:]/.test(name) ||
          name.includes('\0') ||
          name
            .split('/')
            .some((s) => s === '..' || s === '.' || s === '__proto__') ||
          seen.has(name.toLowerCase()) ||
          (/\.bin$/i.test(name) &&
            !/^ppt\/printerSettings\/printerSettings[1-9]\d{0,2}\.bin$/i.test(
              name
            )) ||
          /(?:macro|vbaproject|activex|embeddings|customui|_xmlsignatures|oleobject|\.exe$|\.html?$|\.js$|\.svg$)/i.test(
            name
          )
        ) {
          throw new Error()
        }
        seen.add(name.toLowerCase())
        if (name.endsWith('/')) return
        let length = 0
        const chunks: Uint8Array[] = []
        file.ondata = (err, data, final) => {
          if (
            err ||
            (size += data.length) > 32 * 1024 * 1024 ||
            (length += data.length) > 12 * 1024 * 1024
          ) {
            throw new Error()
          }
          chunks.push(data)
          if (!final) return
          let part: Uint8Array = new Uint8Array(length)
          let pos = 0
          for (const chunk of chunks) {
            part.set(chunk, pos)
            pos += chunk.length
          }
          if (/\.(rels|xml)$/i.test(name)) {
            if (length > 4 * 1024 * 1024) throw new Error()
            const body = new TextDecoder('utf-8', { fatal: true }).decode(part)
            if (
              /<!DOCTYPE|<!ENTITY|macroEnabled|vbaProject/i.test(body) ||
              body.includes('\0') ||
              (/\.rels$/i.test(name) &&
                /TargetMode\s*=\s*['"]External/i.test(body))
            ) {
              throw new Error()
            }
            if (
              /^ppt\/slides\/slide[1-9]\d{0,2}\.xml$/.test(name) ||
              /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml.rels)$/.test(
                name
              )
            ) {
              if (
                (textSize += body.length) > 6 * 1024 * 1024 ||
                Object.keys(slides).length > 130
              ) {
                throw new Error()
              }
              slides[name] = body
              if (
                event.data.changes &&
                Object.hasOwn(event.data.changes, name)
              ) {
                part = new TextEncoder().encode(event.data.changes[name])
              }
            }
          }
          parts[name] = part
        }
        file.start()
      })
      zip.register(UnzipInflate)
      const bytes = new Uint8Array(event.data.data)
      for (let i = 0; i < bytes.length; i += 4096) {
        zip.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length)
      }
      if (
        !parts['ppt/presentation.xml'] ||
        !parts['[Content_Types].xml'] ||
        !parts['_rels/.rels'] ||
        !parts['ppt/_rels/presentation.xml.rels']
      ) {
        throw new Error()
      }
      if (event.data.changes) {
        const compressed = zipSync(parts, { level: 5 })
        if (compressed.length > 12 * 1024 * 1024) throw new Error()
        self.postMessage(compressed)
      } else self.postMessage(slides)
    } catch {
      self.postMessage(null)
    }
  }
)
