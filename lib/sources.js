/**
 * 来源扩展名分类：决定某个本地文件能否交给 MinerU 解析、该走哪个工具。
 *
 * 纯函数、零依赖，可脱离 DSH 单测。集合与 MinerU v4 官方支持范围一致
 * （服务端另有 ≤200MB / ≤200 页限制，由调用方校验）。
 *
 * @module
 */

/** MinerU v4 接受的图片扩展名（小写，含点）。 */
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.jp2', '.webp', '.gif', '.bmp']

/** MinerU v4 接受的文档扩展名（小写，含点）。 */
export const DOCUMENT_EXTENSIONS = ['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.html', '.htm']

/** 面向模型的文档扩展名提示（错误信息用）。 */
export const DOCUMENT_EXTENSIONS_HINT = 'pdf/doc/docx/ppt/pptx/xls/xlsx/图片/html'

/** 面向模型的图片扩展名提示（错误信息用）。 */
export const IMAGE_EXTENSIONS_HINT = 'png/jpg/jpeg/jp2/webp/gif/bmp'

/**
 * 取路径的小写扩展名（含点）。无扩展名或以点开头的文件名返回空串。
 * @param {string} name - 文件名或路径。
 * @returns {string} 形如 `.pdf`；没有扩展名时为空串。
 */
export function extensionOf(name) {
  const text = String(name ?? '')
  const base = text.slice(Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toLowerCase()
}

/**
 * 分类来源路径。
 * @param {string} name - 文件名或路径（相对/绝对均可，只看扩展名）。
 * @returns {'image' | 'document' | undefined} 图片 / 文档 / 不支持。
 */
export function classifyPath(name) {
  const extension = extensionOf(name)
  if (IMAGE_EXTENSIONS.includes(extension)) return 'image'
  if (DOCUMENT_EXTENSIONS.includes(extension)) return 'document'
  return undefined
}

/**
 * 是否为 MinerU 可解析的图片文件。
 * @param {string} name - 文件名或路径。
 * @returns {boolean}
 */
export function isImagePath(name) {
  return classifyPath(name) === 'image'
}

/**
 * 是否为 MinerU 可解析的文件（文档或图片）。
 * @param {string} name - 文件名或路径。
 * @returns {boolean}
 */
export function isSupportedPath(name) {
  return classifyPath(name) !== undefined
}
