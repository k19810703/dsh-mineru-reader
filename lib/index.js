/**
 * dsh-mineru-reader —— DeepSeek Harness 文档阅读插件（MinerU 精准解析 API v4）。
 *
 * 三个模型工具，共享同一条「上传/提交 → 轮询 → 下载 → 解包 → 建模 → 缓存」
 * 链路与同一套读取视图，只有来源与扩展名校验不同：
 *   - read_pdf：本地文档（file_path）或会话附件（attachment_id）
 *   - parse_image：本地图片（file_path），把图中文字/表格/公式解析成 Markdown
 *   - read_url：远程 URL（MinerU 服务端下载）
 *
 * 模型版本固定 vlm；解析参数（OCR/公式/表格/语言）在插件配置里，不由
 * 工具参数切换。结果按「内容 + 解析参数」内容寻址缓存，同一文档不重复
 * 上传解析。
 *
 * 设计取舍：
 *   - 零运行时依赖（解 zip 用 node:zlib 自实现），避免平台安装问题。
 *   - 存储协调不绑定 hostname —— 修复 dsh-pdf-mineru 在 DHCP 主机名机器
 *     上反复触发 "Legacy or foreign storage lock" 的缺陷。
 *   - 失败返回结构化错误对象而不是抛异常，模型可自行恢复。
 *
 * @module dsh-mineru-reader
 */

import { basename, isAbsolute, join, resolve } from 'node:path'
import { readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { MinerUError, createClient, parseParams } from './mineru.js'
import { extractZipEntries, findContentListName } from './zip.js'
import { buildDocument, buildToc, renderBlocksText, searchBlocks, selectBlocks, toMarkdownText } from './content.js'
import { cacheDirectory, cacheIdentity, cacheRoot, loadDocument, removeDocument, saveDocument } from './store.js'
import { DOCUMENT_EXTENSIONS_HINT, IMAGE_EXTENSIONS_HINT, classifyPath } from './sources.js'
import { registerSettingsApi } from './settings-api.js'

/** Cordis 插件名。 */
export const name = 'mineru-reader'

/** 依赖工具注册表与会话工作目录服务。 */
export const inject = ['tools', 'workingDirectory']

/** 单文件大小上限（v4 精准解析限制 200MB）。 */
const MAX_FILE_BYTES = 200 * 1024 * 1024

/** LLM 阅读噪音块类型：页眉/页脚/页码（pages 与区间读取默认过滤）。 */
const NOISE_TYPES = new Set(['header', 'footer', 'page_number'])

/** 插件配置。 */
export const Config = z.object({
  baseURL: z.string().description('MinerU v4 API 基地址').default('https://mineru.net/api/v4'),
  apiKeyEnv: z.string().description('API Token 的凭据引用名（DSH 凭据或同名环境变量）').default('MINERU_API_KEY'),
  language: z.string().description('文档语言（影响 OCR）').default('ch'),
  enableFormula: z.boolean().description('公式识别').default(true),
  enableTable: z.boolean().description('表格识别').default(true),
  isOcr: z.boolean().description('强制 OCR（扫描件）').default(false),
  requestTimeoutMs: z.number().step(1).min(5000).max(300000).description('单次 HTTP 超时').default(60000),
  pollIntervalMs: z.number().step(1).min(500).max(30000).description('轮询间隔').default(3000),
  pollTimeoutMs: z.number().step(1).min(10000).max(3600000).description('解析等待上限').default(600000),
  maxCharsPerCall: z.number().step(1).min(1000).max(200000).description('单次阅读正文字符预算').default(24000),
  maxTocEntries: z.number().step(1).min(10).max(2000).description('目录返回条数上限').default(300),
  maxSearchHits: z.number().step(1).min(5).max(500).description('检索命中上限').default(50)
})

/**
 * 创建 Token 解析器：优先 DSH 凭据服务（与 dsh-pdf-mineru 同名引用），
 * 回退进程环境变量。每次调用都重新解析，改密钥不用重启。
 * @param {object} ctx - Cordis 上下文。
 * @param {string} apiKeyEnv - 凭据引用名。
 * @returns {() => Promise<string>}
 */
function createTokenResolver(ctx, apiKeyEnv) {
  return async () => {
    const credentials = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
    if (credentials !== undefined && typeof credentials.resolve === 'function') {
      try {
        const resolved = await credentials.resolve(apiKeyEnv)
        if (resolved !== undefined && typeof resolved.value === 'string' && resolved.value.length > 0) return resolved.value
      } catch {
        // 凭据服务异常时回退环境变量
      }
    }
    const ambient = process.env[apiKeyEnv]
    if (typeof ambient === 'string' && ambient.trim().length > 0) return ambient.trim()
    throw new MinerUError(
      `未配置 MinerU API Token：请在 DSH 设置中为凭据 ${apiKeyEnv} 保存 Token（mineru.net → API 管理 → 创建 Token），或导出同名环境变量。`,
      'NO_TOKEN'
    )
  }
}

/**
 * 插件入口。
 * @param {object} ctx - Cordis 上下文。
 * @param {object} config - 插件配置。
 */
export function apply(ctx, config) {  const client = createClient({
    baseURL: config.baseURL,
    resolveToken: createTokenResolver(ctx, config.apiKeyEnv),
    requestTimeoutMs: config.requestTimeoutMs
  })
  const params = parseParams(config)
  // 设置页 API（Web 客户端读写 Token / 测试连接）；headless 无 webServer 时静默跳过。
  registerSettingsApi(ctx, config, createTokenResolver(ctx, config.apiKeyEnv))
  const root = cacheRoot()
  /** 同一身份的解析去重：并发调用共享一次上传+轮询。 */
  const inflight = new Map()

  /**
   * 确保某来源已解析并缓存。
   * @param {{kind: 'file', name: string, bytes: Buffer, fingerprint: object} | {kind: 'url', url: string, fingerprint: object}} source
   * @param {{refresh?: boolean, signal?: AbortSignal}} [options]
   * @returns {Promise<{doc: object, markdown: string, identity: string, parsed_now: boolean}>}
   */
  function ensureDocument(source, options = {}) {
    const identity = cacheIdentity(source.fingerprint, params)
    const directory = cacheDirectory(root, identity)
    const run = async () => {
      if (options.refresh === true) await removeDocument(directory)
      const hit = await loadDocument(directory)
      if (hit !== undefined) return { ...hit, identity, parsed_now: false }
      return produceDocument(source, identity, directory, options.signal)
    }
    const existing = inflight.get(identity)
    if (existing !== undefined && options.refresh !== true) return existing
    const promise = run().finally(() => inflight.delete(identity))
    if (options.refresh !== true) inflight.set(identity, promise)
    return promise
  }

  /**
   * 上传/提交 → 轮询 → 下载 → 解包 → 建模 → 落缓存。
   */
  async function produceDocument(source, identity, directory, signal) {
    let zipUrl
    if (source.kind === 'url') {
      const taskId = await client.submitUrlTask(source.url, params, signal)
      zipUrl = await client.pollTask(taskId, {
        intervalMs: config.pollIntervalMs,
        timeoutMs: config.pollTimeoutMs,
        signal
      })
    } else {
      const { batchId, uploadUrl } = await client.createUploadBatch(source.name, params, signal)
      await client.uploadFile(uploadUrl, source.bytes, source.name, signal)
      zipUrl = await client.pollBatch(batchId, {
        intervalMs: config.pollIntervalMs,
        timeoutMs: config.pollTimeoutMs,
        signal
      })
    }
    const zipBuffer = await client.downloadZip(zipUrl, signal)
    const entries = extractZipEntries(
      zipBuffer,
      (name) => name === 'full.md' || /content_list\.json$/i.test(name) || /^images\/[^/]+\.(png|jpe?g|webp|gif|bmp)$/i.test(name)
    )
    const contentListName = findContentListName(entries)
    if (contentListName === undefined) throw new MinerUError('结果包中没有 content_list.json', 'NO_CONTENT_LIST')
    const contentListText = entries.get(contentListName).toString('utf8')
    let contentList
    try {
      contentList = JSON.parse(contentListText)
    } catch {
      throw new MinerUError('content_list.json 不是合法 JSON', 'BAD_CONTENT_LIST')
    }
    const markdownEntry = entries.get('full.md')
    const doc = buildDocument(contentList, { name: source.name })
    // 图片落盘到缓存目录，块上记录真实路径（模型可用 read_image 查看原图）。
    const images = new Map([...entries].filter(([name]) => name.startsWith('images/')))
    for (const block of doc.blocks) {
      if (typeof block.image_path === 'string' && images.has(block.image_path)) {
        block.image = join(directory, 'images', block.image_path.split('/').pop())
      }
    }
    const markdown = markdownEntry === undefined ? '' : markdownEntry.toString('utf8')
    await saveDocument(directory, { doc, markdown, contentList: contentListText, images })
    ctx.logger.info(`mineru-reader: parsed ${JSON.stringify(source.name)} → ${doc.blocks.length} blocks, ${doc.pages} pages`)
    return { doc, markdown, identity, parsed_now: true }
  }

  /**
   * 解析调用方工作目录。
   * @param {object} exec - 工具执行上下文。
   * @returns {Promise<string>} 绝对目录。
   */
  async function resolveCwd(exec) {
    if (exec.agent !== undefined) {
      try {
        return await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      } catch {
        return ctx.workingDirectory.get(exec.agent.session)
      }
    }
    return ctx.workingDirectory.defaultDirectory ?? process.cwd()
  }

  /**
   * 从本地路径构造文件来源。
   * @param {string} filePath - 相对/绝对路径。
   * @param {object} [options]
   * @param {string} [options.displayName] - 附件场景的显示名。
   * @param {'any' | 'image' | 'document'} [options.accept] - 允许的来源类别：
   *   any=文档或图片（read_pdf）；image=仅图片（parse_image）；document=仅文档。
   * @returns {Promise<{ok: true, source: object} | {ok: false, error: string}>}
   */
  async function fileSourceFromPath(filePath, options = {}) {
    const { displayName, accept = 'any' } = options
    const absolute = isAbsolute(filePath) ? filePath : resolve(process.cwd(), filePath)
    const info = await stat(absolute).catch(() => null)
    if (info === null || !info.isFile()) return { ok: false, error: `文件不存在或不是普通文件：${absolute}` }
    if (info.size > MAX_FILE_BYTES) return { ok: false, error: `文件 ${basename(absolute)} 为 ${Math.round(info.size / 1048576)}MB，超过 MinerU 200MB 上限` }
    const name = displayName ?? absolute
    const kind = classifyPath(name)
    if (kind === undefined || (accept !== 'any' && kind !== accept)) {
      const expected = accept === 'image' ? IMAGE_EXTENSIONS_HINT : accept === 'document' ? DOCUMENT_EXTENSIONS_HINT : `${DOCUMENT_EXTENSIONS_HINT}/${IMAGE_EXTENSIONS_HINT}`
      const reroute = accept === 'image' && kind === 'document' ? '；文档请改用 read_pdf' : accept === 'document' && kind === 'image' ? '；图片请改用 parse_image' : ''
      return { ok: false, error: `不支持的文件类型：${basename(name)}（${expected}）${reroute}` }
    }
    const bytes = await readFile(absolute)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    return {
      ok: true,
      source: { kind: 'file', name: basename(name), bytes, fingerprint: { kind: 'file', sha256 } }
    }
  }

  /**
   * 在会话表面解析附件 ID（sha256 前缀）到宿主文件路径。
   * @param {string} attachmentId - 附件 ID。
   * @param {object} [agent] - 调用方 Agent。
   * @returns {{ok: true, path: string, name: string} | {ok: false, error: string}}
   */
  function resolveAttachment(attachmentId, agent) {
    const attachments = typeof ctx.get === 'function' ? ctx.get('attachments') : undefined
    const prefix = String(attachmentId).replace(/^sha256:/, '')
    const matches = new Map()
    if (agent !== undefined) {
      for (const message of agent.session.deriveMessages()) {
        const content = message?.content
        if (!Array.isArray(content)) continue
        for (const block of content) {
          const ref = block?.type === 'file' ? block.attachment : undefined
          if (ref !== null && typeof ref === 'object' && typeof ref.attachmentId === 'string') {
            const id = ref.attachmentId
            if (id.slice(7).startsWith(prefix) && !matches.has(id)) matches.set(id, ref)
          }
        }
      }
    }
    if (matches.size === 0) return { ok: false, error: `当前会话没有匹配 ${attachmentId} 的文件附件` }
    if (matches.size > 1) return { ok: false, error: 'attachment_id 匹配到多个附件，请使用更长的前缀或完整 SHA-256' }
    if (attachments === undefined) return { ok: false, error: '宿主没有附件服务，请改用 file_path' }
    const ref = matches.values().next().value
    const path = attachments.fileHostPath(ref)
    if (typeof path !== 'string') return { ok: false, error: '附件后端不提供宿主文件路径，请改用 file_path' }
    return { ok: true, path, name: ref.name }
  }

  /**
   * 文档摘要（结果信封用）。
   */
  function docSummary(result) {
    return {
      name: result.doc.name,
      pages: result.doc.pages,
      blocks: result.doc.blocks.length,
      chars: result.doc.chars,
      identity: result.identity.slice(0, 16),
      parsed_now: result.parsed_now
    }
  }

  /**
   * 应用读取视图。
   * @param {{doc: object, identity: string, parsed_now: boolean}} result - 已解析文档。
   * @param {object} args - 工具参数。
   * @returns {object} 结果信封。
   */
  function applyView(result, args) {
    const view = args.view ?? 'overview'
    const summary = docSummary(result)
    if (view === 'overview') {
      const typeCounts = {}
      for (const block of result.doc.blocks) typeCounts[block.type] = (typeCounts[block.type] ?? 0) + 1
      const toc = buildToc(result.doc, { limit: Math.min(config.maxTocEntries, 60) })
      return {
        ok: true,
        view,
        doc: summary,
        block_types: typeCounts,
        toc: toc.entries,
        toc_total: toc.total,
        hint: '输出均为 Markdown。用 view="blocks" + from/to 或 block_ids 分段精读（页眉页脚默认过滤，noise_filtered 计数）；view="markdown" 读整份原文；view="search" + query 字面检索；view="pages" + pages 按页读取；view="toc" 查看完整目录。图片块给出提取后的真实路径，可用 read_image 查看原图。'
      }
    }
    if (view === 'toc') {
      const toc = buildToc(result.doc, { limit: config.maxTocEntries, offset: args.offset ?? 0 })
      return { ok: true, view, doc: summary, total: toc.total, entries: toc.entries, truncated: toc.truncated, next_offset: toc.next_offset }
    }
    if (view === 'search') {
      if (typeof args.query !== 'string' || args.query.trim().length === 0) {
        return { ok: false, error: 'view="search" 需要非空 query' }
      }
      const found = searchBlocks(result.doc, args.query, { limit: config.maxSearchHits })
      return { ok: true, view, doc: summary, query: found.query, hits: found.hits, truncated: found.truncated }
    }
    if (view === 'markdown') {
      const text = toMarkdownText(result.markdown ?? '')
      const maxChars = args.max_chars ?? config.maxCharsPerCall
      const offset = args.offset ?? 0
      const slice = text.slice(offset, offset + maxChars)
      return {
        ok: true,
        view,
        doc: summary,
        text: slice,
        offset,
        total_chars: text.length,
        truncated: offset + slice.length < text.length,
        ...(offset + slice.length < text.length ? { next_offset: offset + maxChars } : {})
      }
    }
    if (view === 'blocks' || view === 'pages') {
      let selector
      if (view === 'pages') {
        if (!Array.isArray(args.pages) || args.pages.length === 0) return { ok: false, error: 'view="pages" 需要非空 pages 数组（1 起始页码）' }
        selector = { pages: args.pages }
      } else {
        if (args.block_ids === undefined && args.from === undefined && args.to === undefined) {
          return { ok: false, error: 'view="blocks" 需要 block_ids、from/to 之一（块 ID 形如 b0012）' }
        }
        selector = { ids: args.block_ids, from: args.from, to: args.to }
      }
      const selection = selectBlocks(result.doc, selector)
      // 页眉/页脚/页码是 LLM 阅读噪音：pages 与 from/to 区间默认过滤；
      // 显式 block_ids 视为精确指定，不过滤。过滤后为空时回退原选择，
      // 避免显式请求莫名变空。
      let chosen = selection.blocks
      let noiseFiltered = 0
      const explicitIds = view === 'blocks' && args.block_ids !== undefined
      if (!explicitIds) {
        const kept = selection.blocks.filter((block) => !NOISE_TYPES.has(block.type))
        if (kept.length > 0 || selection.blocks.length === 0) {
          noiseFiltered = selection.blocks.length - kept.length
          chosen = kept
        }
      }
      const rendered = renderBlocksText(chosen, { maxChars: args.max_chars ?? config.maxCharsPerCall })
      const envelope = {
        ok: true,
        view,
        doc: summary,
        blocks_returned: rendered.blocks_returned,
        blocks_total: chosen.length,
        text: rendered.text,
        truncated: rendered.truncated
      }
      if (noiseFiltered > 0) envelope.noise_filtered = noiseFiltered
      if (rendered.next_block_id !== undefined) envelope.next_block_id = rendered.next_block_id
      if (selection.unknown_ids.length > 0) envelope.unknown_ids = selection.unknown_ids
      return envelope
    }
    return { ok: false, error: `未知 view "${view}"（可选 overview/toc/blocks/pages/search）` }
  }

  /**
   * 包一层执行：统一错误信封。
   * @param {() => Promise<object>} body - 业务体。
   * @param {AbortSignal} signal - 取消信号。
   */
  async function runTool(body, signal) {
    try {
      return await body()
    } catch (error) {
      if (signal.aborted) throw error
      if (error instanceof MinerUError) return { ok: false, error: error.message, code: error.code }
      return { ok: false, error: `MinerU 阅读失败：${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** 共享视图参数说明。 */
  const VIEW_PARAMETERS = {
    view: {
      type: 'string',
      enum: ['overview', 'toc', 'blocks', 'pages', 'search', 'markdown'],
      description: '读取视图（输出均为 Markdown）：overview=文档概况+目录（默认）；toc=完整目录；blocks=按块精读；pages=按页读取；search=字面检索；markdown=整份 full.md 原文。首次解析可能耗时数分钟（vlm 模型）。'
    },
    block_ids: { type: 'array', items: { type: 'string' }, description: 'view=blocks：要读取的块 ID 列表（如 ["b0012","b0013"]）' },
    from: { type: 'string', description: 'view=blocks：起始块 ID（含），如 b0012；与 to 连用成区间' },
    to: { type: 'string', description: 'view=blocks：结束块 ID（含），如 b0040' },
    pages: { type: 'array', items: { type: 'integer' }, description: 'view=pages：1 起始的物理页码列表，如 [1,2,7]' },
    query: { type: 'string', description: 'view=search：字面检索词（大小写不敏感，命中正文/表格/题注）' },
    offset: { type: 'integer', description: 'view=toc/search：续读偏移（配合返回的 next_offset）' },
    max_chars: { type: 'integer', description: '本次返回正文预算（字符），默认 24000' }
  }

  /**
   * 按工具参数解析本地来源（file_path 或 attachment_id 二选一）。
   * @param {object} args - 工具参数。
   * @param {object} exec - 工具执行上下文。
   * @param {'any' | 'image' | 'document'} accept - 允许的来源类别。
   * @returns {Promise<{ok: true, source: object} | {ok: false, error: string}>}
   */
  async function resolveFileSource(args, exec, accept) {
    if (args.file_path !== undefined && args.attachment_id !== undefined) {
      return { ok: false, error: 'file_path 与 attachment_id 只能二选一' }
    }
    if (args.file_path !== undefined) {
      const cwd = await resolveCwd(exec)
      const absolute = isAbsolute(args.file_path) ? args.file_path : resolve(cwd, args.file_path)
      return fileSourceFromPath(absolute, { accept })
    }
    if (args.attachment_id !== undefined) {
      const found = resolveAttachment(args.attachment_id, exec.agent)
      if (!found.ok) return found
      const cwd = await resolveCwd(exec)
      const absolute = isAbsolute(found.path) ? found.path : resolve(cwd, found.path)
      return fileSourceFromPath(absolute, { displayName: found.name, accept })
    }
    return { ok: false, error: '必须提供 file_path 或 attachment_id 之一' }
  }

  /** 文件类工具共用的输出与执行包装。 */
  const FILE_OUTPUT = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args, value) => [{ type: 'text', text: renderResult(value) }]
  }

  ctx.tools.register(
    defineTool({
      name: 'read_pdf',
      description:
        '读取本地 PDF/文档（MinerU vlm 解析，输出 Markdown）：先 overview 看结构与目录，再按块/页精读、字面检索，或 view=markdown 读整份原文。标题渲染为 # 层级、表格转 Markdown 管道表、公式为 $$LaTeX$$；页眉页脚噪音块默认过滤；图片提取到缓存目录并给出真实路径（可用 read_image 查看）。支持 pdf/doc/docx/ppt/pptx/xls/xlsx/图片/html（≤200MB、≤200 页）。file_path（相对当前工作目录或绝对路径）与 attachment_id（会话附件）二选一。同一文档内容寻址缓存，不重复解析。',
      parameters: {
        file_path: { type: 'string', description: '文档本地路径（相对当前工作目录或绝对路径）。与 attachment_id 二选一。' },
        attachment_id: { type: 'string', description: '会话上传的文件附件 ID（sha256 或其前缀）。与 file_path 二选一。' },
        ...VIEW_PARAMETERS
      },
      output: FILE_OUTPUT,
      async execute(args, exec) {
        return runTool(async () => {
          const loaded = await resolveFileSource(args, exec, 'any')
          if (!loaded.ok) return loaded
          const result = await ensureDocument(loaded.source, { signal: exec.signal })
          return applyView(result, args)
        }, exec.signal)
      }
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'parse_image',
      description:
        '解析图片文件，把图中的文字、表格和公式识别成 Markdown（截图、扫描件、照片、图表均可）。视图与 read_pdf 相同：默认 overview 看块构成，view="blocks" 按块精读，view="markdown" 读整份识别文本，view="search" 检索图中文字。仅接受图片（png/jpg/jpeg/jp2/webp/gif/bmp，≤200MB）；PDF、Word 等文档用 read_pdf。file_path（相对当前工作目录或绝对路径）与 attachment_id（会话附件）二选一。同一图片内容寻址缓存，不重复解析。',
      parameters: {
        file_path: { type: 'string', description: '图片本地路径（相对当前工作目录或绝对路径）。与 attachment_id 二选一。' },
        attachment_id: { type: 'string', description: '会话上传的图片附件 ID（sha256 或其前缀）。与 file_path 二选一。' },
        ...VIEW_PARAMETERS
      },
      output: FILE_OUTPUT,
      async execute(args, exec) {
        return runTool(async () => {
          const loaded = await resolveFileSource(args, exec, 'image')
          if (!loaded.ok) return loaded
          const result = await ensureDocument(loaded.source, { signal: exec.signal })
          return applyView(result, args)
        }, exec.signal)
      }
    })
  )

  ctx.tools.register(
    defineTool({
      name: 'read_url',
      description:
        '读取远程 URL 文档（MinerU vlm 解析，服务端下载，输出 Markdown）：提交 URL → 解析 → 按块阅读。视图与 read_pdf 相同（overview/toc/blocks/pages/search/markdown）。支持 pdf/office/图片/html（≤200MB、≤200 页）；github/aws 等国外 URL 可能超时。结果按 URL 缓存，refresh=true 强制重新解析。',
      parameters: {
        url: { type: 'string', required: true, description: '远程文档 URL（http/https），需带正确扩展名' },
        refresh: { type: 'boolean', description: 'true 时绕过缓存强制重新解析（URL 内容可能已变化）' },
        ...VIEW_PARAMETERS
      },
      output: FILE_OUTPUT,
      async execute(args, exec) {
        return runTool(async () => {
          const url = String(args.url).trim()
          if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'url 必须是 http/https 地址' }
          const source = { kind: 'url', url, name: url, fingerprint: { kind: 'url', url } }
          const result = await ensureDocument(source, { refresh: args.refresh === true, signal: exec.signal })
          return applyView(result, args)
        }, exec.signal)
      }
    })
  )
}

/**
 * 把结果信封渲染成模型可读文本。
 * @param {object} value - 规范结果。
 * @returns {string}
 */
function renderResult(value) {
  if (value === null || typeof value !== 'object') return String(value)
  if (value.ok === false) return `MinerU 读取失败：${value.error}${value.code === undefined ? '' : `（${value.code}）`}`
  const doc = value.doc ?? {}
  const header = `《${doc.name || '未命名文档'}》${doc.pages} 页 · ${doc.blocks} 块 · ${doc.chars} 字符${doc.parsed_now === true ? '（本次新解析）' : '（缓存）'}`
  if (value.view === 'blocks' || value.view === 'pages' || value.view === 'markdown') {
    const tail = value.truncated === true
      ? value.view === 'markdown'
        ? `\n\n[已截断（offset=${value.offset}+${value.text.length}），用 offset=${value.next_offset} 续读]`
        : `\n\n[已截断，剩余块从 ${value.next_block_id} 继续读取]`
      : ''
    const unknown = Array.isArray(value.unknown_ids) && value.unknown_ids.length > 0 ? `\n[警告：未识别的块 ID：${value.unknown_ids.join(', ')}]` : ''
    const noise = typeof value.noise_filtered === 'number' && value.noise_filtered > 0 ? `\n[已过滤页眉/页脚噪音块 ${value.noise_filtered} 个（显式 block_ids 可读取）]` : ''
    return `${header}\n\n${value.text ?? ''}${tail}${noise}${unknown}`
  }
  if (value.view === 'toc') {
    const lines = (value.entries ?? []).map((entry) => `${'  '.repeat(Math.max(0, (entry.level ?? 1) - 1))}[${entry.block_id} · p${entry.page}] ${entry.text}`)
    const tail = value.truncated === true ? `\n[目录共 ${value.total} 条，已截断；用 offset=${value.next_offset} 续读]` : `\n[目录共 ${value.total} 条]`
    return `${header}\n${lines.join('\n')}${tail}`
  }
  if (value.view === 'search') {
    if ((value.hits ?? []).length === 0) return `${header}\n未检索到 "${value.query}"`
    const lines = value.hits.map((hit) => `[${hit.block_id} · p${hit.page} · ${hit.type}] ${hit.snippet}`)
    const tail = value.truncated === true ? '\n[命中过多已截断，可用更具体的 query 或 offset]' : ''
    return `${header}\n检索 "${value.query}" 命中 ${value.hits.length} 处：\n${lines.join('\n')}${tail}`
  }
  // overview
  const typeLine = Object.entries(value.block_types ?? {}).map(([type, count]) => `${type} ${count}`).join(' · ')
  const tocLines = (value.toc ?? []).slice(0, 30).map((entry) => `${'  '.repeat(Math.max(0, (entry.level ?? 1) - 1))}[${entry.block_id} · p${entry.page}] ${entry.text}`)
  const tocTail = (value.toc_total ?? 0) > (value.toc ?? []).length ? `\n  …（目录共 ${value.toc_total} 条，view="toc" 查看全部）` : ''
  return `${header}${typeLine ? `\n块构成：${typeLine}` : ''}\n目录：\n${tocLines.join('\n')}${tocTail}\n\n${value.hint ?? ''}`
}
