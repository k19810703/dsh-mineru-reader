# MinerU 文档阅读（dsh-mineru-reader）

用 MinerU 精准解析 API（v4）解析文档，让 Agent 按证据阅读。模型版本固定 `vlm`。

## 工具

| 工具 | 用途 |
| --- | --- |
| `read_pdf` | 读取本地文件（`file_path`，相对当前工作目录或绝对路径）或会话附件（`attachment_id`） |
| `read_url` | 读取远程 URL（MinerU 服务端下载，需带正确扩展名；`refresh: true` 绕过缓存） |

两个工具共用同一套读取视图：

- `view: "overview"`（默认）：页数、块构成、目录预览
- `view: "toc"`：完整目录（`offset` 续读）
- `view: "blocks"`：`block_ids` 或 `from`/`to` 区间按块精读
- `view: "pages"`：`pages` 页码数组按页读取
- `view: "search"`：`query` 字面检索（命中正文 / 表格 / 题注）

块 ID 形如 `b0012`，每块标注物理页码；正文返回有字符预算（默认 24000），截断时返回 `next_block_id` 续读。

## 限制

- 仅对接 MinerU 精准解析 API v4（官方云 `https://mineru.net/api/v4`）。
- 来源 ≤200MB、≤200 页；支持 pdf / doc / docx / ppt / pptx / xls / xlsx / 常见图片 / html。
- 国外 URL（github、aws 等）可能因网络限制下载超时。
- 图片块只返回题注与路径，不做图片文字识别。

## 配置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `baseURL` | `https://mineru.net/api/v4` | API 基地址 |
| `apiKeyEnv` | `MINERU_API_KEY` | Token 的凭据引用名（DSH 凭据优先，回退同名环境变量） |
| `language` | `ch` | 文档语言（影响 OCR） |
| `enableFormula` / `enableTable` | `true` | 公式 / 表格识别 |
| `isOcr` | `false` | 强制 OCR（扫描件） |
| `pollTimeoutMs` | `600000` | 解析等待上限 |
| `maxCharsPerCall` | `24000` | 单次阅读正文字符预算 |

Token 获取：mineru.net → API 管理 → 创建 Token；在 DSH 设置中保存到凭据 `MINERU_API_KEY`，或导出同名环境变量。

解析结果按「内容 sha256 + 解析参数」缓存于 `$DSH_HOME/cache/mineru-reader/`，同一文档不重复上传解析；修改解析配置会产生新的缓存身份。
