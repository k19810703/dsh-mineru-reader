import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDocument, buildToc, htmlTableToMarkdown, normalizeBlockId, renderBlocksText, searchBlocks, selectBlocks, toMarkdownText } from '../lib/content.js'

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

test('htmlTableToMarkdown 解析与兜底', () => {
  const md = htmlTableToMarkdown('<table><tr><th>项目</th><th>数值</th></tr><tr><td>a|b</td><td>&amp;x</td></tr></table>')
  assert.equal(md, '| 项目 | 数值 |\n| --- | --- |\n| a\\|b | &x |')
  // 无 <tr> 时原样返回
  const raw = '<p>not a table</p>'
  assert.equal(htmlTableToMarkdown(raw), raw)
  // 行长度不齐时补空单元格
  const ragged = htmlTableToMarkdown('<table><tr><th>a</th><th>b</th></tr><tr><td>c</td></tr></table>')
  assert.equal(ragged, '| a | b |\n| --- | --- |\n| c |  |')
})

test('toMarkdownText 统一 Markdown 后处理', () => {
  const raw = '前文 <sub>。</sub>后文\n\n<table><tr><th>a</th></tr><tr><td>1</td></tr></table>\n\nx<sup>2</sup>'
  const md = toMarkdownText(raw)
  assert.ok(!md.includes('<table>'))
  assert.ok(!md.includes('<sub>') && !md.includes('<sup>'))
  assert.match(md, /\| a \|/)
  assert.match(md, /前文 。后文/)
  assert.match(md, /x2/)
  assert.equal(toMarkdownText(undefined), '')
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

test('renderBlocksText 输出 Markdown（标题层级/管道表/公式/图片/定位注释）', () => {
  const doc = buildDocument(SAMPLE, {})
  const all = renderBlocksText(doc.blocks, {}).text
  // 标题 → # 层级，块定位为 HTML 注释
  assert.match(all, /<!-- b0001 · p1 -->\n# 2026-2027 学年八年级第一学期数学期中试卷/)
  assert.match(all, /<!-- b0002 · p1 -->\n## 一、选择题/)
  // 公式原样（已是 $$LaTeX$$）
  assert.match(all, /\$\$x\^2 - 1 = 0\$\$/)
  // 表格 → Markdown 管道表 + 题注加粗 + 脚注引用
  assert.match(all, /\*\*表 1 成绩分布\*\*/)
  assert.match(all, /\| 60 \| 70 \|/)
  assert.match(all, /\| --- \| --- \|/)
  assert.match(all, /> 数据来源：教务处/)
  // 图片 → 提取路径的题注引用；未提取时明确标注
  assert.match(all, /> \[图\] 图 1 抛物线（图片未提取：images\/a\.jpg）/)
  // 无 HTML 表格残留
  assert.ok(!all.includes('<table>'))
})

test('formatBlockMarkdown 图片块输出真实提取路径', () => {
  const doc = buildDocument(SAMPLE, {})
  doc.blocks[4].image = '/cache/mineru-reader/ab/images/a.jpg'
  const rendered = renderBlocksText([doc.blocks[4]], {})
  assert.match(rendered.text, /<!-- b0005 · p2 -->\n> \[图\] 图 1 抛物线（\/cache\/mineru-reader\/ab\/images\/a\.jpg）/)
})
