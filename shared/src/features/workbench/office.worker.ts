import { Unzip, UnzipInflate } from 'fflate'

// Only the text bearing parts. Never inflate media, links, embeddings or macros.
self.addEventListener('message', (event: MessageEvent<ArrayBuffer>) => {
  try {
    const result: Record<string, string> = Object.create(null)
    const bytes = new Uint8Array(event.data)
    let count = 0,
      total = 0,
      files = 0
    const unpack = new Unzip((file) => {
      if (++count > 2048) throw new Error()
      if (
        !/^(?:xl\/(?:sharedStrings|workbook|worksheets\/sheet\d{1,3})|word\/document|ppt\/slides\/slide\d{1,3})\.xml$/.test(
          file.name
        )
      ) {
        return
      }
      if (
        ++files > 128 ||
        (file.originalSize ?? 0) > 4194304 ||
        file.name in result
      ) {
        throw new Error()
      }
      const decoder = new TextDecoder('utf-8', { fatal: true })
      let size = 0,
        content = ''
      file.ondata = (err, data, final) => {
        if (
          err ||
          (total += data.length) > 8388608 ||
          (size += data.length) > 4194304
        ) {
          throw new Error()
        }
        content += decoder.decode(data, { stream: !final })
        if (final) {
          if (/<!DOCTYPE|<!ENTITY/iu.test(content)) throw new Error()
          result[file.name] = content
        }
      }
      file.start()
    })
    unpack.register(UnzipInflate)
    for (let i = 0; i < bytes.length; i += 4096) {
      unpack.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length)
    }
    if (files === 0 || Object.keys(result).length !== files) throw new Error()
    self.postMessage(result)
  } catch {
    self.postMessage(null)
  }
})
