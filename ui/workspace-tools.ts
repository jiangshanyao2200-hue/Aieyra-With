import type { Field, FunctionToolDef } from '@/features/workbench/agent/native-tools'
import type { Model } from '@/features/workbench/session'
import {
  IMAGE26_ASPECT_RATIOS,
  IMAGE26_BACKGROUNDS,
  IMAGE26_BATCH_LIMIT,
  IMAGE26_COMPLEXITIES,
  IMAGE26_FORMATS,
  IMAGE26_INPUT_FIDELITIES,
  IMAGE26_MODERATIONS,
  IMAGE26_QUALITIES,
  describeImageModelBrief,
  executeImage26Tasks,
  isGptImageModel,
  isImage26Model,
  planWorkspaceImageTasks,
  resolveImageModelFromPool,
  supportedImage26Sizes,
  type Image26AspectRatio,
  type Image26Background,
  type Image26Complexity,
  type Image26Format,
  type Image26InputFidelity,
  type Image26Moderation,
  type Image26Operation,
  type Image26Quality,
  type Image26Resolution,
  type Image26VariantInput,
  type ImageModelHealthTracker,
} from './image-gen-26'
import {
  runCanvasManage,
  runDocumentCreate,
  runDocumentEdit,
  runDocumentRead,
} from './workspace-doc-tools'
import {
  analysisOnly,
  drawingSources,
  imageSelection,
  inferRequestedAspectRatio,
  resolveInspectTargets,
} from './workspace/image-targets'
import { prepareVisionImage, type VisionImageDetail } from './workspace-media'
import { addWork, clean, workFeedback, type Board, type ImageSlot, type Work } from './works'
import { runAskUserTool, type AskUserAnswer, type AskUserOption, type AskUserRequest } from './workspace/ask-user'
import { createContainer, findContainerByRef, worksInContainer } from './workspace/board-ops'
import type { EnqueueImageJobInput, WorkspaceImageJobManager } from './workspace/image-jobs'
import {
  buildImageDigest,
  formatImageDigestLine,
  makeAnnotatedContactSheet,
  type SheetItem,
} from './workspace/canvas-render'
import {
  runImageBatchWorkflow,
  runPromptTemplateTool,
  runViewCanvasOverview,
} from './workspace/workflow-tool'

export type { AskUserAnswer, AskUserOption, AskUserRequest }

const str = (description: string, extra?: Partial<Field>): Field => ({
  type: 'string',
  description,
  ...extra,
})
const int = (description: string, minimum?: number, maximum?: number): Field => ({
  type: 'integer',
  description,
  ...(minimum !== undefined ? { minimum } : {}),
  ...(maximum !== undefined ? { maximum } : {}),
})
const bool = (description: string): Field => ({ type: 'boolean', description })

function customTool(
  name: string,
  description: string,
  properties: Record<string, Field>,
  required: string[]
): FunctionToolDef {
  return {
    type: 'function',
    name,
    description,
    strict: false,
    custom: true,
    parameters: {
      type: 'object',
      properties: {
        say: str('可选：一句简短自然的中文，说明此刻正在做什么，便于用户实时看到进度。'),
        ...properties,
      },
      required,
      additionalProperties: false,
    },
  }
}

function buildImageGenDef(_imageModel?: Model, _imageModels?: Model[]): FunctionToolDef {
  const variantItem: Field = {
    type: 'object',
    properties: {
      title: str('可选：该版本的简短名称，如“极简白底”“胶片夜景”。'),
      prompt: str('必填：该张图的独立单帧视觉画面描述；严禁写“第1张/共3张/拼图”等批次词。'),
    },
    required: ['prompt'],
    additionalProperties: false,
  }
  return customTool(
    'image_gen',
    'Aieyra Workspace 全模型生图与改图工具（默认最高品质）。支持文生图（generate）、基于画布原图参考编辑（edit）以及一次并行产出多款独立单帧方案（variants/count）。成果直接落入左侧无限画布，当前默认模型与可用模型池见系统说明。',
    {
      operation: str(
        '操作类型：generate=文生图或参考生图；edit=基于 source_codes 原图编辑并保留原图；variants=并行生成多种风格/构图方案。',
        { enum: ['generate', 'edit', 'variants'] }
      ),
      model: str('可选：从当前生图模型池中指定或自主切换的生图模型名；留空使用当前默认主力模型并在失败时自动回退。'),
      group: str('可选：配合 model 指定的分组名；留空自动匹配。'),
      prompt: str(
        '必填：面向单帧画面的顶级视觉提示词（主体、构图、景别、光影、配色、真实材质微纹理、逐字文字与风格）。生图模型每次只画一张独立画面，严禁把“生成3张/三种风格/四宫格拼图”等数量调度词写进 prompt，也不要直接写 @IMG-01（请明确描述参考图1/图2的视觉分工）。多张用 count 或 variants。'
      ),
      title: str('画布卡片标题（简短直观，不含 @）。'),
      size: str('精确像素尺寸（优先于 aspect_ratio），支持 auto 或当前分组尺寸列表（如 1024x1024、1536x1024、1024x1536）。'),
      aspect_ratio: str('画面比例（如 1:1、3:2、2:3、16:9、9:16），未填 size 时自动映射到当前模型最佳分辨率。'),
      resolution: str('清晰度档位；默认按分组自动选择 1K/2K，仅当用户明确要求 4K 时传 4K。', {
        enum: ['1K', '2K', '4K'],
      }),
      quality: str('画质档位（默认 high，遵循 GPT Image 规范）。', { enum: [...IMAGE26_QUALITIES] }),
      output_format: str('输出图像格式（默认 png；透明背景请用 png/webp）。', { enum: [...IMAGE26_FORMATS, 'jpg'] }),
      background: str('GPT Image 原生背景控制：transparent=透明抠图/图标，opaque=实底，auto=自动（仅需时传）。', {
        enum: [...IMAGE26_BACKGROUNDS],
      }),
      input_fidelity: str('GPT Image 改图保真度（仅 edit 生效）：high=高保真保留人物五官/Logo/版式，low=允许更大重绘自由度。', {
        enum: [...IMAGE26_INPUT_FIDELITIES],
      }),
      moderation: str('可选内容审查档位（auto/low，默认省略）。', { enum: [...IMAGE26_MODERATIONS] }),
      complexity: str('可选兼容字段（默认省略，仅在明确需要时指定）。', {
        enum: [...IMAGE26_COMPLEXITIES],
      }),
      count: int('独立生图张数（1-6）。多张图自动并行并归入同一图片组卡片。', 1, IMAGE26_BATCH_LIMIT),
      variants: {
        type: 'array',
        description: '多款独立方案（2-6 项）；每项自动与顶层 prompt 共同约束合并。',
        items: variantItem,
        minItems: 2,
        maxItems: IMAGE26_BATCH_LIMIT,
      },
      source_codes: {
        type: 'array',
        description:
          '画布作品编号（如 ["IMG-01", "IMG-02"]，最多 4 张图片，按顺序作为参考图 1/2/3/4；即使用户未 @，也可传入你从画布定位到的清晰目标编号，若存在多张候选不确定请先用 ask_user 确认）。edit 时必填；也可传入文档编号建立图文关联。',
        items: str('画布作品编号，如 IMG-01 或 DOC-01'),
        maxItems: 4,
      },
      container_code: str('可选：将生成的图片直接归入指定图片容器（如 GRP-01）。'),
      continuous: bool('可选：仅当用户明确要求持续/不断生图（如“持续画下去直到我喊停”）时设为 true。'),
      continuous_goal: str('可选：持续生图的目标与方向摘要，供下一轮审图后自动迭代参考。'),
      max_waves: int('可选：单次授权的持续生图最大轮次（默认 4，最多 10；用户随时可停止或延长）。', 1, 10),
    },
    ['prompt']
  )
}

function buildWorkflowAndTemplateDefs(): FunctionToolDef[] {
  const batchItem: Field = {
    type: 'object',
    properties: {
      title: str('该张成品标题。'),
      prompt: str('必填：该张图的独立单帧纯视觉画面提示词（不含批次数量词）。'),
      model: str('可选：为该项单独指定模型池内的生图模型名。'),
      group: str('可选：配合 model 指定的分组名。'),
      operation: str('可选：generate 或 edit。', { enum: ['generate', 'edit'] }),
      source_codes: {
        type: 'array',
        description: '可选：该项参考的原图编号（按顺序传给生图模型）。',
        items: str('图片编号，如 IMG-01'),
        maxItems: 4,
      },
      aspect_ratio: str('可选：画面比例（如 1:1、3:2、2:3、16:9、9:16、4:3、4:5 等）。'),
      size: str('可选：精确尺寸。'),
      resolution: str('可选：1K/2K/4K。', { enum: ['1K', '2K', '4K'] }),
      quality: str('可选：画质（默认 high）。', { enum: [...IMAGE26_QUALITIES] }),
      output_format: str('可选：输出格式。', { enum: [...IMAGE26_FORMATS, 'jpg'] }),
      background: str('可选：背景（auto/transparent/opaque）。', { enum: [...IMAGE26_BACKGROUNDS] }),
      input_fidelity: str('可选：改图保真度（low/high，仅 edit 生效）。', { enum: [...IMAGE26_INPUT_FIDELITIES] }),
      moderation: str('可选：内容审查档位（auto/low，默认省略）。', { enum: [...IMAGE26_MODERATIONS] }),
      complexity: str('可选：兼容复杂度参数（默认省略）。', { enum: [...IMAGE26_COMPLEXITIES] }),
    },
    required: ['prompt'],
    additionalProperties: false,
  }
  return [
    customTool(
      'image_batch_workflow',
      '工作流批量生图/改图工具：并行执行批量替换标题文字、批量美化、容器内逐张精修或套用模板批量出图（1–12 项），自动归入图片容器；在异步模式下立即后台并行运行并在完成后自动回传进行批量视觉验收。',
      {
        title: str('本次批量任务/目标容器名称。'),
        model: str('可选：本批默认使用的生图模型名（留空使用当前主力模型并自动自愈回退）。'),
        group: str('可选：配合 model 指定的分组名。'),
        target_container_code: str('可选：归入已有容器编号（如 GRP-01）；留空且 >=2 项时自动新建容器。'),
        verify_contact_sheet: bool('可选：完成后是否自动生成带编号的拼接验收图（默认 true）。'),
        continuous: bool('可选：仅当用户明确要求持续/不断批量出图时设为 true。'),
        continuous_goal: str('可选：持续批量生图的目标摘要。'),
        max_waves: int('可选：持续批量生图最大轮次（默认 4，最多 10）。', 1, 10),
        items: {
          type: 'array',
          description: '批量任务清单（1–12 项），每项独立并行执行，单张失败不中断其余项。',
          items: batchItem,
          minItems: 1,
          maxItems: 12,
        },
      },
      ['items']
    ),
    customTool(
      'image_queue_control',
      '查看或控制后台异步生图队列与持续生图状态（查看进度、停止持续续画、取消单张或全部后台生图任务）。',
      {
        action: str('队列动作：status=查看队列进度；stop_continuous=停止持续续画（保留当前在画任务）；cancel_job=取消指定任务；cancel_all=取消全部排队和在画任务。', {
          enum: ['status', 'stop_continuous', 'cancel_job', 'cancel_all'],
        }),
        job_id: str('可选：action=cancel_job 时填写的任务编号（如 JOB-01）。'),
      },
      ['action']
    ),
    customTool(
      'prompt_template',
      '查看、创建、迭代优化或删除可复用的提示词模板（可绑定画布参考图）。',
      {
        action: str('模板操作', { enum: ['list', 'save', 'delete'] }),
        code: str('更新或删除模板时的编号（如 TPL-01）。'),
        name: str('模板名称。'),
        prompt: str('核心提示词框架。'),
        rules: str('可选：风格约束或避坑规则。'),
        notes: str('可选：本轮优化备注。'),
        ref_codes: {
          type: 'array',
          description: '可选：绑定的参考图片编号（最多 4 张）。',
          items: str('图片编号'),
          maxItems: 4,
        },
      },
      ['action']
    ),
  ]
}

function buildDocumentDefs(): FunctionToolDef[] {
  const pageItem: Field = {
    type: 'object',
    properties: { title: str('小节或章节标题（可为空）。'), body: str('该节正文内容。') },
    required: ['body'],
    additionalProperties: false,
  }
  const editHunkItem: Field = {
    type: 'object',
    properties: {
      before: str('原文中需要被替换的精确片段。'),
      after: str('替换后的新文本。'),
    },
    required: ['before', 'after'],
    additionalProperties: false,
  }
  return [
    customTool(
      'document_create',
      '在左侧无限画布上新建一份可编辑文档（报告、文章、方案、大纲、笔记或小说章节），支持 Markdown 或分段 pages。',
      {
        title: str('文档标题（1-90 字，不含 @）。'),
        subtype: str('文档样式：document=现代文档/方案/笔记；novel=小说/文学分章。', {
          enum: ['document', 'novel'],
        }),
        markdown: str('Markdown 正文；自动按标题或章节切分为可编辑结构。与 pages 二选一。'),
        pages: {
          type: 'array',
          description: '结构化章节列表（每项含 title 与 body）。与 markdown 二选一。',
          items: pageItem,
          maxItems: 100,
        },
        source_codes: {
          type: 'array',
          description: '可选：参考的画布作品编号（建立来源连线）。',
          items: str('画布编号'),
          maxItems: 6,
        },
      },
      ['title']
    ),
    customTool(
      'document_read',
      '按编号读取画布文档的完整正文或指定章节，用于修改前核对当前内容与版本号。',
      {
        code: str('文档编号，例如 DOC-01。'),
        section: int('可选：仅读取第 N 节/章（从 1 开始）。', 1, 200),
      },
      ['code']
    ),
    customTool(
      'document_edit',
      '修改画布上已有的文档：支持局部替换（edits）、改写指定章节（section）、续写追加章节（append=true）或重写正文。每次修改自动递增版本号。',
      {
        code: str('目标文档编号，例如 DOC-01。'),
        title: str('可选：更新文档标题。'),
        section: int('可选：仅替换第 N 节/章（从 1 起），配合 pages 或 markdown 使用。', 1, 200),
        append: bool('可选：true 表示在现有章节末尾续写追加，不覆盖前文。'),
        markdown: str('可选：新的 Markdown 内容（用于替换或追加）。'),
        pages: {
          type: 'array',
          description: '可选：新的章节数组（用于替换指定节、追加或整篇更新）。',
          items: pageItem,
          maxItems: 100,
        },
        edits: {
          type: 'array',
          description: '可选：精确局部替换列表（最多 8 处），不重写整篇文档。',
          items: editHunkItem,
          maxItems: 8,
        },
      },
      ['code']
    ),
    customTool(
      'canvas_manage',
      '管理画布目录、图片容器（建容器/移入移出/重命名/解散）、整理排版、定位、重命名、移至回收站/还原或彻底删除。',
      {
        action: str('执行动作', {
          enum: [
            'list',
            'organize',
            'focus',
            'rename',
            'trash',
            'restore',
            'delete',
            'create_container',
            'move_to_container',
            'dissolve_container',
          ],
        }),
        code: str('作品或容器编号（如 IMG-01 / DOC-01 / GRP-01）。'),
        title: str('新标题或新建容器名称。'),
        container_code: str('目标图片容器编号（如 GRP-01）；move_to_container 留空表示移出容器。'),
        work_codes: {
          type: 'array',
          description: '批量移入容器或新建容器时包含的图片编号列表。',
          items: str('图片编号'),
          maxItems: 24,
        },
      },
      ['action']
    ),
  ]
}

function buildAskUserDef(): FunctionToolDef {
  const optionItem: Field = {
    type: 'object',
    properties: {
      id: str('选项唯一标识（简短英文/数字或编号）。'),
      label: str('必填：展示给用户的选项标题。'),
      description: str('可选：补充说明（如画幅、评分、画面特点或方案差异）。'),
      work_code: str('可选：关联的画布图片或容器编号（如 IMG-01 / GRP-01），卡片会自动展示对应缩略图与编号。'),
    },
    required: ['label'],
    additionalProperties: false,
  }
  return customTool(
    'ask_user',
    '向用户发起交互式提问并等待选择或自定义输入回复。当用户未 @ 指定图片且画布上存在多张候选、目标不明确，或需确认风格/画幅/修改范围时主动调用；收到用户确认结果后继续执行。',
    {
      question: str('必填：清晰简短的问题（例如“画布上有两张白塔图片，您想修改哪一张？”）。'),
      detail: str('可选：简要说明判断背景或候选项差异。'),
      allow_multiple: bool('可选：是否允许多选（默认 false 单选；需要用户勾选多张图片时设为 true）。'),
      allow_custom: bool('可选：是否允许用户填写自定义文字回复（默认 true）。'),
      placeholder: str('可选：自定义输入框占位提示。'),
      options: {
        type: 'array',
        description: '供用户点选的预设选项（1–8 项）；如对应画布作品或容器请填写 work_code 以便直接展示缩略图。',
        items: optionItem,
        minItems: 1,
        maxItems: 8,
      },
    },
    ['question']
  )
}

export function buildWorkspaceTools(opts: {
  imageModel?: Model
  imageModels?: Model[]
  vision: boolean
  request?: string
  /** Keep tool definitions stable across turns for maximum prompt KV cache hit rate; only filter when explicitly requested. */
  filterAnalysisOnly?: boolean
}): FunctionToolDef[] {
  const tools: FunctionToolDef[] = [
    buildImageGenDef(opts.imageModel, opts.imageModels),
    ...buildWorkflowAndTemplateDefs(),
    ...buildDocumentDefs(),
    buildAskUserDef(),
  ]
  if (opts.vision) {
    tools.splice(
      1,
      0,
      customTool(
        'view_canvas_image',
        '查看画布单张或批量图片/容器像素（自动压缩尺寸并附结构化图片摘要以防上下文膨胀）。多张图批量审图默认用 contact_sheet 拼接对照（最多 12 张）；需逐张细看 2–4 张可用 batch；核查单张细节/文字用 single；detail 可选 low/auto/high（精读小字用 high）。',
        {
          codes: {
            type: 'array',
            description: '图片编号或容器编号数组，例如 ["IMG-01"]、["IMG-01","IMG-02","IMG-03"] 或 ["GRP-01"]。',
            items: str('图片或容器编号'),
            minItems: 1,
            maxItems: 12,
          },
          mode: str('查看模式：single=单张细看；contact_sheet=多图带编号拼接批量总览（默认多图模式）；batch=逐张查看 2–4 张独立图（超过 4 张自动转拼接）。', {
            enum: ['single', 'contact_sheet', 'batch'],
          }),
          detail: str('视觉精度：low=低开销扫览，auto=标准清晰（默认），high=精读细节与小字。', {
            enum: ['low', 'auto', 'high'],
          }),
          slot_index: int('可选：多图卡片内指定查看第几张（从 0 开始）。', 0, 11),
        },
        ['codes']
      ),
      customTool(
        'view_canvas_overview',
        '截取画布全局布局图或查看指定图片容器的拼接总览图，用于了解画布空间结构、容器归类、评分风向与整体态势。',
        {
          container_code: str('可选：指定图片容器编号（如 GRP-01）查看该容器内所有图片的带评分拼接图；留空则查看整个画布布局截图。'),
        },
        []
      )
    )
  }
  return opts.filterAnalysisOnly && analysisOnly(opts.request)
    ? tools.filter((tool) => readTools.has(tool.name))
    : tools
}

const readTools = new Set(['view_canvas_image', 'view_canvas_overview', 'ask_user', 'document_read', 'canvas_manage', 'image_queue_control'])

export type WorkspaceToolContext = {
  user: number
  imageModel?: Model
  imageModels?: Model[]
  imageHealth?: ImageModelHealthTracker
  referencedImageIds: ReadonlySet<string>
  request?: string
  selection?: ReturnType<typeof imageSelection>
  knownWorkCodes?: Map<string, string>
  vision: boolean
  signal: AbortSignal
  getBoard: () => Board
  commit: (next: Board, recordUndo?: boolean) => void
  pushUndo?: (snapshot: Board) => void
  flush: (required?: boolean) => Promise<void>
  focusWork: (id: string) => void
  fitWorks?: (works: Work[]) => void
  askUser?: (req: AskUserRequest, signal: AbortSignal) => Promise<AskUserAnswer>
  imageJobManager?: WorkspaceImageJobManager
  turnBatchId?: string
  autoInspectCallback?: boolean
  onPhase?: (phase: 'work' | 'draw' | 'wait') => void
  onStatus?: (label: string) => void
}

export type WorkspaceToolResult = {
  output: string
  summary: string
  meta?: string
  workIds?: string[]
  images?: string[]
  imageDetail?: VisionImageDetail
  imageSummary?: string
  ok: boolean
}

function pruneIncompleteSlots(ctx: WorkspaceToolContext, workId: string): number {
  const latest = ctx.getBoard()
  const target = latest.works.find((w) => w.id === workId)
  if (!target || target.kind !== 'image') return 0
  const ready = target.images.filter((s) => s.src)
  if (!ready.length) {
    ctx.commit(
      {
        ...latest,
        works: latest.works.filter((w) => w.id !== workId),
        refs: latest.refs.filter((id) => id !== workId),
      },
      false
    )
    return 0
  }
  if (ready.length < target.images.length) {
    ctx.commit(
      {
        ...latest,
        works: latest.works.map((w) =>
          w.id === workId && w.kind === 'image' ? { ...w, images: ready } : w
        ),
      },
      false
    )
  }
  return ready.length
}

async function runImageGenTool(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): Promise<WorkspaceToolResult> {
  const pool = ctx.imageModels?.length ? ctx.imageModels : ctx.imageModel ? [ctx.imageModel] : []
  const chosenModel = resolveImageModelFromPool(
    pool,
    ctx.imageModel,
    typeof args.model === 'string' ? args.model : undefined,
    typeof args.group === 'string' ? args.group : undefined
  )
  if (!chosenModel?.name?.trim()) {
    const err =
      '未选择生图模型。请先在输入框下方「配置」中选中生图模型（或确保生图模型池有可用模型）。'
    return { ok: false, output: JSON.stringify({ ok: false, error: err }), summary: err }
  }
  const boardBefore = ctx.getBoard()
  const { sources, images: referenceImages } = drawingSources(boardBefore, args.source_codes, ctx)
  const requestedRatio =
    (args.aspect_ratio as Image26AspectRatio | undefined) ??
    (!args.size ? inferRequestedAspectRatio(ctx.request) : undefined)
  const tasks = planWorkspaceImageTasks(
    chosenModel,
    {
      operation: args.operation as Image26Operation | undefined,
      prompt: String(args.prompt ?? ''),
      title: typeof args.title === 'string' ? args.title : undefined,
      size: typeof args.size === 'string' ? args.size : undefined,
      aspect_ratio: requestedRatio,
      resolution: args.resolution as Image26Resolution | undefined,
      quality: args.quality as Image26Quality | undefined,
      complexity: args.complexity as Image26Complexity | undefined,
      output_format: args.output_format as Image26Format | undefined,
      background: args.background as Image26Background | undefined,
      input_fidelity: args.input_fidelity as Image26InputFidelity | undefined,
      moderation: args.moderation as Image26Moderation | undefined,
      count: typeof args.count === 'number' ? args.count : undefined,
      variants: Array.isArray(args.variants) ? (args.variants as Image26VariantInput[]) : undefined,
      referenceImages,
    }
  )
  const title = clean(
    typeof args.title === 'string' && args.title.trim()
      ? args.title
      : tasks[0].operation === 'edit' && sources[0]
        ? `${sources[0].title} · 修改`
        : tasks.length > 1
          ? `组图 · ${tasks.length} 张`
          : '画布图片',
    90,
    true
  )
  const initialSlots: ImageSlot[] = tasks.map((t) => ({
    id: crypto.randomUUID(),
    src: '',
    prompt: t.prompt,
    label: t.label,
    status: 'generating',
    meta: {
      model: chosenModel.name,
      group: chosenModel.group,
      size: t.size,
      quality: t.quality,
      ...(t.complexity ? { complexity: t.complexity } : {}),
      format: t.format,
      ...(t.background ? { background: t.background } : {}),
      ...(t.inputFidelity ? { inputFidelity: t.inputFidelity } : {}),
    },
  }))
  const targetContainer =
    typeof args.container_code === 'string' && args.container_code.trim()
      ? findContainerByRef(boardBefore.containers, args.container_code)
      : undefined

  // Decoupled async background dispatch: return immediately so Agent & user never block waiting for image rendering!
  if (ctx.imageJobManager) {
    let curBoard = ctx.getBoard()
    let containerId = targetContainer?.id
    let containerCode = targetContainer?.code
    let createdContainerId: string | undefined
    if (!containerId && tasks.length >= 2) {
      const createdC = createContainer(curBoard, title)
      curBoard = createdC.board
      containerId = createdC.container.id
      containerCode = createdC.container.code
      createdContainerId = createdC.container.id
    }
    const nextWorks = [...curBoard.works]
    const enqueueItems: EnqueueImageJobInput[] = []
    const createdWorks: Work[] = []
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i]
      const slot = initialSlots[i]
      const itemTitle = tasks.length === 1 ? title : clean(t.label?.trim() || `${title} #${i + 1}`, 90, true)
      const created = addWork(
        nextWorks,
        itemTitle,
        { kind: 'image', images: [slot], operation: t.operation },
        {
          sourceIds: sources.map((s) => s.id),
          anchor: sources[0] ? { x: sources[0].x, y: sources[0].y } : undefined,
        }
      )
      if (containerId) created.containerId = containerId
      ctx.knownWorkCodes?.set(created.code.toUpperCase(), created.id)
      createdWorks.push(created)
      enqueueItems.push({
        user: ctx.user,
        model: chosenModel,
        fallbackModels: pool,
        healthTracker: ctx.imageHealth,
        task: t,
        referenceImages,
        workId: created.id,
        workCode: created.code,
        slotIndex: 0,
        title: itemTitle,
        containerId,
        containerCode,
        createdContainerId,
      })
    }
    ctx.commit({ ...curBoard, works: nextWorks }, false)
    await ctx.flush(true)
    ctx.signal.throwIfAborted()
    ctx.focusWork(containerId ?? createdWorks[0].id)
    ctx.onPhase?.('draw')

    const continuousState =
      args.continuous === true
        ? ctx.imageJobManager.configureContinuous(
            typeof args.continuous_goal === 'string' && args.continuous_goal.trim()
              ? args.continuous_goal
              : ctx.request || title,
            typeof args.max_waves === 'number' ? args.max_waves : 4
          )
        : undefined
    const dispatched = ctx.imageJobManager.enqueueBatch({
      batchId: ctx.turnBatchId,
      title,
      boardBefore,
      items: enqueueItems,
      containerId,
      containerCode,
      createdContainerId,
      autoInspect: true,
      sealImmediately: !ctx.turnBatchId,
    })
    const meta = [
      chosenModel.name,
      tasks[0].size !== 'auto' ? tasks[0].size : tasks[0].aspectRatio || '',
      containerCode ? `容器 ${containerCode}` : '',
    ]
      .filter(Boolean)
      .join(' · ')
    const codeList = createdWorks.map((w) => w.code).join('、')
    return {
      ok: true,
      workIds: createdWorks.map((w) => w.id),
      meta: meta || undefined,
      summary:
        createdWorks.length > 1
          ? `已派发 ${createdWorks.length} 张生图（${codeList}）`
          : `已派发生图（${createdWorks[0].code} · ${title}）`,
      output: JSON.stringify({
        ok: true,
        async: true,
        dispatched: true,
        model: chosenModel.name,
        group: chosenModel.group,
        batch_id: dispatched.batchId,
        ...(containerCode ? { container: containerCode } : {}),
        ...(continuousState ? { continuous: continuousState } : {}),
        jobs: dispatched.jobs.map((j) => ({
          job_id: j.id,
          code: j.workCode,
          title: j.title,
          size: j.size,
          status: j.status,
        })),
        instruction:
          '生图任务已提交执行，请勿在当前轮次等待或提前调用 view_canvas_image。请用简短自然的话告诉用户已开始绘制（期间可随时继续对话或追加生图）；本批完成后系统会自动回传通知给你，届时再调用 view_canvas_image 审图验收。',
      }),
    }
  }

  const nextWorks = [...boardBefore.works]
  const created = addWork(
    nextWorks,
    title,
    { kind: 'image', images: initialSlots, operation: tasks[0].operation },
    {
      sourceIds: sources.map((s) => s.id),
      anchor: sources[0] ? { x: sources[0].x, y: sources[0].y } : undefined,
    }
  )
  if (targetContainer) created.containerId = targetContainer.id
  ctx.knownWorkCodes?.set(created.code.toUpperCase(), created.id)
  ctx.commit({ ...boardBefore, works: nextWorks }, false)
  ctx.focusWork(targetContainer ? targetContainer.id : created.id)
  ctx.onPhase?.('draw')

  const patchSlot = (index: number, patch: Partial<ImageSlot>) => {
    const cur = ctx.getBoard()
    const works = cur.works.map((w) => {
      if (w.id !== created.id || w.kind !== 'image') return w
      return {
        ...w,
        images: w.images.map((s, i) => (i === index ? { ...s, ...patch } : s)),
        updatedAt: Date.now(),
      }
    })
    ctx.commit({ ...cur, works }, false)
  }

  try {
    await ctx.flush(true)
    ctx.signal.throwIfAborted()
    const { results, errors } = await executeImage26Tasks({
      user: ctx.user,
      model: chosenModel,
      tasks,
      referenceImages,
      fallbackModels: pool,
      healthTracker: ctx.imageHealth,
      signal: ctx.signal,
      onProgress(done, total) {
        const modelLabel = chosenModel.name || '生图模型'
        ctx.onStatus?.(
          total > 1
            ? `${modelLabel} 正在生图 · ${Math.min(done + 1, total)} / ${total}`
            : `${modelLabel} 正在生图`
        )
      },
      onFallback(_from, to) {
        ctx.onStatus?.(`正在自动切换至 ${to.name} 重试…`)
      },
      async onItemDone(item) {
        patchSlot(item.index, {
          src: item.src,
          width: item.width,
          height: item.height,
          revisedPrompt: item.revisedPrompt,
          status: 'ready',
          meta: item.meta,
        })
        await ctx.flush(false)
      },
      async onItemError(index, message) {
        patchSlot(index, { status: 'error', error: message })
        await ctx.flush(false)
      },
    })
    const readyCount = pruneIncompleteSlots(ctx, created.id)
    if (!readyCount) {
      const reason = errors[0]?.message || '图片生成未完成。'
      const availableAlts = pool
        .filter((m) => m.name !== chosenModel.name)
        .slice(0, 6)
        .map(describeImageModelBrief)
      return {
        ok: false,
        output: JSON.stringify({
          ok: false,
          error: reason,
          failedModel: chosenModel.name,
          ...(availableAlts.length ? { alternativeModels: availableAlts } : {}),
        }),
        summary: reason,
      }
    }
    await ctx.flush(true)
    ctx.pushUndo?.(boardBefore)
    const latestWork = ctx.getBoard().works.find((w) => w.id === created.id)
    const digest = latestWork ? buildImageDigest(latestWork, targetContainer) : undefined
    const firstRes = results[0]
    const actualModel = firstRes?.meta.model || chosenModel.name
    const isGpt = isGptImageModel(actualModel)
    const meta = [
      actualModel,
      firstRes?.fallbackFrom ? `自愈切换自 ${firstRes.fallbackFrom}` : '',
      tasks[0].size !== 'auto' ? tasks[0].size : tasks[0].aspectRatio || '',
    ]
      .filter(Boolean)
      .join(' · ')
    const actualSize =
      firstRes?.width && firstRes?.height ? `${firstRes.width}x${firstRes.height}` : undefined
    let dimensionWarning: string | undefined
    if (firstRes?.width && firstRes?.height && tasks[0].size && tasks[0].size !== 'auto') {
      const [rw, rh] = tasks[0].size.split('x').map(Number)
      if (rw && rh) {
        const expectedRatio = rw / rh
        const actualRatio = firstRes.width / firstRes.height
        if (Math.abs(actualRatio / expectedRatio - 1) > 0.1) {
          dimensionWarning = `实际返回尺寸为 ${actualSize}，与目标画幅 ${tasks[0].size} 比例存在偏差，请如实告知用户。`
        }
      }
    }
    return {
      ok: true,
      workIds: [created.id],
      meta: meta || undefined,
      summary:
        results.length > 1
          ? `已生成 ${results.length} 张图片（${created.code} · ${title}）`
          : `已生成图片（${created.code} · ${title}）`,
      output: JSON.stringify({
        ok: true,
        code: created.code,
        title,
        completed: results.length,
        failed: errors.length,
        model: actualModel,
        ...(firstRes?.fallbackFrom ? { fallbackFrom: firstRes.fallbackFrom } : {}),
        size: tasks[0].size,
        ...(actualSize ? { actualSize } : {}),
        ...(dimensionWarning ? { dimensionWarning } : {}),
        ...(isGpt ? { quality: tasks[0].quality, format: tasks[0].format } : {}),
        ...(tasks[0].background ? { background: tasks[0].background } : {}),
        ...(tasks[0].inputFidelity ? { input_fidelity: tasks[0].inputFidelity } : {}),
        ...(tasks[0].complexity ? { complexity: tasks[0].complexity } : {}),
        ...(digest ? { digest } : {}),
        ...(errors.length ? { errors } : {}),
      }),
    }
  } catch (err) {
    const kept = pruneIncompleteSlots(ctx, created.id)
    if (kept > 0) ctx.pushUndo?.(boardBefore)
    void ctx.flush(false)
    throw err
  }
}

async function runViewCanvasImage(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): Promise<WorkspaceToolResult> {
  if (!ctx.vision) {
    return { ok: false, output: JSON.stringify({ ok: false, error: '当前对话模型不支持识图。' }), summary: '当前模型不支持识图' }
  }
  const board = ctx.getBoard()
  const { works: expandedWorks, focusTargetId, missing } = resolveInspectTargets(board, args.codes, ctx)
  if (focusTargetId) ctx.focusWork(focusTargetId)
  const slotIndex =
    typeof args.slot_index === 'number' && Number.isInteger(args.slot_index) ? args.slot_index : undefined
  if (slotIndex !== undefined && slotIndex < 0) {
    return { ok: false, output: JSON.stringify({ ok: false, error: 'slot_index 不能为负数。' }), summary: 'slot_index 无效' }
  }
  const mode =
    args.mode === 'contact_sheet' || args.mode === 'single' || args.mode === 'batch' ? args.mode : undefined
  const requestedDetail: VisionImageDetail | undefined =
    args.detail === 'low' || args.detail === 'auto' || args.detail === 'high' ? args.detail : undefined
  const byContainer = new Map((board.containers ?? []).map((c) => [c.id, c]))
  const images: string[] = []
  const sheetItems: SheetItem[] = []
  const digests: ReturnType<typeof buildImageDigest>[] = []
  const stillGenerating: string[] = []

  for (const work of expandedWorks) {
    if (work.kind !== 'image') continue
    const fb = workFeedback(work, slotIndex ?? 0)
    const container = work.containerId ? byContainer.get(work.containerId) : undefined
    if (slotIndex !== undefined) {
      const targetSlot = work.images[slotIndex]
      if (!targetSlot?.src) {
        if (targetSlot?.status === 'generating') stillGenerating.push(work.code)
        continue
      }
      digests.push(buildImageDigest(work, container, slotIndex))
      sheetItems.push({ code: work.code, title: work.title, src: targetSlot.src, grade: fb?.grade })
      continue
    }
    const ready = work.images.filter((s) => s.src)
    if (!ready.length) {
      if (work.images.some((s) => s.status === 'generating')) stillGenerating.push(work.code)
      continue
    }
    digests.push(buildImageDigest(work, container, 0))
    ready.slice(0, 4).forEach((s, i) => {
      sheetItems.push({
        code: ready.length > 1 ? `${work.code}#${i + 1}` : work.code,
        title: s.label || work.title,
        src: s.src,
        grade: s.feedback?.grade ?? fb?.grade,
      })
    })
  }

  // Codex-CLI-style vision budget:
  // - mode="batch": inspect up to 4 individual images side-by-side at bounded resolution (auto-stitch if >4)
  // - mode="contact_sheet" or default with >=2 images: stitch crisp annotated contact sheet (up to 12) at detail="auto"
  // - single image: bounded JPEG at detail="auto" (or requestedDetail)
  const wantIndividualBatch = mode === 'batch' && sheetItems.length > 1 && sheetItems.length <= 4
  const useSheet =
    !wantIndividualBatch &&
    ((mode === 'contact_sheet' && sheetItems.length > 1) ||
      (mode !== 'single' && sheetItems.length >= 2) ||
      sheetItems.length > 2)
  const detail: VisionImageDetail = requestedDetail ?? 'auto'
  if (useSheet && sheetItems.length > 1) {
    const sheet = await makeAnnotatedContactSheet(sheetItems, ctx.signal)
    if (sheet) images.push(sheet)
  } else {
    const limit = wantIndividualBatch ? 4 : 2
    for (const item of sheetItems.slice(0, limit)) {
      images.push(await prepareVisionImage(item.src, detail))
    }
  }

  if (!images.length) {
    const msg = stillGenerating.length
      ? `${stillGenerating.join('、')} 正在后台绘制中，完成后会自动回传通知给你审图，当前无需等待或轮询。`
      : missing.length
        ? `未找到画布图片：${missing.join('、')}`
        : '未找到可查看的画布图片。'
    return {
      ok: false,
      output: JSON.stringify({
        ok: false,
        error: msg,
        ...(stillGenerating.length ? { stillGenerating } : {}),
        ...(missing.length ? { missing } : {}),
      }),
      summary: stillGenerating.length ? `${stillGenerating.join('、')} 后台绘制中` : msg,
    }
  }
  const truncatedCount = useSheet && sheetItems.length > 12 ? sheetItems.length - 12 : 0
  const imageSummary = digests.map(formatImageDigestLine).join('\n')
  return {
    ok: true,
    images,
    imageDetail: detail,
    imageSummary,
    summary: `已查看 ${digests.map((i) => i.code).join('、')}`,
    output: JSON.stringify({
      ok: true,
      mode: useSheet ? 'contact_sheet' : wantIndividualBatch ? 'batch' : 'single',
      detail,
      images: digests,
      ...(truncatedCount > 0 ? { truncated: true, shownCount: 12, totalCount: sheetItems.length } : {}),
      ...(stillGenerating.length ? { stillGenerating } : {}),
      ...(missing.length ? { missing } : {}),
    }),
  }
}

function runImageQueueControl(
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): WorkspaceToolResult {
  const manager = ctx.imageJobManager
  if (!manager) {
    return {
      ok: true,
      summary: '当前无后台生图队列',
      output: JSON.stringify({ ok: true, activeCount: 0, jobs: [], continuous: null }),
    }
  }
  const action = String(args.action || 'status')
  if (action === 'stop_continuous') {
    const stopped = manager.stopContinuous()
    const snap = manager.getSnapshot()
    return {
      ok: true,
      summary: stopped ? '已停止持续生图（当前在画任务继续完成）' : '当前未开启持续生图',
      output: JSON.stringify({ ok: true, stopped, ...snap }),
    }
  }
  if (action === 'cancel_job') {
    const jobId = typeof args.job_id === 'string' ? args.job_id.trim() : ''
    const cancelled = jobId ? manager.cancelJob(jobId) : false
    const snap = manager.getSnapshot()
    return {
      ok: cancelled,
      summary: cancelled ? `已取消后台任务 ${jobId}` : `未找到可取消的任务 ${jobId || '(空)'}`,
      output: JSON.stringify({ ok: cancelled, job_id: jobId, ...snap }),
    }
  }
  if (action === 'cancel_all') {
    const cancelled = manager.cancelAll({ silent: true })
    const snap = manager.getSnapshot()
    return {
      ok: true,
      summary: cancelled > 0 ? `已取消 ${cancelled} 项后台生图任务并停止持续续画` : '当前没有进行中的后台生图任务',
      output: JSON.stringify({ ok: true, cancelled, ...snap }),
    }
  }
  const snap = manager.getSnapshot()
  return {
    ok: true,
    summary: snap.activeCount > 0 ? `后台生图进行中（${snap.runningCount} 运行中 / ${snap.queuedCount} 排队中）` : '后台生图队列空闲',
    output: JSON.stringify({ ok: true, ...snap }),
  }
}

export async function executeWorkspaceTool(
  name: string,
  args: Record<string, unknown>,
  ctx: WorkspaceToolContext
): Promise<WorkspaceToolResult> {
  try {
    if (
      analysisOnly(ctx.request) &&
      (!readTools.has(name) ||
        (name === 'canvas_manage' && !['list', 'locate', 'focus'].includes(String(args.action))))
    ) {
      throw Error('本轮仅分析，不会修改画布或提交绘图请求。')
    }
    ctx.onPhase?.(name === 'image_gen' || name === 'image_batch_workflow' ? 'draw' : 'work')
    switch (name) {
      case 'image_gen':
        return await runImageGenTool(args, ctx)
      case 'image_batch_workflow':
        return await runImageBatchWorkflow(args, ctx)
      case 'image_queue_control':
        return runImageQueueControl(args, ctx)
      case 'view_canvas_image':
        return await runViewCanvasImage(args, ctx)
      case 'view_canvas_overview':
        return await runViewCanvasOverview(args, ctx)
      case 'prompt_template':
        return runPromptTemplateTool(args, ctx)
      case 'document_create':
        return runDocumentCreate(args, ctx)
      case 'document_read':
        return runDocumentRead(args, ctx)
      case 'document_edit':
        return runDocumentEdit(args, ctx)
      case 'canvas_manage':
        return runCanvasManage(args, ctx)
      case 'ask_user':
        return await runAskUserTool(args, ctx)
      default:
        return {
          ok: false,
          output: JSON.stringify({ ok: false, error: `未知工具 ${name}` }),
          summary: `未知工具 ${name}`,
        }
    }
  } catch (err) {
    if (ctx.signal.aborted) throw err
    const message = err instanceof Error ? err.message : '工具执行失败。'
    return { ok: false, output: JSON.stringify({ ok: false, error: message }), summary: message }
  }
}
