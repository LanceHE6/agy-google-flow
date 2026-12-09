# Google Flow Studio (Antigravity Plugin)

在 Antigravity 侧边栏与对话中直接驱动 Google Flow（`https://flow.google.com`），基于无头 Linux Playwright MCP 服务实现实时账号与剩余积分查询、Cookie 导入/检测、Nano Banana 图片生成、Omni/Veo 视频生成、任务队列管理与本地素材库预览。

## 目录结构

```text
google-flow/
├── plugin.json                  # Antigravity 插件元数据与快捷提示词
├── mcp_config.json              # stdio MCP 配置 (--data-dir=${PLUGIN_DATA})
├── package.json                 # ESM 工程配置、UI 构建与 node --test 测试脚本
├── rules/AGENTS.md              # 工作区交互规则与安全边界
├── skills/google-flow/SKILL.md  # Agent 工作流与工具调用规范
├── assets/logo.svg              # 插件图标
├── server/
│   ├── index.mjs                # MCP Server 入口 (24 个工具 + ui://google-flow/studio.html)
│   ├── store.mjs                # FlowStore: state.json 持久化、模型能力表、任务队列与媒体读写
│   ├── browser.mjs              # FlowBrowserManager: 无头 Chromium、代理、Cookie、RPC、reCAPTCHA 预检
│   ├── flow-driver.mjs          # Classic Composer 自动化 (图片 / 视频 / 首尾帧 / 参考素材)
│   └── job-runner.mjs           # FIFO 串行任务执行器与积分/进度同步
├── ui/
│   ├── src/                     # React + TypeScript + Tailwind v4 工作台源码
│   ├── build.mjs                # Tailwind v4 + esbuild 单文件打包脚本
│   └── dist/studio.html         # 打包后的 MCP App UI 产物
└── tests/                       # 单元测试、MCP 协议集成测试与 UI 无头渲染测试
```

## 核心功能与暴露工具

- **账号、积分与模型查询**：`flow_get_account_status`、`flow_list_models`、`browser_check_auth`
- **无头队列生成与控制**：`flow_generate`（支持 `wait` / `waitTimeoutMs`）、`flow_get_job`、`flow_cancel_job`
- **Cookie 会话管理（适配无头 Linux）**：侧边栏支持导入 `Cookie-Editor` JSON、HTTP `Cookie:` 请求头或 `cookies.txt`（`browser_import_cookies` / `browser_clear_auth`），并复用 `${PLUGIN_DATA}/chrome-profile/` 持久化登录态。绝不绕过任何登录页、2FA 或 CAPTCHA。
- **独立应用级侧边栏工作台**：包含账号与积分状态栏、自适应新模型参数面板（支持 Nano Banana 3 `1K/2K`、思考深度、14 种图片画幅、视频首尾帧/参考素材、`Omni 1.2 Flash` 分辨率与 3–15s 时长滑块、`Veo 3.1 - Lite` 精简参数）、实时任务队列与进度条、CSP 安全的本地素材库预览与下载。

## 无头 Linux 环境与代理配置

插件默认通过 `playwright-core` 以 `--headless=new` 启动 Chromium，无需 `DISPLAY` / `WAYLAND_DISPLAY`。

Google Flow 在项目页（`/project/<id>`）会加载 `www.google.com/recaptcha/enterprise.js`。若当前环境无法直连 Google，请在侧边栏「设置 -> Proxy Server」填入代理地址，或为进程配置环境变量（优先顺序如下）：

1. 侧边栏设置项 `settings.proxyServer`
2. `GOOGLE_FLOW_PROXY`
3. `HTTPS_PROXY` / `https_proxy`
4. `HTTP_PROXY` / `http_proxy`
5. `ALL_PROXY` / `all_proxy`

示例（本地常见代理端口，按需替换为你的可用代理）：

```bash
export GOOGLE_FLOW_PROXY="http://127.0.0.1:7890"
```

## 安装与版本更新（GitHub 仓库方式）

推荐通过 GitHub 仓库克隆安装，后续可在插件「偏好设置 -> 版本与更新」中手动点击「检查更新」并一键快进拉取（用户登录态、设置与作品保存在独立的 `~/.gemini/antigravity/plugin_data/google-flow/`，更新不会覆盖个人数据）：

```bash
# 1. 克隆到 Antigravity 插件目录
git clone https://github.com/LanceHE6/agy-google-flow.git ~/.gemini/config/plugins/google-flow

# 2. 安装运行时依赖（仓库已包含预编译 ui/dist/studio.html）
cd ~/.gemini/config/plugins/google-flow && npm install --omit=dev
```

后续发版时只需递增 `plugin.json` 与 `package.json` 的 `version`（可同步创建 GitHub Release），客户端即可在偏好设置中点击「检查更新」→「立即拉取更新」，或手动执行 `git pull --ff-only && npm install --omit=dev`，随后刷新 MCP 服务或重启 Antigravity 生效。

## 常用开发与验证命令

```bash
# 重新打包侧边栏单文件 UI (ui/dist/studio.html)
npm run build:ui

# 运行完整测试套件 (store / browser-protocol / mcp-server / ui-render)
npm test

# 手动以 stdio 模式启动 MCP 服务
npm start -- --data-dir=/home/hycer/.gemini/antigravity/plugin_data/google-flow
```
