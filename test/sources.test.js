import test from 'node:test'
import assert from 'node:assert/strict'
import { DOCUMENT_EXTENSIONS, IMAGE_EXTENSIONS, classifyPath, extensionOf, isImagePath, isSupportedPath } from '../lib/sources.js'

test('extensionOf 取小写扩展名并处理边界', () => {
  assert.equal(extensionOf('a.PDF'), '.pdf')
  assert.equal(extensionOf('/tmp/dir.d/report.JpG'), '.jpg')
  assert.equal(extensionOf('README'), '')
  assert.equal(extensionOf('.gitignore'), '')
  assert.equal(extensionOf('/tmp/dir.d/README'), '')
  assert.equal(extensionOf(''), '')
  assert.equal(extensionOf(undefined), '')
})

test('classifyPath 区分图片与文档', () => {
  assert.equal(classifyPath('shot.png'), 'image')
  assert.equal(classifyPath('scan.JPG'), 'image')
  assert.equal(classifyPath('x.jpeg'), 'image')
  assert.equal(classifyPath('x.jp2'), 'image')
  assert.equal(classifyPath('x.webp'), 'image')
  assert.equal(classifyPath('x.gif'), 'image')
  assert.equal(classifyPath('x.bmp'), 'image')
  assert.equal(classifyPath('paper.pdf'), 'document')
  assert.equal(classifyPath('a.docx'), 'document')
  assert.equal(classifyPath('a.doc'), 'document')
  assert.equal(classifyPath('a.pptx'), 'document')
  assert.equal(classifyPath('a.ppt'), 'document')
  assert.equal(classifyPath('a.xlsx'), 'document')
  assert.equal(classifyPath('a.xls'), 'document')
  assert.equal(classifyPath('a.html'), 'document')
  assert.equal(classifyPath('a.htm'), 'document')
})

test('classifyPath 拒绝不支持的类型', () => {
  assert.equal(classifyPath('a.txt'), undefined)
  assert.equal(classifyPath('a.md'), undefined)
  assert.equal(classifyPath('a.tiff'), undefined)
  assert.equal(classifyPath('a.pdf.bak'), undefined)
  assert.equal(classifyPath('noext'), undefined)
  assert.equal(classifyPath('png'), undefined)
})

test('isImagePath / isSupportedPath 语义', () => {
  assert.equal(isImagePath('a.png'), true)
  assert.equal(isImagePath('a.pdf'), false)
  assert.equal(isImagePath('a.txt'), false)
  assert.equal(isSupportedPath('a.png'), true)
  assert.equal(isSupportedPath('a.pdf'), true)
  assert.equal(isSupportedPath('a.txt'), false)
})

test('扩展名集合无重叠且全部带点', () => {
  const overlap = IMAGE_EXTENSIONS.filter((extension) => DOCUMENT_EXTENSIONS.includes(extension))
  assert.deepEqual(overlap, [])
  for (const extension of [...IMAGE_EXTENSIONS, ...DOCUMENT_EXTENSIONS]) assert.match(extension, /^\.[a-z0-9]+$/)
})
