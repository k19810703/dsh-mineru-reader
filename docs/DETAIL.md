# MinerU 文档阅读（dsh-mineru-reader）

用 MinerU 精准解析 API（v4）解析文档，让 Agent 按证据阅读。模型版本固定 `vlm`。

## 工具

| 工具 | 用途 |
| --- | --- |
| `read_pdf` | 读取本地文件（`file_path`，相对当前工作目录或绝对路径）或会话附件（`attachment_id`） |
| `parse_image` | 解析本地图片（`file_path` 或 `attachment_id`），把图中文字、表格、公式识别成 Markdown；仅接受 png/jpg/jpeg/jp2/webp/gif/bmp |
| `read_url` | 读取远程 URL（MinerU 服务端下载，需带正确扩展名；`refresh: true` 绕过缓存） |

三个工具共用同一套读取视图：

- `view: "overview"`（默认）：页数、块构成、目录预览
- `view: "toc"`：完整目录（`offset` 续读）
- `view: "blocks"`：`block_ids` 或 `from`/`to` 区间按块精读
- `view: "pages"`：`pages` 页码数组按页读取
- `view: "search"`：`query` 字面检索（命中正文 / 表格 / 题注）

块 ID 形如 `b0012`，每块标注物理页码；正文返回有字符预算（默认 24000），截断时返回 `next_block_id` 续读。

## 首次配置（API Key）

打开 **Plugins / 插件 → dsh-mineru-reader**，在「服务与凭据」卡片中：

1. 到 [mineru.net](https://mineru.net) 登录 → API 管理 → 创建 Token（`sk-` 开头）。
2. 粘贴到 Token 输入框，点 **保存**。Token 由 DSH 凭据服务保管（不写入插件配置），下次调用即生效。
3. 点 **测试连接** 确认 Token 有效。

界面只显示 Token 的掩码预览与配置状态，永不显示完整值；也可随时**清除**已保存的 Token（环境变量回退随之生效）。设置接口仅接受回环地址的同源请求。

## 限制

- 仅对接 MinerU 精准解析 API v4（官方云 `https://mineru.net/api/v4`）。
- 来源 ≤200MB、≤200 页；支持 pdf / doc / docx / ppt / pptx / xls / xlsx / 常见图片 / html。
- 国外 URL（github、aws 等）可能因网络限制下载超时。
- 图片提取到缓存目录并给出真实路径（可用 read_image 查看原图）；题注文字可检索。
- 页眉/页脚/页码块在按页与区间读取中默认过滤（`noise_filtered` 计数提示），显式 block_ids 读取不过滤。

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
