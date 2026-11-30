/**
 * 内容寻址缓存：$DSH_HOME/cache/mineru-reader/<id前2位>/<完整id>/。
 *
 * 身份 = sha256(JSON({v, source, params}))，同一来源 + 同一解析参数命中
 * 同一目录，不重复上传解析。doc.json 最后写入，存在即视为完整。
 *
 * @module
 */

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'

/** 缓存布局版本；升级阅读模型时递增使旧缓存失效。 */
const LAYOUT_VERSION = 1

/**
 * 计算缓存身份。
 * @param {{kind: 'file', sha256: string} | {kind: 'url', url: string}} source - 来源。
 * @param {Record<string, unknown>} params - 解析参数。
 * @returns {string} 十六进制 sha256。
 */
export function cacheIdentity(source, params) {
  const key = JSON.stringify({ v: LAYOUT_VERSION, source, params })
  return createHash('sha256').update(key).digest('hex')
}

/**
 * 缓存根目录。
 * @param {NodeJS.ProcessEnv} [env] - 环境变量（可注入测试）。
 * @returns {string} 绝对路径。
 */
export function cacheRoot(env = process.env) {
  const home = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim().length > 0 ? env.DSH_HOME.trim() : join(homedir(), '.dsh')
  return join(home, 'cache', 'mineru-reader')
}

/**
 * 某身份的缓存目录。
 * @param {string} root - 缓存根。
 * @param {string} identity - 缓存身份。
 * @returns {string} 绝对路径。
 */
export function cacheDirectory(root, identity) {
  return join(root, identity.slice(0, 2), identity)
}

/**
 * 读取已缓存的文档。
 * @param {string} directory - 缓存目录。
 * @returns {Promise<{doc: object, markdown: string} | undefined>}
 */
export async function loadDocument(directory) {
  try {
    const [docRaw, markdown] = await Promise.all([readFile(join(directory, 'doc.json'), 'utf8'), readFile(join(directory, 'full.md'), 'utf8')])
    const doc = JSON.parse(docRaw)
    if (doc === null || typeof doc !== 'object' || !Array.isArray(doc.blocks)) return undefined
    return { doc, markdown }
  } catch {
    return undefined
  }
}

/**
 * 写入文档缓存（doc.json 最后写，作为完整性标记）。图片写入 images/ 子目录。
 * @param {string} directory - 缓存目录。
 * @param {{doc: object, markdown: string, contentList: string, images?: Map<string, Buffer>}} payload
 */
export async function saveDocument(directory, { doc, markdown, contentList, images }) {
  await mkdir(directory, { recursive: true })
  if (images !== undefined && images.size > 0) {
    await mkdir(join(directory, 'images'), { recursive: true })
    await Promise.all([...images].map(([name, bytes]) => writeFile(join(directory, 'images', basename(name)), bytes)))
  }
  await writeFile(join(directory, 'full.md'), markdown, 'utf8')
  await writeFile(join(directory, 'content_list.json'), contentList, 'utf8')
  await writeFile(join(directory, 'doc.json'), JSON.stringify(doc), 'utf8')
}

/**
 * 删除某身份的缓存。
 * @param {string} directory - 缓存目录。
 */
export async function removeDocument(directory) {
  await rm(directory, { recursive: true, force: true })
}
