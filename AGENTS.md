# AGENTS.md

本仓库的开发与维护注意事项。动代码前先读完本文。

## 项目定位

DSH（DeepSeek Harness）插件 `dsh-mineru-reader`：用 **MinerU 精准解析 API v4**（模型固定 `vlm`）解析本地文件 / 会话附件 / 远程 URL，供 Agent 按证据阅读。**替代 `dsh-pdf-mineru`**（该插件因存储锁绑定 DHCP 主机名在本机反复加载失败，已被移除）。

范围裁剪是刻意决定，不要"补全"：

- 仅 v4 官方云，不做自部署 Provider
- 模型固定 vlm；解析参数（OCR/公式/表格/语言）在插件 Config，不经工具参数切换
- 同步等待解析，无后台任务（async_parse）
- 无本地原页渲染核对

## 架构与不变量

| 文件 | 职责 | 不变量 |
|---|---|---|
| `lib/mineru.js` | v4 API 客户端（URL 提交 / 批量上传 / 轮询 / 下载） | fetch 可注入；模型固定 vlm；轮询必须尊重 `signal` |
| `lib/zip.js` | 最小 ZIP 解包 | **零依赖**（node:zlib）；中央目录尺寸是权威值（兼容数据描述符）；只解 full.md / content_list.json / images |
| `lib/content.js` | content_list → 块模型 / 目录 / 检索 / 分段阅读 | 纯函数，可脱离 DSH 单测；**输出必须是纯 Markdown**（见下） |
| `lib/store.js` | 内容寻址缓存 | 身份 = sha256(来源 + 解析参数)；`doc.json` 最后写（完整性标记）；**绝不绑定 hostname**（原插件死因） |
| `lib/sources.js` | 来源扩展名分类 | 纯函数；`classifyPath` → `image` / `document` / `undefined`，是唯一扩展名白名单（`read_pdf` 收 any，`parse_image` 只收 image） |
| `lib/index.js` | cordis 插件 + 三个工具 + 视图逻辑 | 失败返回结构化错误对象（`{ok:false, error, code}`），不抛异常中断对话；三个工具共用 `ensureDocument`/`applyView`，只差来源与扩展名校验 |
| `lib/settings-api.js` | 设置页回环 HTTP API | 见"安全"节 |
| `lib/client.js` | Web 设置卡片 + 启用引导 | ModuleLoader 格式（`window.__ModuleLoader__.load`）；React 来自浏览器模块表，**不要引入 React 依赖** |

### Markdown 输出规则（用户明确要求"始终以 md 格式输出"）

- 标题 → `#` 层级；表格 → 管道表（`htmlTableToMarkdown`）；公式 → `$$LaTeX$$` 原样
- 块定位用 `<!-- b0012 · p3 -->` HTML 注释（渲染不可见，模型可续读）
- `toMarkdownText` 后处理：HTML 表格转管道表、剥 `<sub>`/`<sup>`（blocks/pages/markdown 三个视图都要过）
- 噪音块（`header`/`footer`/`page_number`）在 pages 与 from/to 区间默认过滤（显式 `block_ids` 不过滤），返回 `noise_filtered` 且渲染文本附提示
- 图片：从 zip 提取到 `<缓存>/images/`，块上记录**真实绝对路径**（`block.image`），格式 `> [图] 题注（路径）`；旧缓存无 `image` 字段时标注"图片未提取"

### 安全不变量

- **Token 永不落入**：插件配置、会话日志、模型上下文、UI 显示。只存 DSH 凭据服务（引用名 `MINERU_API_KEY`），每次调用重新解析（改密钥免重启）
- 设置 API（`/api/mineru-reader/*`）**必须**校验：回环 Host（localhost/127.x/[::1]）+ 同源 Origin，否则 403——包括 GET
- "测试连接"用探测法：GET `/extract/task/<probe>`，A0202/A0211 = Token 无效，其他错误 = 鉴权通过

## 开发流程

```sh
npm test                # node --test，35 个用例，全绿才能提交
node --check lib/*.js   # 语法
```

- 改完代码让宿主生效：`plugin_manager` 先 `set_plugin enabled:false` 再 `enabled:true`（**无需重启 dsh web**）；package.json 结构性变更（exports/client 声明等）才需要 remove_bundle + install_bundle（本次新增 `exports["./sources"]` 属结构性变更）
- 安装：`dsh plugin --profile web add link:/Users/wuhuidong/Documents/Workspace/dsh-mineru-reader`

### 端到端验证（改阅读逻辑后要做）

用后台子代理调用真实工具验证（缓存文档秒回，新文档耐心等解析）：

1. `read_pdf` test/ 下的冒烟 PDF（`mineru-smoke.pdf` / `mineru-image-test.pdf`）overview + blocks
2. `read_url` 缓存的 unpkg 测试 PDF（`https://unpkg.com/pdf-parse@1.1.1/test/data/05-versions-space.pdf`）
3. 检查点：管道表、定位注释、噪音过滤提示、缓存命中标注

**测试凭据写入时**（save/clear 往返）：先从 `~/.dsh/.credentials.yaml` 备份原值，测完恢复并核对——绝不能弄丢用户的真实 Token。

## 发布与远端

- **双远端**：`origin` = Gitee（主仓），`github` = GitHub 镜像（HTTPS + gh 凭据；SSH 22 在本机网络不通）。**发版两边都推**：`git push origin main && git push github main`
- 到 GitHub 的网络时好时坏，失败就重试几次
- 版本号在 `package.json`；`icon.svg` 是插件图标，`icon-180.png` 是市场卡片位图（awesome 列表不收 SVG），改图标两边都要更新
- awesome-dsh-plugin 收录 PR：[#19937](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/19937)（条目 `data/plugins/k19810703__dsh-mineru-reader.yml`，category: docs）。注意：
  - 列表 README 由脚本生成，**只改 yml 条目文件**，投稿规范见 `~/Documents/Workspace/awesome-dsh-plugin-contributing.md`
  - 描述必须与代码一致（评审会逐句核对），改功能要同步改条目描述
  - 若发 npm：`repository` 字段必须指向收录的 GitHub 仓库；peer 范围注意预发布分支问题（规范里有说明）

## 常见坑

- `node --test` 会把 `test/` 目录下**所有** js 当测试文件跑——测试辅助代码放 `testkit/`
- schemastery 的 `text_level` 可能是字符串（`"2"`），用 `Number()` 归一
- MinerU 批量结果接口在等待期可能返回空的 `extract_result` 数组，轮询要容忍
- MinerU 原生 full.md 的表格是内嵌 HTML——这不是 bug，`toMarkdownText` 负责转换
- 相对路径按会话工作目录解析（`ctx.workingDirectory.ensure(exec.agent)`），不要用 `process.cwd()`
