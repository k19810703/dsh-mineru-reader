/**
 * 设置页 HTTP API：供 Web 客户端读写 MinerU API Token、测试连接。
 *
 * 路由（仅回环访问，拒绝跨源写）：
 *   GET  /api/mineru-reader/credential        → 凭据状态（describe，不含值）
 *   POST /api/mineru-reader/credential/save   → 保存 Token（credentials.set）
 *   POST /api/mineru-reader/credential/clear  → 清除保存的 Token（credentials.unset）
 *   POST /api/mineru-reader/connection-test   → 探测 Token 是否被 MinerU 接受
 *
 * 凭据值只进 DSH 凭据服务（~/.dsh/.credentials.yaml，0600），不落插件配置、
 * 不进会话日志、不经模型上下文；describe 只回配置状态与掩码预览。
 *
 * @module
 */

import { MinerUError } from './mineru.js'

/** Token 长度上限（MinerU Token 远短于此）。 */
const MAX_TOKEN_BYTES = 4096

/** JSON 请求体上限。 */
const MAX_BODY_BYTES = 8192

/**
 * Host 头是否回环地址。
 * @param {unknown} hostHeader - 请求 Host 头。
 * @returns {boolean}
 */
function isLoopbackHost(hostHeader) {
  if (typeof hostHeader !== 'string') return false
  const bare = hostHeader.trim().toLowerCase().replace(/:\d+$/, '').replace(/^\[/, '').replace(/\]$/, '')
  return bare === 'localhost' || bare === '::1' || /^127\.\d+\.\d+\.\d+$/.test(bare)
}

/**
 * Origin 头（存在时）必须与 Host 同源，阻断跨站写。
 * @param {import('node:http').IncomingMessage} req - 请求。
 * @returns {boolean}
 */
function isSameOrigin(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(String(origin)).host === req.headers.host
  } catch {
    return false
  }
}

/**
 * 读取并解析 JSON 请求体（带大小上限）。
 * @param {import('node:http').IncomingMessage} req - 请求。
 * @returns {Promise<unknown>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    req.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve(undefined)
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

/**
 * 发送 JSON 响应。
 * @param {import('node:http').ServerResponse} res - 响应。
 * @param {number} status - HTTP 状态码。
 * @param {unknown} payload - JSON 载荷。
 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(body)
}

/**
 * 注册设置页 API 路由。宿主没有 webServer（如 headless profile）或没有
 * 凭据服务时静默跳过；模型工具不受影响。
 * @param {object} ctx - Cordis 上下文。
 * @param {object} config - 插件配置。
 * @param {() => Promise<string>} resolveToken - 当前生效 Token 解析器。
 */
export function registerSettingsApi(ctx, config, resolveToken) {
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
  if (webServer !== undefined && typeof webServer.register === 'function') {
    registerRoutes(ctx, webServer, config, resolveToken)
    return
  }
  // 启动竞态（#boot-race）：宿主并发拉起各 fiber，本插件 apply() 时 webServer
  // 可能尚未定义——web profile 冷启动可复现：路由静默缺失，设置页全部 404，
  // 客户端 catch 后显示「无法连接 MinerU 服务」。改为声明依赖等待：
  // webServer 就绪（或已就绪）后注册；headless profile 全程没有该服务，
  // 子 fiber 永不启动，维持原本的静默跳过语义。
  ctx.inject(['webServer'], () => {
    const server = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined
    if (server === undefined || typeof server.register !== 'function') return
    registerRoutes(ctx, server, config, resolveToken)
  })
}

/**
 * 在已就绪的 webServer 上注册设置页路由（registerSettingsApi 原函数体）。
 * @param {object} ctx - Cordis 上下文。
 * @param {object} webServer - 已就绪的 webServer 服务。
 * @param {object} config - 插件配置。
 * @param {() => Promise<string>} resolveToken - 当前生效 Token 解析器。
 */
function registerRoutes(ctx, webServer, config, resolveToken) {
  ctx.logger.info('mineru-reader: settings API ready (loopback only)')

  /** 凭据引用名。 */
  const apiKeyEnv = config.apiKeyEnv || 'MINERU_API_KEY'

  /**
   * 拿到凭据服务；没有时给调用方一个明确错误。
   * @returns {Promise<object>}
   */
  async function credentials() {
    const service = typeof ctx.get === 'function' ? ctx.get('credentials') : undefined
    if (service === undefined || typeof service.describe !== 'function') {
      throw Object.assign(new Error('DSH 凭据服务不可用'), { statusCode: 503, code: 'NO_CREDENTIALS' })
    }
    return service
  }

  /** 状态查询（不含值）。 */
  async function describe() {
    const service = await credentials()
    const info = await service.describe(apiKeyEnv)
    return { ref: apiKeyEnv, ...info }
  }

  /** 写入口的回环与同源闸门。 */
  function guard(req, res) {
    if (!isLoopbackHost(req.headers.host) || !isSameOrigin(req)) {
      sendJson(res, 403, { ok: false, error: '设置接口只接受回环地址的同源请求' })
      return false
    }
    return true
  }

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/api/mineru-reader/credential',
    resource: async (request) => {
      const host = request.headers.get('host')
      if (!isLoopbackHost(host) || !isSameOrigin({ headers: { host, origin: request.headers.get('origin') } })) {
        return Response.json({ ok: false, error: '设置接口只接受回环地址的同源请求' }, { status: 403 })
      }
      try {
        return Response.json(await describe())
      } catch (error) {
        return Response.json({ ok: false, error: messageOf(error) }, { status: error.statusCode ?? 500 })
      }
    }
  }))

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/api/mineru-reader/credential/save',
    handler: async (req, res) => {
      if (!guard(req, res)) return
      try {
        const body = await readJsonBody(req)
        const value = body === null || typeof body !== 'object' ? undefined : body.value
        if (typeof value !== 'string' || value.trim().length === 0) {
          sendJson(res, 400, { ok: false, error: 'Token 不能为空' })
          return
        }
        if (Buffer.byteLength(value, 'utf8') > MAX_TOKEN_BYTES) {
          sendJson(res, 400, { ok: false, error: 'Token 过长，请检查粘贴内容' })
          return
        }
        const service = await credentials()
        await service.set(apiKeyEnv, value.trim())
        ctx.logger.info(`mineru-reader: credential ${apiKeyEnv} saved from settings page`)
        sendJson(res, 200, { ok: true, ...(await describe()) })
      } catch (error) {
        sendJson(res, error.statusCode ?? 500, { ok: false, error: messageOf(error) })
      }
    }
  }))

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/api/mineru-reader/credential/clear',
    handler: async (req, res) => {
      if (!guard(req, res)) return
      try {
        const service = await credentials()
        await service.unset(apiKeyEnv)
        ctx.logger.info(`mineru-reader: credential ${apiKeyEnv} cleared from settings page`)
        sendJson(res, 200, { ok: true, ...(await describe()) })
      } catch (error) {
        sendJson(res, error.statusCode ?? 500, { ok: false, error: messageOf(error) })
      }
    }
  }))

  ctx.effect(() => webServer.register({
    kind: 'exact',
    path: '/api/mineru-reader/connection-test',
    handler: async (req, res) => {
      if (!guard(req, res)) return
      try {
        // 探测：查询一个不存在的任务 id。Token 无效 → A0202/A0211；
        // Token 有效 → 返回「找不到任务」类错误（-60012），说明鉴权通过、服务可达。
        const token = await resolveToken()
        const base = String(config.baseURL || 'https://mineru.net/api/v4').replace(/\/+$/, '')
        const response = await fetch(`${base}/extract/task/mineru-reader-probe`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15000)
        })
        let code
        let message
        try {
          const payload = await response.json()
          code = String(payload.code)
          message = payload.msg
        } catch {
          code = `HTTP_${response.status}`
        }
        if (code === 'A0202' || code === 'A0211') {
          sendJson(res, 200, { ok: false, reason: 'INVALID_TOKEN', detail: message ?? code })
          return
        }
        sendJson(res, 200, { ok: true, detail: message ?? code })
      } catch (error) {
        if (error instanceof MinerUError && error.code === 'NO_TOKEN') {
          sendJson(res, 200, { ok: false, reason: 'NO_TOKEN' })
          return
        }
        sendJson(res, 200, { ok: false, reason: 'UNREACHABLE', detail: messageOf(error) })
      }
    }
  }))
}

/**
 * 错误消息提取。
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}
