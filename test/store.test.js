import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { cacheDirectory, cacheIdentity, cacheRoot, loadDocument, saveDocument } from '../lib/store.js'

test('cacheIdentity 对来源与参数敏感且稳定', () => {
  const fileA = cacheIdentity({ kind: 'file', sha256: 'a'.repeat(64) }, { model: 'vlm' })
  const fileA2 = cacheIdentity({ kind: 'file', sha256: 'a'.repeat(64) }, { model: 'vlm' })
  const fileB = cacheIdentity({ kind: 'file', sha256: 'b'.repeat(64) }, { model: 'vlm' })
  const urlA = cacheIdentity({ kind: 'url', url: 'https://x/a.pdf' }, { model: 'vlm' })
  const fileAOcr = cacheIdentity({ kind: 'file', sha256: 'a'.repeat(64) }, { model: 'vlm', is_ocr: true })
  assert.equal(fileA, fileA2)
  assert.notEqual(fileA, fileB)
  assert.notEqual(fileA, urlA)
  assert.notEqual(fileA, fileAOcr)
  assert.match(fileA, /^[0-9a-f]{64}$/)
})

test('cacheRoot 优先 DSH_HOME', () => {
  assert.equal(cacheRoot({ DSH_HOME: '/tmp/dsh' }), join('/tmp/dsh', 'cache', 'mineru-reader'))
  assert.equal(cacheRoot({}), join(homedir(), '.dsh', 'cache', 'mineru-reader'))
})

test('cacheDirectory 两级分片', () => {
  const dir = cacheDirectory('/root', 'abcdef1234')
  assert.equal(dir, join('/root', 'ab', 'abcdef1234'))
})

test('saveDocument/loadDocument 往返；缺失目录返回 undefined', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mineru-reader-test-'))
  try {
    const doc = { name: 'a.pdf', pages: 2, blocks: [{ id: 'b0001', type: 'text', page: 1, text: 'hi' }], chars: 2 }
    await saveDocument(join(directory, 'sh', 'id1'), { doc, markdown: '# hi', contentList: '[]' })
    const loaded = await loadDocument(join(directory, 'sh', 'id1'))
    assert.deepEqual(loaded.doc, doc)
    assert.equal(loaded.markdown, '# hi')
    assert.equal(await loadDocument(join(directory, 'sh', 'missing')), undefined)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
