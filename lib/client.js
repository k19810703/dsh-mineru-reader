/**
 * dsh-mineru-reader Web 客户端：Plugins 页面里的设置卡片 + 启用引导。
 *
 * - `plugins.bundle.config`（key = dsh-mineru-reader）：bundle 详情页的
 *   凭据管理卡片——状态、Token 输入（password）、保存/清除、测试连接。
 * - `plugins.bundle.activation`（key = dsh-mineru-reader）：启用后引导用户
 *   去填 API Token。
 *
 * 凭据值只回传给 Host 的 /api/mineru-reader/* 回环接口（credentials.set），
 * 界面本身只显示 describe() 的状态与掩码，永不回显完整值。
 *
 * @module dsh-mineru-reader/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-mineru-reader',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const PKG = 'dsh-mineru-reader'
    const API_BASE = '/api/mineru-reader'

    /** 双语文案（zh/en）。 */
    const T = {
      sectionTitle: { zh: '服务与凭据', en: 'Service and credentials' },
      statusTitle: { zh: 'API Token', en: 'API token' },
      configured: { zh: '已配置', en: 'configured' },
      notConfigured: { zh: '未配置', en: 'not configured' },
      storedSource: { zh: 'DSH 凭据', en: 'DSH credentials' },
      envSource: { zh: '环境变量', en: 'environment variable' },
      unknownSource: { zh: '未知来源', en: 'unknown source' },
      inputPlaceholder: { zh: '粘贴 mineru.net 的 API Token（sk-…）', en: 'Paste the mineru.net API token (sk-…)' },
      save: { zh: '保存', en: 'Save' },
      clear: { zh: '清除', en: 'Clear' },
      test: { zh: '测试连接', en: 'Test connection' },
      saving: { zh: '保存中…', en: 'Saving…' },
      testing: { zh: '测试中…', en: 'Testing…' },
      saved: { zh: '已保存 ✓（下次调用即生效）', en: 'Saved ✓ (effective on the next call)' },
      cleared: { zh: '已清除保存的 Token ✓', en: 'Stored token cleared ✓' },
      testOk: { zh: '连接正常，Token 有效 ✓', en: 'Reachable, token accepted ✓' },
      testNoToken: { zh: '尚未配置 Token', en: 'No token configured' },
      testInvalid: { zh: 'Token 无效或已过期，请到 mineru.net 更换', en: 'Token invalid or expired; replace it on mineru.net' },
      testUnreachable: { zh: '无法连接 MinerU 服务', en: 'Cannot reach the MinerU service' },
      guide: {
        zh: 'Token 获取：mineru.net → 登录 → API 管理 → 创建 Token。保存后由 DSH 凭据服务保管（不会写入插件配置），模型固定 vlm，解析参数在插件配置里调整。',
        en: 'Get a token at mineru.net → sign in → API management → create token. It is stored by the DSH credential service (never in plugin config). The model is fixed to vlm; parsing options live in the plugin config.'
      },
      activationTitle: { zh: 'MinerU 文档阅读已启用', en: 'MinerU document reader enabled' },
      activationBody: {
        zh: '使用前需要先配置 MinerU API Token（mineru.net → API 管理 → 创建）。',
        en: 'Configure the MinerU API token before use (mineru.net → API management → create).'
      },
      activationOpen: { zh: '去配置', en: 'Configure' },
      activationDismiss: { zh: '知道了', en: 'Got it' },
      loadFailed: { zh: '状态读取失败', en: 'Failed to load status' }
    }

    /**
     * @param {object} ctx - 客户端上下文。
     * @param {{zh: string, en: string}} text - 双语文案。
     * @returns {string} 当前语言文案。
     */
    function tr(ctx, text) {
      if (ctx !== undefined && ctx.locale !== undefined && typeof ctx.locale.resolveText === 'function') {
        return ctx.locale.resolveText(text)
      }
      return text.zh
    }

    /** 卡片局部样式（组件内渲染，卸载即移除）。 */
    const STYLE = `
.mineru-reader-settings{border:1px solid var(--dsw-alias-settings-card-stroke,#e2e2e2);border-radius:12px;background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1,#fff));padding:16px;margin:12px 0;font-size:14px;color:var(--dsw-alias-label-primary,#222)}
.mineru-reader-settings h3{margin:0 0 4px;font-size:15px}
.mineru-reader-settings .mnr-sub{color:var(--dsw-alias-label-secondary,#666);font-size:13px;margin:0 0 12px}
.mineru-reader-status{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.mnr-dot{width:8px;height:8px;border-radius:50%;flex:none}
.mnr-dot.on{background:var(--dsw-alias-state-success-primary,#2da44e)}
.mnr-dot.off{background:var(--dsw-alias-state-warn-primary,#bf8700)}
.mnr-badge{font-size:12px;color:var(--dsw-alias-label-tertiary,#888)}
.mnr-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.mnr-input{flex:1;min-width:220px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l,#ccc);border-radius:8px;background:var(--dsw-alias-bg-base,#fff);color:inherit;font-size:13px}
.mnr-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary,#1f6feb);box-shadow:0 0 0 var(--dsw-focus-ring-width,2px) var(--dsw-focus-ring-color,rgba(31,111,235,.25))}
.mnr-btn{padding:7px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-l,#ccc);background:var(--dsw-alias-interactive-bg-hover,#f5f5f5);color:var(--dsw-alias-label-primary,#222);cursor:pointer;font-size:13px}
.mnr-btn:hover{background:var(--dsw-alias-interactive-bg-active,#ececec)}
.mnr-btn:disabled{opacity:.5;cursor:default}
.mnr-btn.primary{background:var(--dsw-alias-label-primary-foreground,#1f6feb);border-color:transparent;color:#fff}
.mnr-btn.primary:hover{filter:brightness(1.08)}
.mnr-msg{margin:10px 0 0;font-size:13px}
.mnr-msg.ok{color:var(--dsw-alias-state-success-primary,#1a7f37)}
.mnr-msg.err{color:var(--dsw-alias-state-error-primary,#cf222e)}
.mnr-guide{margin:14px 0 0;padding-top:12px;border-top:1px dashed var(--dsw-alias-border-l,#e5e5e5);color:var(--dsw-alias-label-secondary,#666);font-size:12.5px;line-height:1.7}
.mnr-guide a{color:var(--dsw-alias-brand-primary,#1f6feb)}
.mineru-reader-activation{display:flex;align-items:center;gap:12px;justify-content:space-between;flex-wrap:wrap;border:1px solid var(--dsw-alias-settings-card-stroke,#e2e2e2);border-radius:12px;background:var(--dsw-alias-settings-card-fill,#fff);padding:12px 16px;margin:10px 0;font-size:13px;color:var(--dsw-alias-label-primary,#222)}
.mineru-reader-activation strong{display:block;margin-bottom:2px}
.mineru-reader-activation span{color:var(--dsw-alias-label-secondary,#666)}
`

    /**
     * 调用设置 API。
     * @param {string} path - 相对路径。
     * @param {object} [init] - fetch 选项。
     * @returns {Promise<{status: number, body: object}>}
     */
    async function api(path, init) {
      const response = await fetch(API_BASE + path, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) }
      })
      let body = {}
      try {
        body = await response.json()
      } catch {
        /* 非 JSON 错误页 */
      }
      return { status: response.status, body }
    }

    /**
     * bundle 详情页的设置卡片。
     * @param {object} props - 插槽 props（含 ctx）。
     */
    function SettingsCard(props) {
      const ctx = props.ctx
      const [status, setStatus] = useState(undefined)
      const [token, setToken] = useState('')
      const [busy, setBusy] = useState('')
      const [message, setMessage] = useState(undefined)
      const [testResult, setTestResult] = useState(undefined)

      const loadStatus = useCallback(async () => {
        try {
          const { body } = await api('/credential')
          setStatus(body)
        } catch {
          setStatus(undefined)
        }
      }, [])

      useEffect(() => { void loadStatus() }, [loadStatus])

      const save = async () => {
        if (token.trim().length === 0) return
        setBusy('save')
        setMessage(undefined)
        try {
          const { status, body } = await api('/credential/save', { method: 'POST', body: JSON.stringify({ value: token.trim() }) })
          if (status === 200 && body.ok) {
            setToken('')
            setMessage({ ok: true, text: tr(ctx, T.saved) })
            setStatus({ ...body })
          } else {
            setMessage({ ok: false, text: body.error ?? tr(ctx, T.loadFailed) })
          }
        } catch (error) {
          setMessage({ ok: false, text: String(error) })
        } finally {
          setBusy('')
        }
      }

      const clear = async () => {
        setBusy('clear')
        setMessage(undefined)
        try {
          const { status, body } = await api('/credential/clear', { method: 'POST', body: '{}' })
          if (status === 200 && body.ok) {
            setMessage({ ok: true, text: tr(ctx, T.cleared) })
            setStatus({ ...body })
          } else {
            setMessage({ ok: false, text: body.error ?? tr(ctx, T.loadFailed) })
          }
        } catch (error) {
          setMessage({ ok: false, text: String(error) })
        } finally {
          setBusy('')
        }
      }

      const test = async () => {
        setBusy('test')
        setTestResult(undefined)
        try {
          const { body } = await api('/connection-test', { method: 'POST', body: '{}' })
          if (body.ok) setTestResult({ ok: true, text: tr(ctx, T.testOk) })
          else if (body.reason === 'NO_TOKEN') setTestResult({ ok: false, text: tr(ctx, T.testNoToken) })
          else if (body.reason === 'INVALID_TOKEN') setTestResult({ ok: false, text: tr(ctx, T.testInvalid) })
          else setTestResult({ ok: false, text: `${tr(ctx, T.testUnreachable)}${body.detail ? `：${body.detail}` : ''}` })
        } catch (error) {
          setTestResult({ ok: false, text: `${tr(ctx, T.testUnreachable)}：${String(error)}` })
        } finally {
          setBusy('')
        }
      }

      const configured = status?.configured === true
      const sourceLabel = status?.source === 'stored' ? tr(ctx, T.storedSource)
        : status?.source === 'env' ? tr(ctx, T.envSource)
        : tr(ctx, T.unknownSource)

      return h('section', { className: 'mineru-reader-settings' },
        h('style', null, STYLE),
        h('h3', null, tr(ctx, T.sectionTitle)),
        h('p', { className: 'mnr-sub' }, tr(ctx, T.statusTitle)),
        status === undefined
          ? h('div', { className: 'mnr-msg err' }, tr(ctx, T.loadFailed))
          : h('div', { className: 'mineru-reader-status' },
              h('span', { className: `mnr-dot ${configured ? 'on' : 'off'}` }),
              h('strong', null, configured ? tr(ctx, T.configured) : tr(ctx, T.notConfigured)),
              configured ? h('span', { className: 'mnr-badge' }, `${sourceLabel}${status.masked ? ` · ${status.masked}` : ''}`) : null),
        h('div', { className: 'mnr-row' },
          h('input', {
            className: 'mnr-input',
            type: 'password',
            autoComplete: 'off',
            spellCheck: false,
            placeholder: tr(ctx, T.inputPlaceholder),
            value: token,
            onChange: (event) => setToken(event.target.value),
            onKeyDown: (event) => { if (event.key === 'Enter') void save() }
          }),
          h('button', { className: 'mnr-btn primary', disabled: busy !== '' || token.trim().length === 0, onClick: () => void save() },
            busy === 'save' ? tr(ctx, T.saving) : tr(ctx, T.save)),
          configured ? h('button', { className: 'mnr-btn', disabled: busy !== '', onClick: () => void clear() }, tr(ctx, T.clear)) : null,
          h('button', { className: 'mnr-btn', disabled: busy !== '', onClick: () => void test() },
            busy === 'test' ? tr(ctx, T.testing) : tr(ctx, T.test))),
        message !== undefined ? h('div', { className: `mnr-msg ${message.ok ? 'ok' : 'err'}` }, message.text) : null,
        testResult !== undefined ? h('div', { className: `mnr-msg ${testResult.ok ? 'ok' : 'err'}` }, testResult.text) : null,
        h('p', { className: 'mnr-guide' },
          tr(ctx, T.guide),
          ' (',
          h('a', { href: 'https://mineru.net/apiManage', target: '_blank', rel: 'noreferrer' }, 'mineru.net'),
          ')'))
    }

    /**
     * 启用 bundle 后的引导条。
     * @param {object} props - PluginActivationOwnerProps（含 ctx）。
     */
    function ActivationGuide(props) {
      const ctx = props.ctx
      return h('div', { className: 'mineru-reader-activation' },
        h('style', null, STYLE),
        h('div', null,
          h('strong', null, tr(ctx, T.activationTitle)),
          h('span', null, tr(ctx, T.activationBody))),
        h('div', { className: 'mnr-row' },
          h('button', { className: 'mnr-btn primary', onClick: props.onOpenDetails }, tr(ctx, T.activationOpen)),
          h('button', { className: 'mnr-btn', onClick: props.onDismiss }, tr(ctx, T.activationDismiss))))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          id: 'mineru-reader-bundle-config',
          key: PKG,
          order: 10
        }, (ownerProps = {}) => (ownerProps.view === 'summary' ? null : h(SettingsCard, { ...ownerProps, ctx }))))
        ctx.slots.inject('plugins.bundle.activation', () => ctx.slots.register({
          name: 'plugins.bundle.activation',
          id: 'mineru-reader-activation',
          key: PKG,
          order: 10
        }, (ownerProps = {}) => h(ActivationGuide, { ...ownerProps, ctx })))
      }
    }
  }
})
