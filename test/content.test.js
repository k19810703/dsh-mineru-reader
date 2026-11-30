import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDocument, buildToc, normalizeBlockId, renderBlocksText, searchBlocks, selectBlocks } from '../lib/content.js'

/** 覆盖真实 MinerU content_list 形态的样例（字段名来自实际解析结果）。 */
const SAMPLE = [
  { type: 'text', text: '2026-2027 学年八年级第一学期数学期中试卷', text_level: 1, page_idx: 0 },
  { type: 'text', text: '一、选择题', text_level: 2, page_idx: 0 },
  { type: 'text', text: '1. 下列方程中是一元二次方程的是', page_idx: 0 },
  { type: 'equation', text: '$$x^2 - 1 = 0$$', text_format: 'latex', page_idx: 1 },
  { type: 'image', img_path: 'images/a.jpg', image_caption: ['图 1 抛物线'], image_footnote: [], page_idx: 1 },
  {
    type: 'table',
    table_body: '<table><tr><td>60</td><td>70</td></tr></table>',
    table_caption: ['表 1 成绩分布'],
    table_footnote: ['数据来源：教务处'],
    page_idx: 2
  },
  { type: 'text', text: '二、填空题（一元二次方程的根与系数的关系）', text_level: 2, page_idx: 3 },
  { type: 'footer', text: '第 4 页', page_idx: 3 },
  { type: 'page_number', text: '4', page_idx: 3 }
]

test('buildDocument 建立块模型与页数', () => {
  const doc = buildDocument(SAMPLE, { name: 'paper.pdf' })
  assert.equal(doc.name, 'paper.pdf')
  assert.equal(doc.blocks.length, 9)
  assert.equal(doc.pages, 4)
  assert.equal(doc.blocks[0].id, 'b0001')
  assert.equal(doc.blocks[0].heading, 1)
  assert.equal(doc.blocks[1].heading, 2)
  assert.equal(doc.blocks[2].heading, undefined)
  assert.equal(doc.blocks[3].type, 'equation')
  assert.equal(doc.blocks[4].captions[0], '图 1 抛物线')
  assert.equal(doc.blocks[5].table_html.includes('60'), true)
  assert.deepEqual(doc.blocks[5].footnotes, ['数据来源：教务处'])
})

test('buildDocument 容错：非数组、空项、字符串 text_level', () => {
  assert.throws(() => buildDocument('nope'), /数组/)
  const doc = buildDocument([
    null,
    { type: 'text', text: 'h', text_level: '2', page_idx: '0' },
    {}
  ])
  assert.equal(doc.blocks.length, 2)
  assert.equal(doc.blocks[0].heading, 2)
  assert.equal(doc.blocks[0].page, 1)
  assert.equal(doc.blocks[1].type, 'text')
  assert.equal(doc.blocks[1].page, 1)
})

test('buildToc 只含标题块，支持分页', () => {
  const doc = buildDocument(SAMPLE, {})
  const toc = buildToc(doc, { limit: 2 })
  assert.equal(toc.total, 3)
  assert.equal(toc.entries.length, 2)
  assert.equal(toc.truncated, true)
  assert.equal(toc.next_offset, 2)
  const rest = buildToc(doc, { limit: 10, offset: 2 })
  assert.equal(rest.entries.length, 1)
  assert.equal(rest.truncated, false)
})

test('normalizeBlockId 归一化与越界', () => {
  const total = 9
  assert.equal(normalizeBlockId('b0003', total), 'b0003')
  assert.equal(normalizeBlockId('3', total), 'b0003')
  assert.equal(normalizeBlockId('B3', total), 'b0003')
  assert.equal(normalizeBlockId('b99', total), undefined)
  assert.equal(normalizeBlockId('x1', total), undefined)
  // 超过 9999 块时 ID 位数自动扩展
  assert.equal(normalizeBlockId('b10000', 10000), 'b10000')
})

test('searchBlocks 命中正文、表格与题注（大小写不敏感）', () => {
  const doc = buildDocument(SAMPLE, {})
  const found = searchBlocks(doc, '一元二次方程')
  assert.equal(found.hits.length, 2)
  assert.deepEqual(found.hits.map((hit) => hit.block_id), ['b0003', 'b0007'])
  const table = searchBlocks(doc, '教务处')
  assert.equal(table.hits.length, 1)
  assert.equal(table.hits[0].block_id, 'b0006')
  assert.ok(table.hits[0].snippet.includes('数据来源'))
})

test('searchBlocks 限量与截断', () => {
  const doc = buildDocument(SAMPLE, {})
  const found = searchBlocks(doc, '一元二次方程', { limit: 1 })
  assert.equal(found.hits.length, 1)
  assert.equal(found.truncated, true)
})

test('selectBlocks 按 ID、区间与页码选择', () => {
  const doc = buildDocument(SAMPLE, {})
  const byIds = selectBlocks(doc, { ids: ['b0003', '1'] })
  assert.deepEqual(byIds.blocks.map((b) => b.id), ['b0001', 'b0003'])
  const byRange = selectBlocks(doc, { from: 'b0003', to: 'b0005' })
  assert.deepEqual(byRange.blocks.map((b) => b.id), ['b0003', 'b0004', 'b0005'])
  const byPages = selectBlocks(doc, { pages: [3, 4] })
  assert.deepEqual(byPages.blocks.map((b) => b.id), ['b0006', 'b0007', 'b0008', 'b0009'])
  const unknown = selectBlocks(doc, { ids: ['b0100', 'zz'] })
  assert.equal(unknown.blocks.length, 0)
  assert.deepEqual(unknown.unknown_ids, ['b0100', 'zz'])
})

test('selectBlocks 区间端点越界时裁剪而不是丢弃', () => {
  const doc = buildDocument(SAMPLE, {}) // 9 块
  // to 超出总数：收敛到末块，返回合法区间且不报 unknown
  const toBeyond = selectBlocks(doc, { from: 'b0007', to: 'b0099' })
  assert.deepEqual(toBeyond.blocks.map((b) => b.id), ['b0007', 'b0008', 'b0009'])
  assert.deepEqual(toBeyond.unknown_ids, [])
  // from 超出总数：空结果，不报 unknown
  const fromBeyond = selectBlocks(doc, { from: 'b0099' })
  assert.equal(fromBeyond.blocks.length, 0)
  assert.deepEqual(fromBeyond.unknown_ids, [])
  // 端点小于 1：收敛到首块
  const low = selectBlocks(doc, { from: '0', to: 'b0002' })
  assert.deepEqual(low.blocks.map((b) => b.id), ['b0001', 'b0002'])
  // 非数字端点仍然报 unknown
  const malformed = selectBlocks(doc, { from: 'b0003', to: 'zz' })
  assert.equal(malformed.blocks.length, 0)
  assert.deepEqual(malformed.unknown_ids, ['zz'])
  // 只给 to：从头读到 to
  const toOnly = selectBlocks(doc, { to: 'b0002' })
  assert.deepEqual(toOnly.blocks.map((b) => b.id), ['b0001', 'b0002'])
})

test('renderBlocksText 预算截断与续读游标', () => {
  const doc = buildDocument(SAMPLE, {})
  const selection = selectBlocks(doc, { from: 'b0001', to: 'b0009' })
  const rendered = renderBlocksText(selection.blocks, { maxChars: 220 })
  assert.equal(rendered.truncated, true)
  assert.match(rendered.next_block_id, /^b\d+$/)
  assert.ok(rendered.text.length <= 220 + 200) // 预算按块计
  const full = renderBlocksText(selection.blocks, { maxChars: 100000 })
  assert.equal(full.truncated, false)
  assert.equal(full.blocks_returned, 9)
})

test('renderBlocksText 输出包含块定位前缀', () => {
  const doc = buildDocument(SAMPLE, {})
  const selection = selectBlocks(doc, { ids: ['b0002'] })
  const rendered = renderBlocksText(selection.blocks, {})
  assert.match(rendered.text, /\[b0002 · p1 · H2\] 一、选择题/)
})
