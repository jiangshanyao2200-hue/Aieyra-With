import { generate, safePicture } from '@/features/workbench/generate'
import { containsCredential } from '@/features/workbench/intents'
import type { Model } from '@/features/workbench/session'
import { ensureOfflineDataUrl, measureImage, normalizeReferenceImage } from './workspace-media'
import { sanitizeText } from './works'

export type Image26Quality = 'auto' | 'low' | 'medium' | 'high'
export type Image26Complexity = 'low' | 'medium' | 'high'
export type Image26Format = 'png' | 'webp' | 'jpeg'
export type Image26Background = 'auto' | 'transparent' | 'opaque'
export type Image26InputFidelity = 'low' | 'high'
export type Image26Moderation = 'auto' | 'low'
export type Image26Operation = 'generate' | 'edit' | 'variants'
export type Image26AspectRatio = '1:1' | '3:2' | '2:3' | '16:9' | '9:16'
export type Image26Resolution = '1K' | '2K' | '4K'

export type Image26Defaults = {
  size: string
  quality: Image26Quality
  complexity?: Image26Complexity
  format: Image26Format
}

// Align defaults with Codex CLI & OpenAI GPT Image native API:
// high quality + png format; never force experimental `complexity` unless explicitly requested.
export const DEFAULT_IMAGE26_SETTINGS: Image26Defaults = {
  size: '',
  quality: 'high',
  format: 'png',
}

export const IMAGE26_QUALITIES: readonly Image26Quality[] = ['auto', 'low', 'medium', 'high']
export const IMAGE26_COMPLEXITIES: readonly Image26Complexity[] = ['low', 'medium', 'high']
export const IMAGE26_FORMATS: readonly Image26Format[] = ['png', 'webp', 'jpeg']
export const IMAGE26_BACKGROUNDS: readonly Image26Background[] = ['auto', 'transparent', 'opaque']
export const IMAGE26_INPUT_FIDELITIES: readonly Image26InputFidelity[] = ['low', 'high']
export const IMAGE26_MODERATIONS: readonly Image26Moderation[] = ['auto', 'low']
export const IMAGE26_ASPECT_RATIOS: readonly Image26AspectRatio[] = ['1:1', '3:2', '2:3', '16:9', '9:16']
export const IMAGE26_BATCH_LIMIT = 6
export const IMAGE26_CONCURRENCY = 2

const DEFAULT_1K_SIZES = ['1024x1024', '1536x1024', '1024x1536']
const DEFAULT_2K4K_SIZES = [
  '1024x1024',
  '1536x1024',
  '1024x1536',
  '2048x2048',
  '2048x1152',
  '1152x2048',
  '3840x2160',
  '2160x3840',
]

export type ImageModelFamily =
  | 'gpt-image-2.6'
  | 'gpt-image'
  | 'nano-banana'
  | 'seedream'
  | 'gemini-image'
  | 'dall-e'
  | 'flux'
  | 'generic'

export function imageModelFamily(model?: Model | string): ImageModelFamily {
  const name = (typeof model === 'string' ? model : model?.name ?? '').trim().toLowerCase()
  if (!name) return 'generic'
  if (/^(?:o-)?gpt-image-2\.6(?:[-.:]|$)/i.test(name)) return 'gpt-image-2.6'
  if (/^(?:o-)?gpt-image-/i.test(name)) return 'gpt-image'
  if (/^(?:o-)?nano-banana/i.test(name)) return 'nano-banana'
  if (/^(?:o-)?seedream/i.test(name)) return 'seedream'
  if (name.includes('imagen') || (name.includes('gemini') && name.includes('image'))) return 'gemini-image'
  if (name.startsWith('dall-e')) return 'dall-e'
  if (name.includes('flux')) return 'flux'
  return 'generic'
}

export function isUpscaleImageModel(model?: Model | string): boolean {
  const name = (typeof model === 'string' ? model : model?.name ?? '').trim().toLowerCase()
  return /(?:-upscale|-超分)$/.test(name)
}

export function isAutoSizeModel(model?: Model): boolean {
  const sizes = model?.capabilities?.sizes
  if (!sizes?.length) return false
  return sizes.every((s) => s.trim().toLowerCase() === 'auto')
}

// Go backend serializes Edit with `json:"edit,omitempty"`, so absent `capabilities.edit` on non-GPT/non-Gemini portal models means false.
export function supportsImageEdit(model?: Model): boolean {
  if (!model) return false
  if (model.capabilities && typeof model.capabilities.edit === 'boolean') return model.capabilities.edit
  const fam = imageModelFamily(model)
  if (fam === 'gpt-image-2.6' || fam === 'gpt-image' || fam === 'gemini-image') return true
  if (!model.external && model.capabilities) return false
  return false
}

export function isImage26Model(model?: Model | string): boolean {
  return imageModelFamily(model) === 'gpt-image-2.6'
}

export function isGptImageModel(model?: Model | string): boolean {
  const fam = imageModelFamily(model)
  return fam === 'gpt-image-2.6' || fam === 'gpt-image'
}

export function image26Variant(model?: Model | string): 'flare' | 'sunburst' | '2.6' | undefined {
  const name = (typeof model === 'string' ? model : model?.name ?? '').trim().toLowerCase()
  if (!isImage26Model(name)) return undefined
  if (name.includes('sunburst')) return 'sunburst'
  if (name.includes('flare')) return 'flare'
  return '2.6'
}

function variantPreference(name: string): number {
  const lower = name.toLowerCase()
  const is360 = lower.includes('-360')
  const isSunburst = lower.includes('sunburst')
  const isFlare = lower.includes('flare')
  if (isSunburst && !is360) return 0
  if (isSunburst && is360) return 1
  if (!isFlare && !is360) return 2
  if (isFlare && !is360) return 3
  return 4
}

export function image26ModelsFrom(models: Model[]): Model[] {
  return models
    .filter((m) => isImage26Model(m) && !isUpscaleImageModel(m))
    .sort((a, b) => {
      if (!!a.external !== !!b.external) return a.external ? 1 : -1
      const a2k = supportedImage26Sizes(a).some((s) => s.startsWith('2048')) ? 1 : 0
      const b2k = supportedImage26Sizes(b).some((s) => s.startsWith('2048')) ? 1 : 0
      if (a2k !== b2k) return b2k - a2k
      const va = variantPreference(a.name)
      const vb = variantPreference(b.name)
      if (va !== vb) return va - vb
      return b.name.localeCompare(a.name)
    })
}

function imageModelRank(m: Model): number {
  const lower = m.name.toLowerCase()
  const upscalePenalty = isUpscaleImageModel(m) ? 100 : 0
  const has2k = supportedImage26Sizes(m).some((s) => s.startsWith('2048'))
  const fam = imageModelFamily(m)
  if (fam === 'gpt-image-2.6') {
    return upscalePenalty + variantPreference(lower) * 2 + (has2k ? 0 : 1)
  }
  if (fam === 'gpt-image') {
    const is25 = lower.includes('2.5')
    return upscalePenalty + (is25 ? 14 : 24) + variantPreference(lower) * 2 + (has2k ? 0 : 1)
  }
  if (fam === 'nano-banana') return upscalePenalty + 36
  if (fam === 'seedream') return upscalePenalty + 40
  if (fam === 'gemini-image') return upscalePenalty + 44
  if (fam === 'flux') return upscalePenalty + 48
  if (fam === 'dall-e') return upscalePenalty + 54
  return upscalePenalty + 60
}

// Prioritize highest-quality reliable generation models first while keeping ALL catalog & custom pool image models accessible.
export function workspaceImageModelsFrom(models: Model[]): Model[] {
  return [...models].sort((a, b) => {
    if (!!a.external !== !!b.external) return a.external ? 1 : -1
    const ra = imageModelRank(a)
    const rb = imageModelRank(b)
    if (ra !== rb) return ra - rb
    return b.name.localeCompare(a.name)
  })
}

export function resolveImageModelFromPool(
  pool: Model[],
  fallback?: Model,
  requestedModel?: string,
  requestedGroup?: string
): Model | undefined {
  const cleanName = requestedModel?.trim()
  const cleanGroup = requestedGroup?.trim()
  if (!cleanName) return fallback
  const lowerName = cleanName.toLowerCase()
  const lowerGroup = cleanGroup?.toLowerCase()
  const exactBoth = lowerGroup
    ? pool.find((m) => m.name.toLowerCase() === lowerName && m.group.toLowerCase() === lowerGroup)
    : undefined
  if (exactBoth) return exactBoth
  const exactName = pool.find((m) => m.name.toLowerCase() === lowerName)
  if (exactName) return exactName
  const fuzzy = pool.find((m) => m.name.toLowerCase().includes(lowerName))
  return fuzzy ?? fallback
}

export function describeImageModelBrief(m: Model): string {
  const fam = imageModelFamily(m)
  const auto = isAutoSizeModel(m)
  const editTag = supportsImageEdit(m) ? '文生图/改图' : '仅文生图'
  const sizeTag = auto ? '自适应画幅' : supportedImage26Sizes(m).some((s) => s.startsWith('2048')) ? '支持2K/4K高清' : '标准画幅'
  if (isUpscaleImageModel(m)) return `${m.name} (${m.group} · 超分放大)`
  const styleTag =
    fam === 'gpt-image-2.6'
      ? '旗舰综合/精准构图与文字'
      : fam === 'gpt-image'
        ? 'GPT图像/稳健出图与改图'
        : fam === 'nano-banana'
          ? '写实摄影/自然光影质感'
          : fam === 'seedream'
            ? '东方审美/中文排版海报'
            : fam === 'flux'
              ? '写实质感/艺术创作'
              : '通用生图'
  return `${m.name} (${m.group} · ${editTag} · ${sizeTag} · ${styleTag})`
}

export function supportedImage26Sizes(model: Model): string[] {
  if (isAutoSizeModel(model)) return ['auto']
  const listed = model.capabilities?.sizes?.filter((s) => /^\d+x\d+$/.test(s))
  if (listed?.length) return listed
  const lower = model.name.trim().toLowerCase()
  if (lower === 'dall-e-3') {
    return ['1024x1024', '1792x1024', '1024x1792']
  }
  if (image26Variant(model) === 'sunburst' || /2k|4k/i.test(model.group)) {
    return DEFAULT_2K4K_SIZES
  }
  return DEFAULT_1K_SIZES
}

// Batch cardinality belongs to count/variants, never inside a single visual prompt.
// Prevents Image 2.6 from rendering an unwanted multi-panel grid in a single image.
export function validateSingleImagePrompt(prompt: string, label = 'prompt') {
  const text = prompt.trim()
  if (!text) throw Error(`${label} 不能为空。`)
  if (text.length > 16000) throw Error(`${label} 过长，请精简到 16,000 字以内。`)
  if (containsCredential(text)) throw Error(`${label} 含有疑似敏感凭据，已阻止发送。`)
  const outsideQuotes = text.replace(/[“「『"][\s\S]*?[”」』"]/g, '')
  const chinese =
    /(?:^|[\n。；;！!，,])\s*(?:请|帮我|为我|再|继续|并行|批量|分别|一次|总共|共|各自|独立|高质量地|\s)*(?:生成|绘制|画出|画|制作|输出|产出)\s*(?:共|总共|至少|分别|独立|不同风格的|不同的|高质量的|\s)*([\d一二两三四五六七八九十百千万]+)\s*(?:张|幅|套|版)/g
  const english =
    /\b(?:generate|create|produce|draw|render)\s+(?:(?:a\s+total\s+of|at\s+least|exactly)\s+)?(\d+|two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:different|independent|separate|distinct|minimalist|high[- ]quality)\s+)*(?:images|pictures|variations|versions|options|candidates|posters|photos|artworks|concepts|designs|styles|scenes|frames|shots|portraits|panels)\b/gi
  const conflicts = [...outsideQuotes.matchAll(chinese), ...outsideQuotes.matchAll(english)].filter(
    (m) => !['1', '一'].includes(m[1])
  )
  if (conflicts.length) {
    throw Error(
      `${label} 包含批次数量指令“${conflicts[0][0].trim()}”。请将张数放在 count，将不同画面写入 variants，每条 prompt 只描述一张独立画面。`
    )
  }
  const collage = outsideQuotes.match(
    /(?:四宫格|九宫格|六宫格|三联图|多格拼图|拼接图|拼图对照|\b(?:2x2|3x3|2×2|3×3)\s*grid\b|\bsplit[- ]screen\b|\btriptych\b|\bmulti[- ]panel\b|\bcontact\s+sheet\b)/i
  )
  if (collage) {
    throw Error(
      `${label} 包含多格拼接词“${collage[0]}”。单条 prompt 只能描述一张独立完整画面，请用 variants 或 image_batch_workflow 分开生成每张图。`
    )
  }
  const rawCanvasRef = outsideQuotes.match(/(?:^|[\s,，。；;（(])(@?(?:IMG|GRP|TPL|DOC)-\d+)\b/i)
  if (rawCanvasRef) {
    throw Error(
      `${label} 中不要直接写画布编号“${rawCanvasRef[1]}”（生图模型无法识别画布编号）。请把编号放在 source_codes，在 prompt 里用清晰视觉语言描述“参考图 1 / 参考图 2”要保留或修改的元素。`
    )
  }
}

const ratioPreference: Record<Image26AspectRatio, Record<Image26Resolution, string[]>> = {
  '1:1': {
    '1K': ['1024x1024', '2048x2048'],
    '2K': ['2048x2048', '1024x1024'],
    '4K': ['2048x2048', '1024x1024'],
  },
  '3:2': {
    '1K': ['1536x1024', '2048x1152'],
    '2K': ['1536x1024', '2048x1152', '2048x2048'],
    '4K': ['3840x2160', '2048x1152', '1536x1024'],
  },
  '2:3': {
    '1K': ['1024x1536', '1152x2048'],
    '2K': ['1024x1536', '1152x2048', '2048x2048'],
    '4K': ['2160x3840', '1152x2048', '1024x1536'],
  },
  '16:9': {
    '1K': ['1536x1024', '2048x1152'],
    '2K': ['2048x1152', '1536x1024', '2048x2048'],
    '4K': ['3840x2160', '2048x1152', '1536x1024'],
  },
  '9:16': {
    '1K': ['1024x1536', '1152x2048'],
    '2K': ['1152x2048', '1024x1536', '2048x2048'],
    '4K': ['2160x3840', '1152x2048', '1024x1536'],
  },
}

function normalizeAspectRatio(raw?: string): Image26AspectRatio | undefined {
  if (!raw) return undefined
  const clean = raw.trim().replace(/[：/]/g, ':')
  if ((IMAGE26_ASPECT_RATIOS as readonly string[]).includes(clean)) {
    return clean as Image26AspectRatio
  }
  const m = clean.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/)
  if (!m) return undefined
  const ratio = Number(m[1]) / Math.max(0.01, Number(m[2]))
  if (ratio > 1.65) return '16:9'
  if (ratio > 1.15) return '3:2'
  if (ratio < 0.62) return '9:16'
  if (ratio < 0.87) return '2:3'
  return '1:1'
}

function closestAllowedSize(allowed: string[], raw: string): string | undefined {
  const m = raw.trim().toLowerCase().replace(/[×*]/g, 'x').match(/^(\d+)x(\d+)$/)
  if (!m) return undefined
  const w = Number(m[1])
  const h = Number(m[2])
  if (!w || !h) return undefined
  const targetRatio = w / h
  const targetArea = w * h
  let best = allowed[0]
  let bestScore = Number.POSITIVE_INFINITY
  for (const s of allowed) {
    const [aw, ah] = s.split('x').map(Number)
    if (!aw || !ah) continue
    const ratioDiff = Math.abs(Math.log((aw / ah) / targetRatio))
    const areaDiff = Math.abs(Math.log((aw * ah) / targetArea)) * 0.25
    const score = ratioDiff + areaDiff
    if (score < bestScore) {
      bestScore = score
      best = s
    }
  }
  return best
}

export function resolveImage26Size(
  model: Model,
  opts: {
    size?: string
    aspect_ratio?: Image26AspectRatio | string
    resolution?: Image26Resolution
    defaultSize?: string
    strictSize?: boolean
  }
): string {
  if (isAutoSizeModel(model)) {
    return 'auto'
  }
  const allowed = supportedImage26Sizes(model)
  const explicit = opts.size?.trim().toLowerCase().replace(/[×*]/g, 'x')
  if (explicit && explicit !== 'auto') {
    if (allowed.includes(explicit)) return explicit
    if (opts.strictSize !== false) {
      throw Error(
        `当前分组的 ${model.name} 不支持尺寸 ${opts.size!.trim()}；可用尺寸：${allowed.join('、')}。`
      )
    }
    const nearest = closestAllowedSize(allowed, explicit)
    if (nearest) return nearest
  }
  const has2K = allowed.includes('2048x2048') || allowed.includes('2048x1152')
  const targetRes: Image26Resolution = opts.resolution ?? (has2K ? '2K' : '1K')
  const normalizedRatio = normalizeAspectRatio(opts.aspect_ratio)
  if (normalizedRatio && ratioPreference[normalizedRatio]) {
    const picked = ratioPreference[normalizedRatio][targetRes].find((s) => allowed.includes(s))
    if (picked) return picked
    const fallback =
      normalizedRatio === '16:9' || normalizedRatio === '3:2'
        ? allowed.find((s) => {
            const [w, h] = s.split('x').map(Number)
            return w > h
          })
        : normalizedRatio === '9:16' || normalizedRatio === '2:3'
          ? allowed.find((s) => {
              const [w, h] = s.split('x').map(Number)
              return h > w
            })
          : allowed.find((s) => {
              const [w, h] = s.split('x').map(Number)
              return w === h
            })
    if (fallback) return fallback
  }
  if (opts.defaultSize && allowed.includes(opts.defaultSize)) return opts.defaultSize
  return (
    allowed.find((s) => s === '2048x1152') ??
    allowed.find((s) => s === '2048x2048') ??
    allowed.find((s) => s === '1536x1024') ??
    allowed.find((s) => s === '1024x1024') ??
    allowed[0]
  )
}

export type Image26VariantInput = {
  title?: string
  prompt: string
}

export type Image26Request = {
  operation?: Image26Operation
  prompt: string
  title?: string
  size?: string
  aspect_ratio?: Image26AspectRatio
  resolution?: Image26Resolution
  quality?: Image26Quality
  complexity?: Image26Complexity
  output_format?: Image26Format
  background?: Image26Background
  input_fidelity?: Image26InputFidelity
  moderation?: Image26Moderation
  count?: number
  variants?: Image26VariantInput[]
  referenceImages?: string[]
}

export type PlannedImage26Task = {
  index: number
  label: string
  prompt: string
  size: string
  aspectRatio?: Image26AspectRatio
  quality: Image26Quality
  complexity?: Image26Complexity
  format: Image26Format
  background?: Image26Background
  inputFidelity?: Image26InputFidelity
  moderation?: Image26Moderation
  operation: Image26Operation
}

export function appendAspectRatioToPrompt(prompt: string, aspectRatio?: Image26AspectRatio, size?: string): string {
  const cleanPrompt = prompt.trim()
  let ratioText = ''
  if (aspectRatio === '1:1') ratioText = '1:1 square composition'
  else if (aspectRatio === '16:9') ratioText = '16:9 widescreen landscape composition'
  else if (aspectRatio === '9:16') ratioText = '9:16 vertical portrait composition'
  else if (aspectRatio === '3:2') ratioText = '3:2 landscape composition'
  else if (aspectRatio === '2:3') ratioText = '2:3 portrait composition'
  else if (size && /^\d+x\d+$/.test(size)) {
    const [w, h] = size.split('x').map(Number)
    if (w && h) {
      ratioText = w === h ? '1:1 square composition' : w > h ? `${w}:${h} landscape composition` : `${w}:${h} portrait composition`
    }
  }
  if (!ratioText) return cleanPrompt
  if (/aspect ratio|画幅|宽高比|长宽比|画面比例|正方形|1:1|16:9|9:16|3:2|2:3|widescreen|vertical portrait/i.test(cleanPrompt)) {
    return cleanPrompt
  }
  return `${cleanPrompt}\nAspect ratio: ${ratioText}.`.slice(0, 16000)
}

function planImageTasksInternal(
  model: Model,
  input: Image26Request,
  defaults: Image26Defaults,
  strict26: boolean
): PlannedImage26Task[] {
  if (strict26 && !isImage26Model(model)) {
    throw Error(
      `当前版本 image_gen 工具仅适配 Image 2.6（如 gpt-image-2.6-flare / gpt-image-2.6-sunburst），请先选择 Image 2.6 生图模型。`
    )
  }
  if (!model?.name?.trim()) {
    throw Error(
      `当前尚未选择生图模型（推荐 Image 2.6，如 gpt-image-2.6-flare / gpt-image-2.6-sunburst），请先在输入框下方「配置」中选择生图模型。`
    )
  }
  const operation: Image26Operation = input.operation ?? (input.variants?.length ? 'variants' : input.referenceImages?.length ? 'edit' : 'generate')
  if (operation === 'edit' && !input.referenceImages?.length) {
    throw Error('edit 操作需要通过 source_codes 指定至少一张画布原图。')
  }
  if (input.referenceImages?.length && !supportsImageEdit(model)) {
    throw Error(`当前生图模型 ${model.name} 不支持参考改图，请切换为支持改图的生图模型。`)
  }
  if ((input.referenceImages?.length ?? 0) > 4) {
    throw Error('单次生图/改图最多使用 4 张参考图。')
  }
  validateSingleImagePrompt(input.prompt, 'prompt')
  const normalizedAspect = normalizeAspectRatio(input.aspect_ratio)
  const size = resolveImage26Size(model, {
    size: input.size,
    aspect_ratio: normalizedAspect,
    resolution: input.resolution,
    defaultSize: defaults.size,
    strictSize: strict26,
  })
  const autoSized = size === 'auto'
  const quality = input.quality && IMAGE26_QUALITIES.includes(input.quality) ? input.quality : defaults.quality
  const complexity =
    input.complexity && IMAGE26_COMPLEXITIES.includes(input.complexity)
      ? input.complexity
      : defaults.complexity
  const background =
    input.background && IMAGE26_BACKGROUNDS.includes(input.background) ? input.background : undefined
  const inputFidelity =
    input.input_fidelity && IMAGE26_INPUT_FIDELITIES.includes(input.input_fidelity) && input.referenceImages?.length
      ? input.input_fidelity
      : undefined
  const moderation =
    input.moderation && IMAGE26_MODERATIONS.includes(input.moderation) ? input.moderation : undefined
  const rawFormat = typeof input.output_format === 'string' && input.output_format.toLowerCase() === 'jpg'
    ? 'jpeg'
    : input.output_format
  let format = rawFormat && IMAGE26_FORMATS.includes(rawFormat) ? rawFormat : defaults.format
  if (background === 'transparent' && format === 'jpeg') {
    format = 'png'
  }

  if (input.variants?.length) {
    if (input.variants.length > IMAGE26_BATCH_LIMIT) {
      throw Error(`单次最多生成 ${IMAGE26_BATCH_LIMIT} 张图片。`)
    }
    const base = input.prompt.trim()
    return input.variants.map((variant, i) => {
      validateSingleImagePrompt(variant.prompt, `variants[${i}].prompt`)
      const specific = variant.prompt.trim()
      const merged = specific === base ? specific : `${base}\n\n${specific}`
      const finalPrompt = autoSized ? appendAspectRatioToPrompt(merged, normalizedAspect, input.size) : merged
      return {
        index: i,
        label: (variant.title?.trim() || `方案 ${i + 1}`).slice(0, 48),
        prompt: finalPrompt,
        size,
        ...(normalizedAspect ? { aspectRatio: normalizedAspect } : {}),
        quality,
        ...(complexity ? { complexity } : {}),
        format,
        ...(background ? { background } : {}),
        ...(inputFidelity ? { inputFidelity } : {}),
        ...(moderation ? { moderation } : {}),
        operation,
      }
    })
  }

  const rawCount = Number.isFinite(input.count) ? Math.round(input.count!) : 1
  const count = Math.max(1, Math.min(IMAGE26_BATCH_LIMIT, rawCount))
  const singlePrompt = autoSized
    ? appendAspectRatioToPrompt(input.prompt.trim(), normalizedAspect, input.size)
    : input.prompt.trim()
  return Array.from({ length: count }, (_, i) => ({
    index: i,
    label: count > 1 ? `图 ${i + 1}` : (input.title?.trim() || '图片').slice(0, 48),
    prompt: singlePrompt,
    size,
    ...(normalizedAspect ? { aspectRatio: normalizedAspect } : {}),
    quality,
    ...(complexity ? { complexity } : {}),
    format,
    ...(background ? { background } : {}),
    ...(inputFidelity ? { inputFidelity } : {}),
    ...(moderation ? { moderation } : {}),
    operation,
  }))
}

export function planImage26Tasks(
  model: Model,
  input: Image26Request,
  defaults: Image26Defaults = DEFAULT_IMAGE26_SETTINGS
): PlannedImage26Task[] {
  return planImageTasksInternal(model, input, defaults, true)
}

export function planWorkspaceImageTasks(
  model: Model,
  input: Image26Request,
  defaults: Image26Defaults = DEFAULT_IMAGE26_SETTINGS
): PlannedImage26Task[] {
  return planImageTasksInternal(model, input, defaults, false)
}

export type Image26ItemResult = {
  index: number
  label: string
  src: string
  prompt: string
  revisedPrompt?: string
  width?: number
  height?: number
  fallbackFrom?: string
  meta: {
    model: string
    group: string
    size: string
    quality: Image26Quality
    complexity?: Image26Complexity
    format: Image26Format
    background?: Image26Background
    inputFidelity?: Image26InputFidelity
  }
}

type ModelHealthEntry = {
  genFailedAt?: number
  editFailedAt?: number
  editRouteBroken?: boolean
  genRouteBroken?: boolean
  lastError?: string
  successes: number
}

const TRANSIENT_COOLDOWN_MS = 90_000

export class ImageModelHealthTracker {
  private readonly records = new Map<string, ModelHealthEntry>()

  private keyOf(m: Model): string {
    return `${m.group}::${m.name.toLowerCase()}`
  }

  markSuccess(model: Model, isEdit: boolean): void {
    const k = this.keyOf(model)
    const cur = this.records.get(k) ?? { successes: 0 }
    cur.successes++
    if (isEdit) {
      cur.editFailedAt = undefined
      cur.editRouteBroken = false
    } else {
      cur.genFailedAt = undefined
      cur.genRouteBroken = false
    }
    cur.lastError = undefined
    this.records.set(k, cur)
  }

  markFailure(model: Model, isEdit: boolean, reason: string, routeBroken = false): void {
    const k = this.keyOf(model)
    const cur = this.records.get(k) ?? { successes: 0 }
    if (isEdit) {
      cur.editFailedAt = Date.now()
      if (routeBroken) cur.editRouteBroken = true
    } else {
      cur.genFailedAt = Date.now()
      if (routeBroken) cur.genRouteBroken = true
    }
    cur.lastError = reason.slice(0, 140)
    this.records.set(k, cur)
  }

  isHealthy(model: Model, isEdit: boolean): boolean {
    const cur = this.records.get(this.keyOf(model))
    if (!cur) return true
    if (isEdit) {
      if (cur.editRouteBroken) return false
      if (cur.editFailedAt && Date.now() - cur.editFailedAt < TRANSIENT_COOLDOWN_MS) return false
    } else {
      if (cur.genRouteBroken) return false
      if (cur.genFailedAt && Date.now() - cur.genFailedAt < TRANSIENT_COOLDOWN_MS) return false
    }
    return true
  }

  statusNote(model: Model): string {
    const cur = this.records.get(this.keyOf(model))
    if (!cur) return ''
    if (cur.editRouteBroken && cur.genRouteBroken) return '⚠ 通道异常'
    if (cur.editRouteBroken) return '⚠ 改图暂不可用'
    if (cur.genRouteBroken) return '⚠ 文生图暂不可用'
    if (cur.lastError && ((cur.genFailedAt && Date.now() - cur.genFailedAt < TRANSIENT_COOLDOWN_MS) || (cur.editFailedAt && Date.now() - cur.editFailedAt < TRANSIENT_COOLDOWN_MS))) {
      return '⚠ 暂忙'
    }
    return ''
  }

  pickFallbacks(primary: Model, pool: Model[], isEdit: boolean, maxCount = 2): Model[] {
    const pKey = this.keyOf(primary)
    const pIs360 = primary.name.toLowerCase().includes('-360')
    const candidates = workspaceImageModelsFrom(pool).filter((m) => {
      if (this.keyOf(m) === pKey) return false
      if (isUpscaleImageModel(m)) return false
      if (isEdit && !supportsImageEdit(m)) return false
      return this.isHealthy(m, isEdit)
    })
    // Prefer an alternate upstream channel first (e.g. -360 vs XinAI) when primary failed due to route issues!
    candidates.sort((a, b) => {
      const aAltRoute = a.name.toLowerCase().includes('-360') !== pIs360 ? 0 : 1
      const bAltRoute = b.name.toLowerCase().includes('-360') !== pIs360 ? 0 : 1
      if (aAltRoute !== bAltRoute) return aAltRoute - bAltRoute
      return imageModelRank(a) - imageModelRank(b)
    })
    return candidates.slice(0, maxCount)
  }
}

// Strict pre-billing self-healing classifier:
// NEVER auto-fallback on HTTP 504, client timeouts, or uncertain 500/502 ("勿重复提交") to eliminate multi-charge risk!
export function isSelfHealableModelError(message: string): { healable: boolean; routeBroken: boolean } {
  if (!message) return { healable: false, routeBroken: false }
  if (
    /勿重复提交|无法确认|超时|timeout|timed out|HTTP 504|[（(]504[)）]|content_policy|safety|moderation_blocked|违规|敏感|余额|额度不足|quota|balance|登录已失效|HTTP 401|[（(]401[)）]/i.test(
      message
    )
  ) {
    return { healable: false, routeBroken: false }
  }
  if (
    /images endpoint requires an image model|不支持参考改图|unsupported edit|not an image model|model_not_found|无可用渠道|no available channel|该模型暂不支持|HTTP 404|[（(]404[)）]/i.test(
      message
    )
  ) {
    return { healable: true, routeBroken: true }
  }
  if (
    /本次不计费|HTTP (?:400|403|429|503|529)|[（(](?:400|403|429|503|529)[)）]|请求参数不符合接口要求|限流|服务暂不可用|暂忙/i.test(
      message
    )
  ) {
    return { healable: true, routeBroken: false }
  }
  return { healable: false, routeBroken: false }
}

function buildModelWirePayload(
  targetModel: Model,
  current: PlannedImage26Task,
  picture?: string,
  morePictures: string[] = []
) {
  const supportsGptImageOpts = isGptImageModel(targetModel)
  const supportsComplexity = isImage26Model(targetModel) && !!current.complexity
  const autoSized = isAutoSizeModel(targetModel)
  const resolvedSize = autoSized
    ? ''
    : resolveImage26Size(targetModel, {
        size: current.size === 'auto' ? undefined : current.size,
        aspect_ratio: current.aspectRatio,
        strictSize: false,
      })
  const wireSize = resolvedSize && resolvedSize !== 'auto' ? resolvedSize : ''
  const prompt = !wireSize
    ? appendAspectRatioToPrompt(current.prompt, current.aspectRatio, current.size)
    : current.prompt
  return {
    kind: 'image' as const,
    model: targetModel,
    prompt,
    ...(wireSize ? { size: wireSize } : {}),
    ...(supportsGptImageOpts ? { quality: current.quality, format: current.format } : {}),
    ...(supportsComplexity ? { complexity: current.complexity } : {}),
    ...(supportsGptImageOpts && current.background ? { background: current.background } : {}),
    ...(supportsGptImageOpts && current.moderation ? { moderation: current.moderation } : {}),
    ...(supportsGptImageOpts && picture && current.inputFidelity ? { inputFidelity: current.inputFidelity } : {}),
    ...(picture ? { picture } : {}),
    ...(morePictures.length ? { morePictures } : {}),
  }
}

async function runSingleModelAttempt(
  user: number,
  targetModel: Model,
  current: PlannedImage26Task,
  picture: string | undefined,
  morePictures: string[],
  signal: AbortSignal
) {
  const basePayload = buildModelWirePayload(targetModel, current, picture, morePictures)
  try {
    const res = await generate(user, basePayload, signal, () => {})
    return { res, usedPayload: basePayload }
  } catch (firstErr) {
    if (signal.aborted) throw firstErr
    const msg = firstErr instanceof Error ? firstErr.message : ''
    const isPreBillingParam400 =
      /(?:HTTP 400|[（(]400[)）])/i.test(msg) &&
      !/images endpoint requires an image model|unsupported edit|不支持参考改图/i.test(msg) &&
      /(?:invalid_request_error|请求参数不符合接口要求|请检查模型、内容长度和生成参数|unknown_parameter|unsupported)/i.test(msg)
    if (!isPreBillingParam400) throw firstErr
    const hasOptionalCompatFields = Boolean(
      basePayload.size ||
        basePayload.complexity ||
        basePayload.background ||
        basePayload.moderation ||
        basePayload.inputFidelity
    )
    const sentGptFields = Boolean(basePayload.quality || basePayload.format)
    // Case A: optional size/background/complexity fields were sent -> strip them while preserving high quality + format (skip if generate.ts already retried invalid_request_error!)
    const generateAlreadyStripped =
      hasOptionalCompatFields &&
      /invalid_request_error|unknown_parameter|unsupported_parameter|does not support|not supported/i.test(msg)
    if (hasOptionalCompatFields && !generateAlreadyStripped) {
      const ratioPrompt = appendAspectRatioToPrompt(current.prompt, current.aspectRatio, current.size)
      const leanPayload = {
        kind: 'image' as const,
        model: targetModel,
        prompt: ratioPrompt,
        ...(sentGptFields ? { quality: current.quality, format: current.format } : {}),
        ...(picture ? { picture } : {}),
        ...(morePictures.length ? { morePictures } : {}),
      }
      const res = await generate(user, leanPayload, signal, () => {})
      return { res, usedPayload: leanPayload }
    }
    // Case B: only quality/format remained (e.g. auto-size model or generate.ts already stripped optional fields) -> retry bare minimal once!
    if (!sentGptFields) throw firstErr
    const ratioPrompt = appendAspectRatioToPrompt(current.prompt, current.aspectRatio, current.size)
    const barePayload = {
      kind: 'image' as const,
      model: targetModel,
      prompt: ratioPrompt,
      ...(picture ? { picture } : {}),
      ...(morePictures.length ? { morePictures } : {}),
    }
    const res = await generate(user, barePayload, signal, () => {})
    return { res, usedPayload: barePayload }
  }
}

export async function executeImage26Tasks(opts: {
  user: number
  model: Model
  tasks: PlannedImage26Task[]
  referenceImages?: string[]
  fallbackModels?: Model[]
  healthTracker?: ImageModelHealthTracker
  signal: AbortSignal
  onProgress?: (done: number, total: number, task: PlannedImage26Task) => void
  onFallback?: (from: Model, to: Model, reason: string) => void
  onItemDone?: (result: Image26ItemResult) => void | Promise<void>
  onItemError?: (index: number, message: string) => void | Promise<void>
}): Promise<{ results: Image26ItemResult[]; errors: { index: number; message: string }[] }> {
  const { user, model, tasks, fallbackModels = [], healthTracker, signal, onProgress, onFallback, onItemDone, onItemError } = opts
  const rawRefs = (opts.referenceImages ?? []).slice(0, 4)
  // Divide total reference-image byte budget across 1–4 refs so multi-ref edit JSON stays cleanly under 2 MB (zero HTTP 413!).
  const perRefBytes = Math.max(260_000, Math.floor(1_250_000 / Math.max(1, rawRefs.length)))
  const normalizedRefs: string[] = []
  for (const raw of rawRefs) {
    signal.throwIfAborted()
    normalizedRefs.push(await normalizeReferenceImage(raw, perRefBytes))
  }
  const [picture, ...morePictures] = normalizedRefs
  const isEdit = !!picture
  const results: Image26ItemResult[] = []
  const errors: { index: number; message: string }[] = []
  let cursor = 0
  let completed = 0

  const worker = async () => {
    while (cursor < tasks.length) {
      signal.throwIfAborted()
      const current = tasks[cursor++]
      onProgress?.(completed, tasks.length, current)
      let activeModel = model
      let fallbackFrom: string | undefined
      try {
        // If primary model is already known broken for this op in session, jump straight to a healthy model in pool!
        const candidateQueue: Model[] = []
        if (healthTracker && !healthTracker.isHealthy(model, isEdit) && fallbackModels.length) {
          const healthyAlts = healthTracker.pickFallbacks(model, fallbackModels, isEdit, 2)
          candidateQueue.push(...healthyAlts, model)
        } else {
          candidateQueue.push(model)
          if (fallbackModels.length) {
            const alts = healthTracker
              ? healthTracker.pickFallbacks(model, fallbackModels, isEdit, 2)
              : workspaceImageModelsFrom(fallbackModels)
                  .filter((m) => m.name !== model.name && !isUpscaleImageModel(m) && (!isEdit || supportsImageEdit(m)))
                  .slice(0, 2)
            candidateQueue.push(...alts)
          }
        }

        let res: Awaited<ReturnType<typeof generate>> | undefined
        let usedPayload: ReturnType<typeof buildModelWirePayload> | { size?: string; quality?: Image26Quality; format?: Image26Format; complexity?: Image26Complexity; background?: Image26Background; inputFidelity?: Image26InputFidelity } | undefined
        let lastErr: unknown
        for (let attemptIdx = 0; attemptIdx < candidateQueue.length; attemptIdx++) {
          const candidate = candidateQueue[attemptIdx]
          if (attemptIdx === 0 && candidate.name !== model.name) {
            fallbackFrom = model.name
            onFallback?.(model, candidate, '主模型当前不可用，已自动切换可用生图模型')
          } else if (attemptIdx > 0) {
            const reason = lastErr instanceof Error ? lastErr.message : '主模型不可用'
            fallbackFrom = model.name
            onFallback?.(activeModel, candidate, reason)
          }
          activeModel = candidate
          try {
            const attempt = await runSingleModelAttempt(user, candidate, current, picture, morePictures, signal)
            res = attempt.res
            usedPayload = attempt.usedPayload
            healthTracker?.markSuccess(candidate, isEdit)
            break
          } catch (attemptErr) {
            if (signal.aborted) throw attemptErr
            lastErr = attemptErr
            const msg = attemptErr instanceof Error ? attemptErr.message : ''
            const check = isSelfHealableModelError(msg)
            if (check.healable) {
              healthTracker?.markFailure(candidate, isEdit, msg, check.routeBroken)
            }
            if (!check.healable || attemptIdx === candidateQueue.length - 1) {
              throw attemptErr
            }
          }
        }
        if (!res) throw lastErr ?? Error('生图未返回结果。')
        signal.throwIfAborted()
        let src = safePicture(res.picture || '') || ''
        if (src && !src.startsWith('data:')) {
          src = await ensureOfflineDataUrl(src, signal)
        }
        if (!src || !src.startsWith('data:')) {
          throw Error('未收到可离线保存的图像数据。')
        }
        const dims = await measureImage(src)
        const safeRevised = res.content ? sanitizeText(res.content, 16000) : ''
        const actualSize = dims ? `${dims.width}x${dims.height}` : usedPayload?.size || current.size
        const metaSize = usedPayload?.size || (dims ? actualSize : 'auto')
        const item: Image26ItemResult = {
          index: current.index,
          label: current.label,
          src,
          prompt: current.prompt,
          ...(safeRevised ? { revisedPrompt: safeRevised } : {}),
          ...(dims ? { width: dims.width, height: dims.height } : {}),
          ...(fallbackFrom && activeModel.name !== fallbackFrom ? { fallbackFrom } : {}),
          meta: {
            model: activeModel.name,
            group: activeModel.group,
            size: metaSize,
            quality: (usedPayload?.quality as Image26Quality | undefined) ?? current.quality,
            ...(usedPayload?.complexity ? { complexity: usedPayload.complexity as Image26Complexity } : {}),
            format: (usedPayload?.format as Image26Format | undefined) ?? current.format,
            ...(usedPayload?.background ? { background: usedPayload.background as Image26Background } : {}),
            ...(usedPayload?.inputFidelity ? { inputFidelity: usedPayload.inputFidelity as Image26InputFidelity } : {}),
          },
        }
        results.push(item)
        completed++
        await onItemDone?.(item)
      } catch (err) {
        if (signal.aborted) throw err
        let message = err instanceof Error ? err.message : '生图失败。'
        if (/images endpoint requires an image model/i.test(message)) {
          message = `${message}（当前模型暂不支持参考改图，请切换其他支持改图的生图模型重试）`
        }
        errors.push({ index: current.index, message })
        completed++
        await onItemError?.(current.index, message)
      }
    }
  }

  const workers = Array.from({ length: Math.min(IMAGE26_CONCURRENCY, tasks.length) }, () => worker())
  await Promise.all(workers)
  results.sort((a, b) => a.index - b.index)
  return { results, errors }
}
