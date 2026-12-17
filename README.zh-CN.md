<div align="center">
  <img src="./assets/logo.svg" alt="Google Flow Studio" width="84" height="84" />
  <h1>Google Flow Studio（Antigravity 插件）</h1>
  <p>
    在 Antigravity 侧边栏与对话中直接驱动 <a href="https://flow.google.com">Google Flow</a> — 提供节点式创意工作流画布、实时积分与项目同步、Nano Banana 生图、Omni/Veo 生视频、内置 FFmpeg 拼接配乐以及聊天栏内联回显。
  </p>
  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.1.2-18181b?style=flat-square" alt="Version 1.1.2" />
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
      <img src="./assets/screenshots/studio-workflow-dark.png" alt="节点式工作流画布（深色主题）" />
      <p align="center"><sub><strong>节点式创意工作流画布（深色）</strong> — 10 种专业节点、4 色强类型端口、动作脚本、尾帧续写与转场拼接</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-workflow-light.png" alt="工作流实时运行进度与浅色主题" />
      <p align="center"><sub><strong>实时运行进度与浅色主题</strong> — 节点级运行清单、完成进度条、跨运行缓存与断点续跑</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-dark-gallery.png" alt="深色主题画廊与悬浮操作菜单" />
      <p align="center"><sub><strong>Flow 风格画廊（深色）</strong> — 纯媒体圆角卡片、轻量视频首帧缩略图、毛玻璃快捷操作与发送至画布</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-params-popover.png" alt="向上弹出参数面板与 14 种画幅" />
      <p align="center"><sub><strong>自适应参数面板</strong> — 独立向上弹出 14 种画幅菜单、画质、思考深度与积分预估</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-light-theme.png" alt="浅色主题、同步进度条与失败重试" />
      <p align="center"><sub><strong>浅色主题与实时同步</strong> — 项目素材并发同步进度条与任务队列一键重试</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-settings.png" alt="设置弹窗与版本更新" />
      <p align="center"><sub><strong>设置与版本更新</strong> — 桌面最小化/无头模式切换、任务冷却间隔、双语切换与 GitHub 一键更新</sub></p>
    </td>
  </tr>
</table>

---

## v1.1.0 核心新特性

- **节点式创意工作流画布（顶部左侧「画廊 / 画布」一键切换）**：可视化编排、保存、导入/导出与运行多步骤 DAG 创作流水线，支持实时进度条、可展开的节点状态清单、撤销/重做、小地图导航，以及从画廊任意素材一键「发送至画布」；同时开放完整 MCP 工具（`flow_*_workflow*`）供 Antigravity Agent 全自动编排执行。
- **10 种强类型节点 + 4 套内置预设**：
  - `提示词 (prompt)`、`模板拼接 (template)`（动态 `{{变量}}` 端口）、`动作脚本 (motion_script)`（按秒分段编排主体动作、运镜与表情）；
  - `参考素材 (media)`、`图片生成 (image_gen)`、`视频生成 (video_gen)`（支持配乐/音乐风格 `musicPrompt`）；
  - `选图卡点 (picker)`（运行暂停等待人工挑选最佳候选图）、`视频截帧 (frame_extract)`（首帧/尾帧/百分比截帧，支持连续多镜头无缝续写）；
  - `视频拼接 (video_concat)`（内置 `ffmpeg-static`，支持动态多片段顺序调整、硬切/淡入淡出/淡黑转场与 BGM 背景音乐混音）、`结果预览 (output)`。
- **跨运行缓存与断点续跑**：支持整图运行、从指定节点续跑、单节点运行；上游已完成节点自动命中缓存，遇到选图卡点或意外中断后可直接续跑，不浪费积分。
- **批量关键帧拆解 MCP 工具（`flow_extract_keyframes`）**：通过内置 `ffmpeg-static` 按指定时间点或等分数量从本地参考视频一键抽取多张 PNG 关键帧。
- **防 OOM 本地流媒体引擎**：彻底淘汰画廊与画布的大视频 Base64 驻留，改用仅监听 `127.0.0.1` 随机端口 + 256-bit 随机 Token 的只读 HTTP Range 流媒体服务，搭配轻量 JPEG 视频首帧缩略图与前端严格 LRU 缓存（关闭 Lightbox 立即释放）。
- **桌面最小化窗口模式与任务冷却间隔**：偏好设置新增「浏览器运行模式」（支持 Windows/macOS 切换为最小化后台桌面窗口，Linux 无桌面自动回退无头）与「任务间冷却间隔」（默认 `10s`，可配 `0–60s`），降低长工作流连续提交的风险。
- **MCP 操作实时同步到面板**：通过轻量内存版本号探针（`studio_check_revision`），Agent 调用 MCP 创建/更新任务或工作流后，侧边栏页面自动即时刷新。

---

## 核心功能

- **对话内直接创作与结果回显**：直接在 Antigravity 聊天栏描述生图、生视频或完整多镜头工作流需求，完成后图片自动内联回显到对话中并附本地文件链接；视频自动在侧边栏聚焦方便流式播放。
- **Flow 风格画廊工作台**：纯媒体圆角卡片、轻量视频首帧缩略图、悬浮毛玻璃快捷操作条（复用提示词、下载、发送至画布、`⋮` 更多菜单），支持 Lightbox 键盘翻页（`←` / `→`）与流畅 Range 拖拽播放。
- **自适应新模型参数面板**：画幅比例与模型列表独立向上弹出；按所选模型自动显示对应参数（`1K/2K`、思考深度、视频首尾帧/参考素材、`360p/720p`、`3–15s` 时长滑块与实时积分预估）。
- **多项目切换、素材同步与远端删除**：自动同步 Google Flow 项目名称、支持新建/切换项目、4 并发拉取项目素材并展示实时进度条、支持多选批量下载/删除与同步移出网页项目。
- **稳健任务队列与失败重试**：FIFO 串行调度、可配置冷却间隔、实时进度轮询、随时取消任务，失败/已取消任务仅在队列视图展示并支持一键「重试」。
- **双模式会话认证**：桌面端默认推荐「独立窗口登录」；无桌面远程 Linux 支持「Cookie 导入」（JSON / Cookie 请求头 / `cookies.txt` + `accounts.google.com` 续期 Cookie）。
- **跨平台体验优化**：深浅色主题切换、简体中文 / English 双语界面、Windows 多盘符目录浏览（支持返回「全部磁盘」切换 `C:\` / `D:\` / `E:\`），以及设置内一键检查并拉取 GitHub 更新。

---

## 支持模型与参数

| 类型 | 模型 | 支持参数 |
| :--- | :--- | :--- |
| **图片** | `Nano Banana 3` | 14 种画幅、`1K` / `2K`、思考深度（低 / 中 / 高）、`x1–x4`、参考图 |
| **图片** | `Nano Banana 2.1` | 14 种画幅、思考深度（低 / 中 / 高）、`x1–x4`、参考图 |
| **图片** | `Nano Banana 2 Lite` | 14 种画幅、`x1–x4`、参考图 |
| **视频** | `Omni 1.2 Flash` | 首尾帧 / 参考素材、`16:9` / `9:16`、`360p` / `720p`、`3–15s` 滑块、`x1–x4`、配乐风格 |
| **视频** | `Veo 3.1 - Lite` | 首尾帧 / 参考素材、`16:9` / `9:16`、`x1–x4`、配乐风格 |

---

## 环境要求

- **Antigravity**（支持插件与 MCP App）
- **Node.js `>= 18`**（含 `npm`）
- 本机已安装 **Google Chrome** 或 **Chromium**（或 `~/.cache/ms-playwright` 中的 Chromium）
- 可访问 [Google Flow](https://flow.google.com) 的 Google 账号
- *（FFmpeg 已通过 `ffmpeg-static` 内置，无需手动安装）*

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
- 个人登录配置、设置、自定义工作流与本地作品均保存在独立的 `~/.gemini/antigravity/plugin_data/google-flow/`，更新不会覆盖个人数据。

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

### 2. 使用节点工作流画布

1. 点击顶部左侧「**画布**」切换到工作流编辑器；
2. 点击「**预设模板**」克隆内置流程，或点击「**+ 添加节点**」自由连接 `提示词 / 模板 / 动作脚本 / 参考素材` → `图片生成` → `选图卡点` → `视频生成` → `视频截帧` → `视频拼接` → `结果预览`；
3. 点击「**运行整图**」，或直接在 Antigravity 对话中让 Agent 自动创建并运行多镜头工作流；
4. 运行到「选图卡点」暂停时，挑选满意的候选图后点击「继续运行」，即可无损续跑下游并自动拼接成片。

### 3. 在对话栏直接创作

直接在 Antigravity 对话中提出需求（例如：「用 Google Flow 帮我画一张 16:9 2K 的晨光玻璃温室插画」或「创建一个三幕科幻预告片工作流并运行」），Agent 会自动调用 MCP 工具执行并在聊天栏回显结果。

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

- **严格不绕过验证与风控**：遇到登录页（`AUTH_REQUIRED`）、二次验证、交互式 CAPTCHA 或 `PUBLIC_ERROR_UNUSUAL_ACTIVITY` 时，插件会立即暂停生成并保留已完成的上游工作流缓存，绝不尝试绕过。
- **降低长工作流触发风控的建议**：
  1. Windows/macOS 桌面端可在「设置 → 浏览器运行模式」切换为**桌面窗口（最小化后台）**，并将「任务间冷却间隔」保持在 `10–20s`；
  2. 尽量使用稳定、干净的低风控代理出口 IP；
  3. 若中途触发异常活动校验，打开浏览器窗口手动操作/完成验证后，直接点击工作流断点续跑即可（已完成节点命中缓存不重复扣积分）。
- **隐私与凭据安全**：导入的 Cookie 提交后立即从界面清空，仅保存在本机隔离目录 `~/.gemini/antigravity/plugin_data/google-flow/chrome-profile/`；本地流媒体服务仅绑定 `127.0.0.1` 且启用随机 256-bit Token 与已记录路径白名单校验；日志自动脱敏，无遥测、无隐藏外呼。
- **免责声明**：本项目为非官方社区插件，与 Google 无官方关联，使用时请遵守 Google Flow 服务条款。

---

## 开发与验证

```bash
# 类型检查与重新打包单文件 UI (ui/dist/studio.html)
npx tsc --noEmit && npm run build:ui

# 严格校验插件清单
agy plugin validate --strict .

# 运行完整测试套件（89 项：存储、浏览器协议、流媒体服务、工作流引擎、FFmpeg 与 Playwright 渲染测试）
npm test
```
