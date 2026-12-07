# dsh-mineru-reader

DSH（DeepSeek Harness）文档阅读插件：用 **MinerU 精准解析 API（v4）** 解析本地文档与远程 URL，让 Agent 按证据阅读。模型固定 `vlm`。用于替代 `dsh-pdf-mineru`。

## 功能

- `read_pdf`：读取本地文件（`file_path`，相对当前工作目录或绝对路径）或会话附件（`attachment_id`）
- `parse_image`：解析本地图片（`file_path` 或 `attachment_id`），把图中文字、表格、公式识别成 Markdown；只接受 png/jpg/jpeg/jp2/webp/gif/bmp
- `read_url`：读取远程 URL（MinerU 服务端下载；`refresh: true` 绕过缓存）

共用读取视图：

| view | 参数 | 说明 |
| --- | --- | --- |
| `overview`（默认） | — | 页数、块构成、目录预览 |
| `toc` | `offset` | 完整目录（含标题层级与块 ID） |
| `blocks` | `block_ids` 或 `from`/`to` | 按稳定块 ID 分段精读 |
| `pages` | `pages` | 按物理页码读取 |
| `search` | `query` | 字面检索（正文/表格/题注），`offset` 续读 |

- 块 ID 形如 `b0012`，每块标注物理页码；正文返回有字符预算（默认 24000），截断时给 `next_block_id` 续读。
- **LLM 阅读优化**：页眉/页脚/页码噪音块在 pages 与区间读取中默认过滤（返回 `noise_filtered` 计数，显式 `block_ids` 不过滤）；图片从结果包提取到缓存目录并给出真实绝对路径，多模态模型可用 `read_image` 查看原图；`<sub>`/`<sup>` 行内标签剥离。
- 内容寻址缓存（`$DSH_HOME/cache/mineru-reader/`）：同一「内容 sha256 + 解析参数」不重复上传解析；并发调用共享同一次解析。
- Token 走 DSH 凭据服务（引用名 `MINERU_API_KEY`），回退同名环境变量；每次调用重新解析，改密钥不用重启。
- 零运行时依赖（ZIP 解包用 `node:zlib` 自实现，只解 `full.md` 与 `content_list.json`）。

## 限制

- 仅对接 MinerU 精准解析 API v4（官方云）；不支持自部署 3.x/4.x（原插件的三 Provider 结构已裁剪）。
- 模型固定 `vlm`；解析参数（OCR/公式/表格/语言）在插件配置，不由工具参数切换。
- 来源 ≤200MB、≤200 页；支持 pdf / doc / docx / ppt / pptx / xls / xlsx / 常见图片 / html。
- 图片块只返回题注与路径，不做图片文字识别（文档内的插图如此）；整张图片文件交给 `parse_image` 时走同一套 vlm 解析，会识别其中文字。
- 同步等待解析（无后台任务）；大文档解析可能耗时数分钟。

## 安装

```sh
dsh plugin --profile web add link:/Users/wuhuidong/Documents/Workspace/dsh-mineru-reader
```

## 首次使用引导（新用户填 API Key）

三层引导，覆盖从安装到首次解析：

1. **启用引导**：Plugins 页面启用本插件后立即出现引导条，提示需要配置 API Token，一键跳到插件详情页。
2. **设置页**（Plugins → dsh-mineru-reader →「服务与凭据」）：
   - Token 状态灯：已配置/未配置、来源、掩码预览（永不显示完整值）
   - Token 输入框（password）+ 保存 / 清除，保存走 DSH 凭据服务（`~/.dsh/.credentials.yaml`，0600），下次调用即生效
   - **测试连接**：区分「Token 有效」「Token 无效/过期（A0202/A0211）」「服务不可达」
   - 设置接口只接受回环地址的同源请求（非回环 Host、跨源 Origin 一律 403）
3. **工具错误兜底**：未配置 Token 时 `read_pdf` / `read_url` 返回带完整步骤的 `NO_TOKEN` 结构化错误，模型会把指引转述给用户。

Token 获取：mineru.net → 登录 → API 管理 → 创建 Token。

## 开发

```sh
npm test        # node --test，35 个用例（zip/content/store/sources/mineru 客户端）
```

- `lib/mineru.js`：v4 API 客户端（URL 提交 / 批量上传 / 轮询 / 下载），fetch 可注入
- `lib/zip.js`：最小 ZIP 解包（stored/deflate，兼容数据描述符）
- `lib/content.js`：content_list → 块模型 / 目录 / 检索 / 分段阅读（纯函数）
- `lib/store.js`：内容寻址缓存
- `lib/sources.js`：来源扩展名分类（文档 / 图片 / 不支持），纯函数
- `lib/index.js`：cordis 插件与三个工具注册
- `lib/settings-api.js`：设置页回环 HTTP API（凭据读写 / 连接测试）
- `lib/client.js`：Web 客户端（设置卡片 + 启用引导，双语）

## 参考资料

- MinerU 官方 API 文档：<https://mineru.net/apiManage/docs>
- [docs/DETAIL.md](docs/DETAIL.md)：插件详情页文档

## License

MIT
