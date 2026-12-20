# 智能教研评课系统（开源分享版）

面向教研员的课堂录音转写与 AI 评课工作台：浏览器录音或上传逐字稿 → 云端语音转写 → 大模型按评价模板生成评课报告，支持模板版本、正式归档、教师成长档案、共享课例审批和管理员额度审计。

> 本仓库是可用于学习和二次开发的分享版，已移除原部署环境信息与真实业务数据。界面截图使用合成演示数据。

![工作台](docs/images/dashboard.png)

## 界面预览

| 课堂档案 | 评价模板 |
| --- | --- |
| ![课堂档案](docs/images/classroom.png) | ![评价模板](docs/images/templates.png) |

![管理控制台](docs/images/admin.png)

## 功能特性

- **三种课堂来源**：现场录音（5 秒分段、断网可恢复）、上传已有录音、上传或粘贴逐字稿（txt / md / docx / PDF）。
- **真实转写**：腾讯云语音识别；浏览器 webm 与长音频自动 FFmpeg 转码；扫描版 PDF 后台 OCR。
- **AI 评课**：兼容 Chat Completions 的大模型，按评价模板维度与权重生成报告，引用原文证据，支持人工修订留痕。
- **教研管理**：课堂档案、教研资源按学科共享、教师成长档案、共享课例审批。
- **管理控制台**：独立账号、学科与额度、用量审计、录音转码状态。
- **安全边界**：HttpOnly SameSite Cookie、同源校验、zod 严格校验、外部调用默认关闭、私有文件不公开。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 前端 | Vue 3 + TypeScript + Vite + Vue Router |
| 后端 | NestJS 11 + Express（模块化单体） |
| 数据 | 本地 SQLite（默认）/ MySQL 8（可选） |
| 测试 | Node.js 内置测试运行器 + Playwright |
| 可选工具 | FFmpeg（音频转码）、Tesseract + Poppler（扫描 PDF OCR） |

## 环境要求

- Node.js ≥ 22.19（本项目在 22.19.0 上开发）
- npm ≥ 10
- 可选：FFmpeg（完整音频版）、Tesseract 与 `pdftoppm`
- 首次安装依赖需要联网，`npm ci` 会按 `package-lock.json` 安装

## 快速开始

```powershell
# 1. 克隆
git clone https://github.com/ErnestWantHappy/zhinengpingke-share.git
cd zhinengpingke-share

# 2. 安装依赖
npm ci

# 3. 配置环境变量
Copy-Item .env.example .env
# 可先不填任何 Key 直接启动体验

# 4. 启动
npm run dev
```

打开 <http://127.0.0.1:5173>。

首次启动会在终端打印管理员 `admin` 的一次性初始口令（也可在 `.env` 设置 `BOOTSTRAP_PASSWORD`）。登录后必须先改密码，再到“管理控制台”创建教研员账号。

> API 默认监听 `127.0.0.1:3100`，前端开发服务器为 `127.0.0.1:5173`。同一数据目录只能启动一个进程。

## 配置 `.env`

复制 `.env.example` 为 `.env` 后按需填写：

| 变量 | 何时需要 | 说明 |
| --- | --- | --- |
| `HOST` / `PORT` | 否 | API 监听地址与端口，默认 `127.0.0.1:3100` |
| `DATABASE_URL` | 否 | 留空使用本地 SQLite；填 MySQL 时库名必须是 `teaching_review` 或 `teaching_review_test` |
| `DATA_DIR` | 否 | 业务数据目录，默认项目根目录 `.data/` |
| `BOOTSTRAP_USER` / `BOOTSTRAP_PASSWORD` | 否 | 首个管理员账号与初始口令；不填口令则启动时随机生成并只打印一次 |
| `APP_ORIGINS` | 否 | 允许的前端来源，默认本机开发地址 |
| `COOKIE_SECURE` | 否 | 本地 HTTP 保持 `false`；HTTPS 部署改为 `true` |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | AI 评课 | 兼容 Chat Completions 的模型服务 |
| `TENCENT_SECRET_ID` / `TENCENT_SECRET_KEY` / `TENCENT_APP_ID` | 语音转写 | 腾讯云语音识别凭证 |
| `EXTERNAL_CALLS_ENABLED` | 否 | 默认 `false`，阻止一切外部请求；准备好后改为 `true` |
| `FFMPEG_PATH` | 浏览器录音 | 完整音频版 FFmpeg 可执行文件路径 |
| `TESSERACT_PATH` / `PDFTOPPM_PATH` | 扫描 PDF OCR | Windows 填可执行文件完整路径 |

## 申请 API Key

### 大模型（AI 评课）

任选一家兼容 Chat Completions 的服务，例如 [DeepSeek](https://platform.deepseek.com/api_keys)：

```dotenv
LLM_BASE_URL=https://api.deepseek.com
LLM_API_KEY=你的Key
LLM_MODEL=deepseek-chat
```

`LLM_BASE_URL` 不要带 `/chat/completions`，后端会自动拼接；模型名以服务商控制台为准。

### 语音转写（腾讯云 ASR）

1. 开通 [腾讯云语音识别](https://console.cloud.tencent.com/asr)。
2. 在 [API 密钥管理](https://console.cloud.tencent.com/cam/capi) 获取 `SecretId` 与 `SecretKey`。
3. 在账号信息中找到 `AppId`，填入 `.env`：

```dotenv
TENCENT_SECRET_ID=你的SecretId
TENCENT_SECRET_KEY=你的SecretKey
TENCENT_APP_ID=你的AppId
EXTERNAL_CALLS_ENABLED=true
```

改完重启 `npm run dev`。课堂页面还需单独确认“外部处理授权”才会真正外发。

### IMA 知识库（可选）

IMA 使用个人官方凭证，在网页“IMA 知识库”中填写，不走 `.env`；普通模型 Key 不能替代 IMA 授权。

## 常用命令

```powershell
npm run dev        # 同时启动 API 和前端
npm run check      # 类型检查 + Lint + 构建 + API 单测
npm test           # 仅 API 单测
npm run test:e2e   # Playwright 端到端（先 npx playwright install chromium webkit）
```

## 目录结构

```text
apps/
  api/          NestJS 后端（src 源码、test 单测）
  web/          Vue 3 前端（src 源码）
deploy/         systemd / Nginx / MySQL 迁移与发布脚本（默认只打印计划）
docs/           架构、需求、部署、API Key 说明与 ADR
scripts/        备份恢复、音频转码校验、MySQL 校验脚本
tests/          Playwright 端到端用例
.env.example    环境变量模板
```

## 常见问题

**首次登录密码在哪？**
启动终端会打印“一次性初始口令”，只显示一次；也可在 `.env` 设置 `BOOTSTRAP_PASSWORD` 后重启。

**提示外部调用被阻止？**
默认 `EXTERNAL_CALLS_ENABLED=false`。确认已获单位授权后改为 `true` 并重启，再在课堂页确认授权。

**录音无法转写 / 浏览器录音是 webm？**
需要完整音频版 FFmpeg，并在 `.env` 填写 `FFMPEG_PATH`；纯 PCM WAV 可直接识别。

**端口被占用？**
修改 `.env` 的 `PORT`，或先结束旧的 `npm run dev`。

**扫描版 PDF 没有文字？**
安装 Tesseract 与 Poppler，填写 `TESSERACT_PATH`、`PDFTOPPM_PATH` 后重启。

## 安全与隐私

- 不要提交 `.env`、`.data/` 与备份目录，仓库已通过 `.gitignore` 排除。
- 本地默认 SQLite 隔离模式，不会连接本机已有 MySQL 业务库。
- 课堂录音、逐字稿与报告属于个人资料，公开部署前请自行评估合规要求。
- 外部模型与语音服务会接收到你确认授权的课堂内容，请先取得单位与教师同意。

## License

[MIT](LICENSE) © 2026 ErnestWantHappy
