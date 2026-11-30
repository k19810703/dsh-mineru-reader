import test from 'node:test'
import assert from 'node:assert/strict'
import { buildZip } from '../testkit/zip-builder.js'
import { extractZipEntries, findContentListName } from '../lib/zip.js'

test('extractZipEntries 解出 stored 与 deflate 条目', () => {
  const zip = buildZip([
    { name: 'full.md', data: '# 标题\n\n正文', method: 0 },
    { name: 'magic_content_list.json', data: '[{"type":"text","text":"你好"}]', method: 8 },
    { name: 'images/a.jpg', data: Buffer.from([1, 2, 3, 4]), method: 8 }
  ])
  const all = extractZipEntries(zip, () => true)
  assert.equal(all.size, 3)
  assert.equal(all.get('full.md').toString('utf8'), '# 标题\n\n正文')
  assert.equal(all.get('magic_content_list.json').toString('utf8'), '[{"type":"text","text":"你好"}]')
  assert.deepEqual([...all.get('images/a.jpg')], [1, 2, 3, 4])
})

test('extractZipEntries 按谓词过滤', () => {
  const zip = buildZip([
    { name: 'full.md', data: 'md' },
    { name: 'images/a.jpg', data: Buffer.alloc(10) },
    { name: 'x_content_list.json', data: '[]' }
  ])
  const selected = extractZipEntries(zip, (name) => name === 'full.md' || /content_list\.json$/.test(name))
  assert.equal(selected.size, 2)
  assert.ok(!selected.has('images/a.jpg'))
})

test('extractZipEntries 兼容数据描述符（本地头尺寸为 0）', () => {
  const zip = buildZip([{ name: 'doc_content_list.json', data: '{"a":1}', method: 8, dataDescriptor: true }])
  const entries = extractZipEntries(zip, () => true)
  assert.equal(entries.get('doc_content_list.json').toString('utf8'), '{"a":1}')
})

test('extractZipEntries 忽略目录条目', () => {
  const zip = buildZip([
    { name: 'images/', data: '', method: 0 },
    { name: 'images/a.jpg', data: 'x', method: 0 }
  ])
  const entries = extractZipEntries(zip, () => true)
  assert.equal(entries.size, 1)
})

test('extractZipEntries 对损坏输入报错', () => {
  assert.throws(() => extractZipEntries(Buffer.from('not a zip'), () => true), /zip/)
  assert.throws(() => extractZipEntries(Buffer.alloc(100), () => true), /zip/)
})

test('findContentListName 挑选 content_list.json', () => {
  const entries = new Map([
    ['full.md', Buffer.from('')],
    ['abc_content_list.json', Buffer.from('')]
  ])
  assert.equal(findContentListName(entries), 'abc_content_list.json')
  assert.equal(findContentListName(new Map([['full.md', Buffer.from('')]])), undefined)
})
