/**
 * content_list.json → 稳定块模型 与 阅读/检索视图。
 *
 * MinerU v4 结果包里的 content_list.json 是按阅读顺序排列的内容数组，
 * 每项形如：
 *   { type: "text", text: "...", text_level: 1, page_idx: 0 }
 *   { type: "table", table_body: "<html>...", table_caption: [], page_idx: 2 }
 *   { type: "image", img_path: "images/x.jpg", image_caption: [], page_idx: 1 }
 *   { type: "equation", text: "$$...$$", text_format: "latex", page_idx: 0 }
 *   { type: "footer" | "page_number", text: "...", page_idx: 3 }
 *
 * 本模块是纯函数，可脱离 DSH 单测。
 *
 * @module
 */

/** 块 ID 的规范形式：b + 4 位十进制序号（b0001 起）。 */
export const BLOCK_ID_PATTERN = /^b\d{4,}$/

/**
 * 归一化块 ID（接受 b12 / 12 / b0012，输出 b0012）。
 * @param {string | number} value - 模型给的块号。
 * @param {number} total - 块总数（用于校验范围）。
 * @returns {string | undefined} 规范块 ID；非法时 undefined。
 */
export function normalizeBlockId(value, total) {
  const text = String(value).trim()
  const match = /^(?:b)?(\d+)$/i.exec(text)
  if (match === null) return undefined
  const index = Number(match[1])
  if (!Number.isInteger(index) || index < 1 || index > total) return undefined
  return 'b' + String(index).padStart(4, '0')
}

/**
 * 从 content_list 构建文档模型。
 * @param {unknown[]} contentList - content_list.json 解析结果。
 * @param {{name?: string}} [meta] - 来源描述（文件名或 URL）。
 * @returns {{name: string, pages: number, blocks: object[], chars: number}} 文档模型。
 */
export function buildDocument(contentList, meta = {}) {
  if (!Array.isArray(contentList)) throw new Error('content_list 必须是数组')
  const blocks = []
  let pages = 0
  let chars = 0
  for (const item of contentList) {
    if (item === null || typeof item !== 'object') continue
    const type = typeof item.type === 'string' && item.type.length > 0 ? item.type : 'text'
    const pageIndex = Number(item.page_idx)
    const page = Number.isInteger(pageIndex) && pageIndex >= 0 ? pageIndex + 1 : 1
    if (page > pages) pages = page
    /** @type {Record<string, unknown>} */
    const block = { id: 'b' + String(blocks.length + 1).padStart(4, '0'), type, page }
    switch (type) {
      case 'table': {
        block.table_html = typeof item.table_body === 'string' ? item.table_body : ''
        block.captions = captionList(item.table_caption ?? item.img_caption)
        block.footnotes = captionList(item.table_footnote)
        block.image_path = typeof item.img_path === 'string' ? item.img_path : undefined
        block.text = block.captions.join(' ')
        break
      }
      case 'image':
      case 'figure': {
        block.captions = captionList(item.image_caption ?? item.img_caption)
        block.image_path = typeof item.img_path === 'string' ? item.img_path : undefined
        block.text = block.captions.join(' ')
        break
      }
      case 'equation':
      case 'interline_equation': {
        block.type = 'equation'
        block.text = typeof item.text === 'string' ? item.text : ''
        break
      }
      default: {
        block.text = typeof item.text === 'string' ? item.text : ''
        const level = Number(item.text_level)
        if (type === 'title' || (Number.isFinite(level) && level >= 1)) {
          block.heading = type === 'title' ? 1 : Math.min(Math.trunc(level), 6)
        }
        break
      }
    }
    chars += String(block.text ?? '').length + String(block.table_html ?? '').length
    blocks.push(block)
  }
  return { name: meta.name ?? '', pages, blocks, chars }
}

/**
 * 提取非空字符串 caption 列表。
 * @param {unknown} value - caption 字段（数组或字符串）。
 * @returns {string[]}
 */
function captionList(value) {
  if (Array.isArray(value)) return value.filter((entry) => typeof entry === 'string' && entry.length > 0)
  if (typeof value === 'string' && value.length > 0) return [value]
  return []
}

/**
 * 构建目录（含标题层级的块）。
 * @param {{blocks: object[]}} doc - 文档模型。
 * @param {{limit?: number, offset?: number}} [options]
 * @returns {{total: number, entries: object[], truncated: boolean, next_offset?: number}}
 */
export function buildToc(doc, { limit = 300, offset = 0 } = {}) {
  const all = []
  for (const block of doc.blocks) {
    if (block.heading !== undefined) all.push({ block_id: block.id, page: block.page, level: block.heading, text: block.text })
  }
  const slice = all.slice(offset, offset + limit)
  const result = { total: all.length, entries: slice, truncated: offset + slice.length < all.length }
  if (result.truncated) result.next_offset = offset + limit
  return result
}

/**
 * 块的可检索文本（含表格 HTML 与 caption）。
 * @param {object} block - 块。
 * @returns {string}
 */
function blockSearchText(block) {
  const parts = [block.text ?? '', block.table_html ?? '', ...(block.captions ?? []), ...(block.footnotes ?? [])]
  return parts.join('\n')
}

/**
 * 字面检索（大小写不敏感）。
 * @param {{blocks: object[]}} doc - 文档模型。
 * @param {string} query - 检索词。
 * @param {{limit?: number, contextChars?: number}} [options]
 * @returns {{query: string, hits: object[], truncated: boolean}} 命中列表。
 */
export function searchBlocks(doc, query, { limit = 50, contextChars = 80 } = {}) {
  const needle = String(query).trim().toLowerCase()
  if (needle.length === 0) return { query: String(query), hits: [], truncated: false }
  const hits = []
  for (const block of doc.blocks) {
    const haystack = blockSearchText(block).toLowerCase()
    let index = haystack.indexOf(needle)
    while (index !== -1) {
      if (hits.length >= limit) return { query: String(query), hits, truncated: true }
      hits.push({
        block_id: block.id,
        page: block.page,
        type: block.type,
        snippet: snippetOf(blockSearchText(block), index, needle.length, contextChars)
      })
      index = haystack.indexOf(needle, index + needle.length)
    }
  }
  return { query: String(query), hits, truncated: false }
}

/**
 * 截取命中片段（单行化，避免表格 HTML 撑爆片段）。
 */
function snippetOf(text, index, length, contextChars) {
  const flat = text.replace(/\s+/g, ' ')
  const start = Math.max(0, index - contextChars)
  const end = Math.min(flat.length, index + length + contextChars)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

/**
 * 区间端点（1 起序号）：数字越界时裁剪到 [1, total]，非数字才报未知。
 * from 超过 total 时返回 total+1（区间为空）；to 超过 total 时收敛到 total。
 * @param {string | number} value - 端点（块 ID 或序号）。
 * @param {number} total - 块总数。
 * @param {number} fallback - 未提供时的默认值。
 * @returns {number | undefined} 序号；输入非法（非数字）时 undefined。
 */
function rangeEndpointOf(value, total, fallback) {
  if (value === undefined) return fallback
  const match = /^(?:b)?(\d+)$/i.exec(String(value).trim())
  if (match === null) return undefined
  const index = Number(match[1])
  if (fallback === total && index > total) return total
  return Math.min(Math.max(index, 1), total + 1)
}

/**
 * 按块 ID / 区间 / 页码选择块。
 * @param {{blocks: object[]}} doc - 文档模型。
 * @param {{ids?: (string|number)[], from?: string|number, to?: string|number, pages?: number[]}} selector
 * @returns {{blocks: object[], unknown_ids: string[]}}
 */
export function selectBlocks(doc, selector) {
  const total = doc.blocks.length
  const byId = new Map(doc.blocks.map((block) => [block.id, block]))
  const chosen = new Set()
  const unknown = []
  const { ids, from, to, pages } = selector
  if (Array.isArray(ids) && ids.length > 0) {
    for (const raw of ids) {
      const id = normalizeBlockId(raw, total)
      if (id === undefined) unknown.push(String(raw))
      else chosen.add(id)
    }
  }
  if (from !== undefined || to !== undefined) {
    const startNumber = rangeEndpointOf(from, total, 1)
    const endNumber = rangeEndpointOf(to, total, total)
    if (startNumber === undefined) unknown.push(String(from))
    else if (endNumber === undefined) unknown.push(String(to))
    else {
      // 升序区间；startNumber 超过 total（被裁剪为 total+1）时自然为空。
      for (let index = startNumber; index <= endNumber; index += 1) {
        if (index >= 1 && index <= total) chosen.add('b' + String(index).padStart(4, '0'))
      }
    }
  }
  if (Array.isArray(pages) && pages.length > 0) {
    const wanted = new Set(pages.map((page) => Number(page)).filter((page) => Number.isInteger(page) && page >= 1))
    for (const block of doc.blocks) {
      if (wanted.has(block.page)) chosen.add(block.id)
    }
  }
  const blocks = doc.blocks.filter((block) => chosen.has(block.id))
  return { blocks, unknown_ids: unknown }
}

/**
 * 把块渲染成阅读文本（带预算与续读游标）。
 * @param {object[]} blocks - 已选块（按文档顺序）。
 * @param {{maxChars?: number}} [options]
 * @returns {{text: string, truncated: boolean, next_block_id?: string, blocks_returned: number}}
 */
export function renderBlocksText(blocks, { maxChars = 24000 } = {}) {
  const lines = []
  let used = 0
  let index = 0
  for (; index < blocks.length; index += 1) {
    const block = blocks[index]
    const piece = formatBlock(block)
    if (index > 0 && used + piece.length > maxChars) break
    lines.push(piece)
    used += piece.length
  }
  const result = { text: lines.join('\n\n'), truncated: index < blocks.length, blocks_returned: index }
  if (result.truncated && blocks[index] !== undefined) result.next_block_id = blocks[index].id
  return result
}

/**
 * 单块阅读文本。
 * @param {object} block - 块。
 * @returns {string}
 */
export function formatBlock(block) {
  const position = `[${block.id} · p${block.page}${block.heading !== undefined ? ` · H${block.heading}` : ''}]`
  const typeLabel = { table: '表格', image: '图片', equation: '公式', footer: '页脚', page_number: '页码' }[block.type] ?? '文本'
  if (block.type === 'table') {
    const caption = block.captions.length > 0 ? `${block.captions.join(' ')}\n` : ''
    const footnote = block.footnotes.length > 0 ? `\n注：${block.footnotes.join('；')}` : ''
    return `${position} ${typeLabel}\n${caption}${block.table_html}${footnote}`
  }
  if (block.type === 'image') {
    const caption = block.captions.length > 0 ? ` ${block.captions.join(' ')}` : ''
    return `${position} 图片${caption}（图片内容未做文字识别，文件：${block.image_path ?? '未知'}）`
  }
  return `${position} ${block.text ?? ''}`
}
