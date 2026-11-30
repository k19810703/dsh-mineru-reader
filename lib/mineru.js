/**
 * MinerU 精准解析 API（v4）客户端。
 *
 * 只实现文档化的两条链路：
 *   - 远程 URL：POST /extract/task → 轮询 /extract/task/{task_id}
 *   - 本地文件：POST /file-urls/batch 申请上传链接 → PUT 上传 →
 *     轮询 /extract-results/batch/{batch_id}
 *
 * 模型版本固定 vlm。fetch 可注入以便测试。
 *
 * @module
 */

/** 插件侧统一错误：code 供结果信封透出。 */
export class MinerUError extends Error {
  /**
   * @param {string} message - 面向模型的错误描述。
   * @param {string} [code] - 稳定错误码。
   */
  constructor(message, code) {
    super(message)
    this.name = 'MinerUError'
    this.code = code
  }
}

/** 常见 MinerU 错误码 → 处置提示。 */
const CODE_HINTS = {
  A0202: 'Token 错误：检查凭据值与 Bearer 前缀',
  A0211: 'Token 已过期：到 mineru.net API 管理页更换',
  '-60005': '文件超过 200MB 上限',
  '-60006': '文件超过 200 页上限，请拆分后重试',
  '-60018': '当日解析任务数已达上限，明日再试',
  '-60019': 'HTML 解析配额不足，明日再试'
}

/** 终态之外的批任务结果缺省重试次数（结果数组可能暂时为空）。 */
const EMPTY_BATCH_RESULT_LIMIT = 20

/**
 * 组装 v4 请求体里的解析参数（模型固定 vlm）。
 * @param {{language?: string, isOcr?: boolean, enableFormula?: boolean, enableTable?: boolean}} config - 插件配置。
 * @returns {Record<string, unknown>} 请求体参数。
 */
export function parseParams(config) {
  return {
    model_version: 'vlm',
    is_ocr: config.isOcr === true,
    enable_formula: config.enableFormula !== false,
    enable_table: config.enableTable !== false,
    language: config.language || 'ch'
  }
}

/**
 * 创建 v4 客户端。
 * @param {object} options
 * @param {string} options.baseURL - 形如 https://mineru.net/api/v4。
 * @param {() => Promise<string>} options.resolveToken - 每次调用时解析 Token。
 * @param {typeof fetch} [options.fetchImpl] - 可注入 fetch。
 * @param {number} [options.requestTimeoutMs] - 单次 HTTP 超时。
 */
export function createClient({ baseURL, resolveToken, fetchImpl = fetch, requestTimeoutMs = 60000 }) {
  const base = baseURL.replace(/\/+$/, '')

  /**
   * 发送一次 API 请求并校验 code===0。
   * @param {string} method - HTTP 方法。
   * @param {string} path - 相对路径。
   * @param {object} [options]
   * @param {unknown} [options.body] - JSON 请求体。
   * @param {AbortSignal} [options.signal] - 调用方取消。
   * @returns {Promise<Record<string, unknown>>} data 部分。
   */
  async function call(method, path, { body, signal } = {}) {
    const token = await resolveToken()
    const response = await fetchImpl(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: signal === undefined ? AbortSignal.timeout(requestTimeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)])
    })
    if (!response.ok) {
      throw new MinerUError(`MinerU API HTTP ${response.status}（${method} ${path}）`, `HTTP_${response.status}`)
    }
    const payload = await response.json()
    if (payload.code !== 0) {
      const code = String(payload.code)
      const hint = CODE_HINTS[code]
      throw new MinerUError(`MinerU API 错误 ${code}: ${payload.msg ?? 'unknown'}${hint ? `（${hint}）` : ''}`, `API_${code}`)
    }
    return payload.data ?? {}
  }

  /**
   * 可中断的 sleep。
   * @param {number} ms - 时长。
   * @param {AbortSignal} [signal] - 取消信号。
   */
  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, ms)
      function onAbort() {
        clearTimeout(timer)
        reject(new MinerUError('已取消', 'ABORTED'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * 轮询直到终态。
   * @param {() => Promise<{state: string, full_zip_url?: string, err_msg?: string, progress?: unknown}>} query - 一次状态查询。
   * @param {object} options - intervalMs / timeoutMs / signal / onProgress。
   * @returns {Promise<string>} 结果 zip 的 URL。
   */
  async function pollUntilDone(query, { intervalMs, timeoutMs, signal, onProgress }) {
    const deadline = Date.now() + timeoutMs
    let emptyResults = 0
    for (;;) {
      const state = await query()
      if (state === undefined) {
        emptyResults += 1
        if (emptyResults > EMPTY_BATCH_RESULT_LIMIT) throw new MinerUError('MinerU 批任务结果持续为空', 'EMPTY_BATCH_RESULT')
      } else if (state.state === 'done') {
        if (typeof state.full_zip_url !== 'string' || state.full_zip_url.length === 0) {
          throw new MinerUError('任务已完成但没有返回结果包地址', 'NO_RESULT_URL')
        }
        return state.full_zip_url
      } else if (state.state === 'failed') {
        throw new MinerUError(`解析失败：${state.err_msg || '未提供原因'}`, 'PARSE_FAILED')
      } else {
        emptyResults = 0
        onProgress?.(state)
      }
      if (Date.now() + intervalMs > deadline) throw new MinerUError(`等待解析超时（${Math.round(timeoutMs / 1000)}s）`, 'POLL_TIMEOUT')
      await sleep(intervalMs, signal)
    }
  }

  return {
    /** 提交远程 URL 解析任务。 @returns {Promise<string>} task_id */
    async submitUrlTask(url, params, signal) {
      const data = await call('POST', '/extract/task', { body: { url, ...params }, signal })
      if (typeof data.task_id !== 'string' || data.task_id.length === 0) throw new MinerUError('提交任务未返回 task_id', 'NO_TASK_ID')
      return data.task_id
    },

    /** 申请本地文件批量上传。 @returns {Promise<{batchId: string, uploadUrl: string}>} */
    async createUploadBatch(name, params, signal) {
      const data = await call('POST', '/file-urls/batch', { body: { files: [{ name }], ...params }, signal })
      const batchId = data.batch_id
      const uploadUrl = Array.isArray(data.file_urls) ? data.file_urls[0] : undefined
      if (typeof batchId !== 'string' || typeof uploadUrl !== 'string') {
        throw new MinerUError('申请上传链接失败：响应缺少 batch_id 或 file_urls', 'NO_UPLOAD_URL')
      }
      return { batchId, uploadUrl }
    },

    /**
     * PUT 上传文件字节到预签名地址（不能带 Content-Type）。
     * @param {string} uploadUrl - 预签名地址。
     * @param {Buffer} bytes - 文件内容。
     * @param {string} name - 文件名（错误信息用）。
     * @param {AbortSignal} [signal] - 取消信号。
     */
    async uploadFile(uploadUrl, bytes, name, signal) {
      const response = await fetchImpl(uploadUrl, {
        method: 'PUT',
        body: bytes,
        signal: signal === undefined ? AbortSignal.timeout(requestTimeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)])
      })
      if (!response.ok) throw new MinerUError(`上传 ${name} 失败：HTTP ${response.status}`, `UPLOAD_${response.status}`)
    },

    /** 轮询单任务直到完成。 @returns {Promise<string>} zip URL */
    async pollTask(taskId, options) {
      return pollUntilDone(async () => {
        const data = await call('GET', `/extract/task/${encodeURIComponent(taskId)}`, { signal: options.signal })
        return {
          state: data.state,
          full_zip_url: data.full_zip_url,
          err_msg: data.err_msg,
          progress: data.extract_progress
        }
      }, options)
    },

    /** 轮询批任务直到完成。 @returns {Promise<string>} zip URL */
    async pollBatch(batchId, options) {
      return pollUntilDone(async () => {
        const data = await call('GET', `/extract-results/batch/${encodeURIComponent(batchId)}`, { signal: options.signal })
        const first = Array.isArray(data.extract_result) ? data.extract_result[0] : undefined
        if (first === undefined) return undefined
        return {
          state: first.state,
          full_zip_url: first.full_zip_url,
          err_msg: first.err_msg,
          progress: first.extract_progress
        }
      }, options)
    },

    /** 下载结果 zip。 @returns {Promise<Buffer>} */
    async downloadZip(zipUrl, signal) {
      const response = await fetchImpl(zipUrl, {
        signal: signal === undefined ? AbortSignal.timeout(requestTimeoutMs) : AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)])
      })
      if (!response.ok) throw new MinerUError(`下载结果包失败：HTTP ${response.status}`, `DOWNLOAD_${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    }
  }
}
