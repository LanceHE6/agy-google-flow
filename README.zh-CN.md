<div align="center">
  <img src="./assets/logo.svg" alt="Google Flow Studio" width="84" height="84" />
  <h1>Google Flow Studio（Antigravity 插件）</h1>
  <p>
    在 Antigravity 侧边栏与对话中直接驱动 <a href="https://flow.google.com">Google Flow</a> — 提供应用级 MCP 工作台、实时积分与项目同步、Nano Banana 生图、Omni/Veo 生视频以及聊天栏内联回显。
  </p>
  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.0.6-18181b?style=flat-square" alt="Version 1.0.6" />
    <img src="https://img.shields.io/badge/node-%3E%3D18-3b82f6?style=flat-square" alt="Node.js >= 18" />
    <img src="https://img.shields.io/badge/Antigravity-MCP%20App%20Plugin-10b981?style=flat-square" alt="Antigravity Plugin" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-64748b?style=flat-square" alt="Cross-platform" />
  </p>
</div>

---

## 界面展示

<table>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-dark-gallery.png" alt="深色主题画廊与悬浮操作菜单" />
      <p align="center"><sub><strong>Flow 风格画廊（深色）</strong> — 纯媒体圆角卡片、悬浮标题、毛玻璃快捷操作与上下文菜单</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-params-popover.png" alt="向上弹出参数面板与 14 种画幅" />
      <p align="center"><sub><strong>自适应参数面板</strong> — 独立向上弹出 14 种画幅菜单、画质、思考深度与积分预估</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-light-theme.png" alt="浅色主题、同步进度条与失败重试" />
      <p align="center"><sub><strong>浅色主题与实时同步</strong> — 项目素材并发同步进度条与失败任务一键重试</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-settings.png" alt="设置弹窗与版本更新" />
      <p align="center"><sub><strong>设置与版本更新</strong> — 简体中文 / English 切换、保存目录、代理配置与 GitHub 一键更新</sub></p>
    </td>
  </tr>
</table>

---

## 核心功能

- **对话内直接创作与结果回显**：直接在 Antigravity 聊天栏描述作图或视频需求，完成后图片自动内联回显到对话中并附本地文件链接；视频自动在侧边栏聚焦方便即时播放。
- **Flow 风格画廊工作台**：纯媒体圆角卡片，悬浮展示标题与毛玻璃快捷操作条（复用提示词、下载、`⋮` 更多菜单），支持 Lightbox 键盘翻页（`←` / `→`）与自动加载的视频内联播放条（不遮挡播放控制按钮）。
- **自适应新模型参数面板**：画幅比例与模型列表独立向上弹出；按所选模型自动显示对应参数（`1K/2K`、思考深度、视频首尾帧/参考素材、`360p/720p`、`3–15s` 时长滑块与实时积分预估）。
- **多项目切换、素材同步与远端删除**：自动同步 Google Flow 项目名称、支持新建/切换项目、4 并发拉取项目素材并展示实时进度条、支持多选批量下载/删除，勾选同步删除时自动移出 Flow 网页项目（历史缺少远端 ID 的视频支持按 SHA-256 精确匹配删除）。
- **稳健任务队列与失败重试**：FIFO 串行调度、实时进度轮询、随时取消任务、同步删除遮罩 Loading 提示，以及失败/已取消任务一键「重试」。
- **双模式会话认证**：桌面端默认推荐「独立窗口登录」；无桌面远程 Linux 支持「Cookie 导入」（JSON / Cookie 请求头 / `cookies.txt` + `accounts.google.com` 续期 Cookie）。
- **跨平台体验优化**：深浅色主题切换、简体中文 / English 双语界面、Windows 多盘符目录浏览（支持返回「全部磁盘」切换 `C:\` / `D:\` / `E:\`），以及设置内手动检查并一键拉取 GitHub 更新。

---

## 支持模型与参数

| 类型 | 模型 | 支持参数 |
| :--- | :--- | :--- |
| **图片** | `Nano Banana 3` | 14 种画幅、`1K` / `2K`、思考深度（低 / 中 / 高）、`x1–x4`、参考图 |
| **图片** | `Nano Banana 2.1` | 14 种画幅、思考深度（低 / 中 / 高）、`x1–x4`、参考图 |
| **图片** | `Nano Banana 2 Lite` | 14 种画幅、`x1–x4`、参考图 |
| **视频** | `Omni 1.2 Flash` | 首尾帧 / 参考素材、`16:9` / `9:16`、`360p` / `720p`、`3–15s` 滑块、`x1–x4` |
| **视频** | `Veo 3.1 - Lite` | 首尾帧 / 参考素材、`16:9` / `9:16`、`x1–x4` |

---

## 环境要求

- **Antigravity**（支持插件与 MCP App）
- **Node.js `>= 18`**（含 `npm`）
- 本机已安装 **Google Chrome** 或 **Chromium**（或 `~/.cache/ms-playwright` 中的 Chromium）
- 可访问 [Google Flow](https://flow.google.com) 的 Google 账号

---

## 安装与更新

推荐通过 `git clone` 安装到 Antigravity 插件目录，后续可直接在「设置 → 版本与更新」中一键检查并拉取更新。

### macOS / Linux

```bash
# 1. 克隆到 Antigravity 插件目录
git clone https://github.com/LanceHE6/agy-google-flow.git ~/.gemini/config/plugins/google-flow

# 2. 安装运行时依赖（仓库已包含预构建的 ui/dist/studio.html）
cd ~/.gemini/config/plugins/google-flow && npm install --omit=dev
```

### Windows (PowerShell)

```powershell
# 1. 克隆到 Antigravity 插件目录
git clone https://github.com/LanceHE6/agy-google-flow.git "$HOME\.gemini\config\plugins\google-flow"

# 2. 安装运行时依赖
Set-Location "$HOME\.gemini\config\plugins\google-flow"
npm install --omit=dev
```

安装完成后**重载 MCP 服务或重启 Antigravity**，在侧边栏打开插件或对 Antigravity 说「打开 Google Flow」即可使用。

### 更新版本

- **插件内一键更新**：打开「设置 → 版本与更新」，点击「检查更新」→「立即拉取更新」，完成后重载 MCP 服务生效。
- **手动更新**：在插件目录执行 `git pull --ff-only && npm install --omit=dev`。
- 个人登录配置、设置与本地作品均保存在独立的 `~/.gemini/antigravity/plugin_data/google-flow/`，更新不会覆盖个人数据。

---

## 使用指南

### 1. 登录 Google Flow

点击工作台右上角账号胶囊打开「账号与会话」：

- **独立窗口登录（桌面端推荐，默认选项）**：
  1. 点击「启动登录窗口」，使用插件独立 Chrome Profile 打开可视化窗口；
  2. 在窗口中完成 Google Flow 登录并进入工作台后关闭窗口；
  3. 回到插件点击「检测会话」即可长期保活。
- **Cookie 导入（适用于无桌面远程 Linux）**：
  1. 切换至「Cookie 导入」标签页；
  2. 在本地浏览器新建无痕窗口登录 `flow.google.com`，导出 Cookie 粘贴至第 1 框；
  3. *（推荐长期保活）* 在同一无痕窗口打开 `https://accounts.google.com/robots.txt`，导出含 `LSID` / `__Host-1PLSID` 的 Cookie 粘贴至第 2 框；
  4. 点击「导入并验证」，完成后直接关闭无痕窗口（**切勿点击退出登录**）。

### 2. 在侧边栏工作台创作

1. 点击底部输入框右侧的参数按钮，选择「图片 / 视频」、画幅比例、模型、画质/思考深度或视频时长、数量；
2. 点击左侧 **`+`** 可上传参考图或配置视频首尾帧；
3. 输入提示词后按 **`Ctrl+Enter`** 即可提交至任务队列。

### 3. 在对话栏直接生图 / 生视频

直接在 Antigravity 对话中提出需求（例如：「用 Google Flow 帮我画一张 16:9 2K 的晨光玻璃温室插画」），Agent 会自动润色提示词、调用 MCP 工具执行生成，并在完成后将图片直接回显到聊天栏。

---

## 代理配置

Google Flow 项目页会加载 `www.google.com/recaptcha/enterprise.js`。若当前环境无法直连 Google，请在「设置 → 代理服务器」填入代理地址（如 `http://127.0.0.1:7890`），或通过环境变量配置（优先级从高到低）：

1. 侧边栏设置 `settings.proxyServer`
2. `GOOGLE_FLOW_PROXY`
3. `HTTPS_PROXY` / `https_proxy`
4. `HTTP_PROXY` / `http_proxy`
5. `ALL_PROXY` / `all_proxy`

---

## 注意事项与安全边界

- **严格不绕过验证与风控**：遇到登录页（`AUTH_REQUIRED`）、二次验证、交互式 CAPTCHA 或 `PUBLIC_ERROR_UNUSUAL_ACTIVITY` 时，插件会立即暂停生成并提示手动处理，绝不尝试绕过。
- **视频生成触发 `PUBLIC_ERROR_UNUSUAL_ACTIVITY`**：Google Flow 对消耗积分的视频模型（`Omni` / `Veo`）风控比免费生图更严格。若触发异常活动校验：
  1. 点击「账号与会话 → 启动登录窗口」，在可见 Chrome 窗口中进入当前项目手动完成验证/操作，关闭窗口后再点「检测会话」；
  2. 检查并更换更干净的低风控代理出口 IP（避免高复用机房共享节点）；
  3. 或在本地浏览器手动提交视频任务，完成后回到插件点击「同步项目素材」拉回本地管理。
- **隐私与凭据安全**：导入的 Cookie 提交后立即从界面输入框清空，仅保存在本机隔离目录 `~/.gemini/antigravity/plugin_data/google-flow/chrome-profile/`；日志与错误输出自动脱敏。插件无遥测、无隐藏外呼。
- **免责声明**：本项目为非官方社区插件，与 Google 无官方关联，使用时请遵守 Google Flow 服务条款。

---

## 开发与验证

```bash
# 类型检查与重新打包单文件 UI (ui/dist/studio.html)
npx tsc --noEmit && npm run build:ui

# 严格校验插件清单
agy plugin validate --strict .

# 运行完整测试套件
npm test
```
