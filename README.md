# dsh-mineru-reader

自研 DeepSeek Harness (DSH) 插件：用 MinerU 解析 PDF/文档，供 Agent 按证据阅读。用于替代 `dsh-pdf-mineru`。

## 背景：为什么重写

原插件 `dsh-pdf-mineru@0.2.5` 在本机频繁加载失败，根因（2026-11-30 诊断）：

- 其存储锁（`ProcessLock.ensureProtocolFence`）把 `sha256(hostname)` 写入
  `~/.dsh/cache/pdf-mineru/.process.lock` 并在每次启动时严格校验；
- 本机未设置静态 HostName，macOS 使用 DHCP 下发的主机名，换网络即变化；
- hostname 一变，hash 不匹配 → 启动抛 `STORAGE_LOCKED: Legacy or foreign storage lock` →
  插件 fiber `failed`，页面上显示异常。

本插件将避免把存储协调绑定到易变的 hostname 上。

## 目标功能

- [ ] `read_pdf` 模型工具：目录、字面检索、分块/按页精读、分段续读
- [ ] MinerU Provider 对接（范围待定：官方云 v4 / 自部署）
- [ ] 内容寻址缓存（同一文档不重复解析）
- [ ] 后台解析任务（可选）
- [ ] Web 设置页（可选）

## 参考资料

- [docs/mineru-api-docs.pdf](docs/mineru-api-docs.pdf)：MinerU 官方 API 文档落盘
  （来源 <https://mineru.net/apiManage/docs>，2026-11-30 抓取，38 页）

## 开发环境

- DeepSeek Harness `>=0.2.2-rc.5 <0.3.0-0`
- Node.js `>=24.9.0`

安装（本地开发）：

```sh
dsh plugin --profile web add link:/Users/wuhuidong/Documents/Workspace/dsh-mineru-reader
```
