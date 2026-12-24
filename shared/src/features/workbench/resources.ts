import { externalLink } from './generate'

export type Resource = {
  url: string
  label: string
  kind: 'video' | 'audio' | 'image' | 'file' | 'link'
  host: string
  local: boolean
  preview: boolean
}
export const resourceName = {
  image: '图片',
  audio: '音频',
  video: '视频',
  file: '文件',
  link: '链接',
}
export function resource(
  value: string,
  label = '',
  image = false
): Resource | undefined {
  const url = externalLink(value, 4096)
  if (!url) return
  const { pathname, hostname, origin } = new URL(url)
  const ext = pathname.toLowerCase().split('/').at(-1)?.split('.').pop() ?? ''
  let kind: Resource['kind'] = 'link'
  if (/^(mp4|webm|ogv)$/.test(ext)) kind = 'video'
  else if (/^(mp3|ogg|wav|m4a)$/.test(ext)) kind = 'audio'
  else if (/^(pdf|csv|xlsx?|docx?|pptx?|txt|md|zip)$/.test(ext)) kind = 'file'
  else if (image || /^(png|jpe?g|webp|avif|gif)$/.test(ext)) kind = 'image'
  const local = typeof location !== 'undefined' && location.origin === origin
  const host = hostname.replace(/^www\./i, '')
  const preview =
    ['audio', 'video', 'image'].includes(kind) &&
    (local
      ? /^\/static\/media\/[a-z0-9_-]+\.[a-f0-9]{8,16}\.(?:avif|webp|png|jpg|jpeg|mp4|mp3|webm)$/i.test(
          pathname
        ) && url === origin + pathname
      : /^[a-z0-9.-]+\.[a-z]{2,63}$/i.test(hostname) &&
        !/\.(localhost|local|internal|lan|arpa|home|test|invalid|onion)$/i.test(
          hostname
        ) &&
        url.length <= 2048)
  return {
    url,
    kind,
    local,
    host,
    preview,
    label: label && label !== url ? label.slice(0, 100) : resourceName[kind],
  }
}
