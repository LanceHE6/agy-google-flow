# Google Flow Studio (Antigravity Plugin)

在 Antigravity 侧边栏与对话中直接驱动 Google Flow（`https://flow.google.com`），基于无头 Linux Playwright MCP 服务实现实时账号与剩余积分查询、Cookie 导入/检测、文生图、Veo 生视频、队列管理与本地画廊预览。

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
│   ├── index.mjs                # MCP Server 入口 (17 个工具 + ui://google-flow/studio.html)
│   ├── store.mjs                # FlowStore: state.json 持久化、任务队列与媒体读写
│   ├── browser.mjs              # FlowBrowserManager: 无头 Chromium、代理、Cookie、RPC、reCAPTCHA 预检
│   ├── flow-driver.mjs          # Classic Composer 自动化 (生图 / Veo 生视频 / 参考图)
│   └── job-runner.mjs           # FIFO 串行任务执行器与积分/进度同步
├── ui/
│   ├── app.js                   # 独立应用级侧边栏工作台 UI
│   ├── styles.css               # 响应式工作台样式 (适配 360px–780px 侧边栏)
│   ├── build.mjs                # esbuild 单文件打包脚本
│   └── dist/studio.html         # 打包后的 MCP App UI 产物
└── tests/                       # 单元测试、MCP 协议集成测试与 UI 无头渲染测试
```

## 核心功能与暴露工具

- **账号、积分与模型查询**：`flow_get_account_status`、`flow_list_models`、`browser_check_auth`
- **无头队列生成与控制**：`flow_generate`（支持 `wait` / `waitTimeoutMs`）、`flow_get_job`、`flow_cancel_job`
- **Cookie 会话管理（适配无头 Linux）**：侧边栏支持导入 `Cookie-Editor` JSON、HTTP `Cookie:` 请求头或 `cookies.txt`（`browser_import_cookies` / `browser_clear_auth`），并复用 `${PLUGIN_DATA}/chrome-profile/` 持久化登录态。绝不绕过任何登录页、2FA 或 CAPTCHA。
- **独立应用级侧边栏工作台**：包含账号与积分状态栏、参数控制与参考图管理（`Image` / `Veo Video`）、实时任务队列与进度条、CSP 安全的本地画廊预览与「另存副本」（`get_media_preview` / `save_media_copy`）。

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

## 常用开发与验证命令

```bash
# 重新打包侧边栏单文件 UI (ui/dist/studio.html)
npm run build:ui

# 运行完整测试套件 (store / browser-protocol / mcp-server / ui-render)
npm test

# 手动以 stdio 模式启动 MCP 服务
npm start -- --data-dir=/home/hycer/.gemini/antigravity/plugin_data/google-flow
```
