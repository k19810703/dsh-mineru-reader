/**
 * 最小 ZIP 解包器：只解出需要的条目（stored / deflate），零依赖。
 *
 * 结果 Zip（MinerU 返回）只用到 full.md 与 *_content_list.json，所以按
 * 中央目录枚举、按需解压即可。中央目录里的 compSize 是权威值，即使本地
 * 头使用了数据描述符（bit 3）也能正确定位数据。
 *
 * @module
 */

import { inflateRawSync } from 'node:zlib'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const EOCD_MIN_SIZE = 22
const EOCD_MAX_COMMENT = 65536
const CENTRAL_FIXED = 46
const LOCAL_FIXED = 30

/**
 * 在 ZIP 字节中定位 End of Central Directory 记录。
 * @param {Buffer} buffer - 完整 zip 字节。
 * @returns {number} EOCD 偏移。
 * @throws {Error} 找不到 EOCD。
 */
function findEndOfCentralDirectory(buffer) {
  const earliest = Math.max(0, buffer.length - EOCD_MIN_SIZE - EOCD_MAX_COMMENT)
  for (let offset = buffer.length - EOCD_MIN_SIZE; offset >= earliest; offset -= 1) {
   	if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset
  }
  throw new Error('zip: end of central directory not found')
}

/**
 * 解出 ZIP 中匹配的条目。
 * @param {Buffer} buffer - 完整 zip 字节。
 * @param {(name: string) => boolean} want - 条目名谓词；true 才解压。
 * @returns {Map<string, Buffer>} 条目名 → 解压字节。
 * @throws {Error} zip 结构损坏或包含不支持的压缩方法且被请求。
 */
export function extractZipEntries(buffer, want) {
  if (!Buffer.isBuffer(buffer) || buffer.length < EOCD_MIN_SIZE) throw new Error('zip: buffer too short')
  const eocd = findEndOfCentralDirectory(buffer)
  const entryCount = buffer.readUInt16LE(eocd + 10)
  let cursor = buffer.readUInt32LE(eocd + 16)
  const output = new Map()
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + CENTRAL_FIXED > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw new Error('zip: corrupt central directory')
    }
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.subarray(cursor + CENTRAL_FIXED, cursor + CENTRAL_FIXED + nameLength).toString('utf8')
    if (!name.endsWith('/') && want(name)) {
      if (buffer.readUInt32LE(localHeaderOffset) !== LOCAL_SIGNATURE) throw new Error('zip: corrupt local header')
      const localNameLength = buffer.readUInt16LE(localHeaderOffset + 26)
      const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28)
      const dataStart = localHeaderOffset + LOCAL_FIXED + localNameLength + localExtraLength
      const data = buffer.subarray(dataStart, dataStart + compressedSize)
      if (method === 0) output.set(name, Buffer.from(data))
      else if (method === 8) output.set(name, inflateRawSync(data))
      else throw new Error(`zip: unsupported compression method ${method} for ${name}`)
    }
    cursor += CENTRAL_FIXED + nameLength + extraLength + commentLength
  }
  return output
}

/**
 * 从解出的条目里挑选内容列表 JSON（文件名形如 xxx_content_list.json）。
 * @param {Map<string, Buffer>} entries - 解出的条目。
 * @returns {string | undefined} 条目名。
 */
export function findContentListName(entries) {
  for (const name of entries.keys()) {
    if (/content_list\.json$/i.test(name)) return name
  }
  return undefined
}
