import test from 'node:test'
import assert from 'node:assert/strict'
import { createClient, parseParams } from '../lib/mineru.js'

/** 按路径分发的假 fetch。 */
function fakeFetch(routes) {
  const calls = []
  const impl = (url, init = {}) => {
    calls.push({ url: String(url), init })
    const key = `${init.method ?? 'GET'} ${String(url)}`
    const handler = Object.entries(routes).find(([pattern]) => key.startsWith(pattern))
    if (handler === undefined) return Promise.resolve(jsonResponse({ code: -1, msg: `no route for ${key}` }))
    return Promise.resolve(handler[1]())
  }
  impl.calls = calls
  return impl
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
}

const TOKEN = 'test-token'
const PARAMS = parseParams({ language: 'ch', enableFormula: true, enableTable: true, isOcr: false })
const POLL = { intervalMs: 1, timeoutMs: 1000 }

test('parseParams 模型固定 vlm', () => {
  assert.deepEqual(PARAMS, {
    model_version: 'vlm',
    is_ocr: false,
    enable_formula: true,
    enable_table: true,
    language: 'ch'
  })
})

test('submitUrlTask + pollTask 完整链路', async () => {
  let pollCount = 0
  const fetchImpl = fakeFetch({
    'POST https://mineru.net/api/v4/extract/task': () => jsonResponse({ code: 0, data: { task_id: 't1' } }),
    'GET https://mineru.net/api/v4/extract/task/t1': () => {
      pollCount += 1
      if (pollCount < 2) return jsonResponse({ code: 0, data: { task_id: 't1', state: 'running' } })
      return jsonResponse({ code: 0, data: { task_id: 't1', state: 'done', full_zip_url: 'https://cdn/ok.zip' } })
    },
    'GET https://cdn/ok.zip': () => new Response('PK-zip-bytes', { status: 200 })
  })
  const client = createClient({ baseURL: 'https://mineru.net/api/v4', resolveToken: async () => TOKEN, fetchImpl })
  const taskId = await client.submitUrlTask('https://x/a.pdf', PARAMS)
  assert.equal(taskId, 't1')
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, 'Bearer test-token')
  const zipUrl = await client.pollTask(taskId, POLL)
  assert.equal(zipUrl, 'https://cdn/ok.zip')
  const zip = await client.downloadZip(zipUrl)
  assert.equal(zip.toString(), 'PK-zip-bytes')
  // 提交体带 vlm 与解析参数
  const submitted = JSON.parse(fetchImpl.calls[0].init.body)
  assert.equal(submitted.model_version, 'vlm')
  assert.equal(submitted.url, 'https://x/a.pdf')
})

test('本地文件上传链路：申请链接 → PUT（无 Content-Type）→ 批轮询', async () => {
  let pollCount = 0
  const fetchImpl = fakeFetch({
    'POST https://mineru.net/api/v4/file-urls/batch': () =>
      jsonResponse({ code: 0, data: { batch_id: 'b1', file_urls: ['https://oss/upload'] } }),
    'PUT https://oss/upload': () => new Response(null, { status: 200 }),
    'GET https://mineru.net/api/v4/extract-results/batch/b1': () => {
      pollCount += 1
      if (pollCount < 2) return jsonResponse({ code: 0, data: { batch_id: 'b1', extract_result: [] } })
      return jsonResponse({
        code: 0,
        data: { batch_id: 'b1', extract_result: [{ file_name: 'a.pdf', state: 'done', full_zip_url: 'https://cdn/ok.zip' }] }
      })
    }
  })
  const client = createClient({ baseURL: 'https://mineru.net/api/v4', resolveToken: async () => TOKEN, fetchImpl })
  const { batchId, uploadUrl } = await client.createUploadBatch('a.pdf', PARAMS)
  assert.equal(batchId, 'b1')
  await client.uploadFile(uploadUrl, Buffer.from('%PDF-1.4'), 'a.pdf')
  const put = fetchImpl.calls.find((call) => call.url === 'https://oss/upload')
  assert.equal(put?.init.headers?.['Content-Type'], undefined)
  const zipUrl = await client.pollBatch(batchId, POLL)
  assert.equal(zipUrl, 'https://cdn/ok.zip')
})

test('API code!=0 抛出带提示的错误', async () => {
  const fetchImpl = fakeFetch({
    'POST https://mineru.net/api/v4/extract/task': () => jsonResponse({ code: 'A0202', msg: 'Token 错误' })
  })
  const client = createClient({ baseURL: 'https://mineru.net/api/v4', resolveToken: async () => TOKEN, fetchImpl })
  await assert.rejects(() => client.submitUrlTask('https://x/a.pdf', PARAMS), /Token 错误.*检查凭据值/)
})

test('failed 终态抛出 err_msg', async () => {
  const fetchImpl = fakeFetch({
    'GET https://mineru.net/api/v4/extract/task/t1': () =>
      jsonResponse({ code: 0, data: { state: 'failed', err_msg: '文件页数超过限制' } })
  })
  const client = createClient({ baseURL: 'https://mineru.net/api/v4', resolveToken: async () => TOKEN, fetchImpl })
  await assert.rejects(() => client.pollTask('t1', POLL), /文件页数超过限制/)
})

test('轮询超时抛 POLL_TIMEOUT', async () => {
  const fetchImpl = fakeFetch({
    'GET https://mineru.net/api/v4/extract/task/t1': () => jsonResponse({ code: 0, data: { state: 'running' } })
  })
  const client = createClient({ baseURL: 'https://mineru.net/api/v4', resolveToken: async () => TOKEN, fetchImpl })
  await assert.rejects(() => client.pollTask('t1', { intervalMs: 1, timeoutMs: 5 }), /超时/)
})

test('HTTP 非 2xx 报错', async () => {
  const fetchImpl = fakeFetch({
    'POST https://mineru.net/api/v4/extract/task': () => jsonResponse({ code: 0 }, 502)
  })
  const client = createClient({ baseURL: 'https://mineru.net/api/v4', resolveToken: async () => TOKEN, fetchImpl })
  await assert.rejects(() => client.submitUrlTask('https://x/a.pdf', PARAMS), /HTTP 502/)
})
