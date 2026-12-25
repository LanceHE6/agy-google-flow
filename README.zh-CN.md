<div align="center">
  <img src="./assets/logo.svg" alt="Google Flow Studio" width="84" height="84" />
  <h1>Google Flow Studio（Antigravity 插件）</h1>
  <p>
    在 Antigravity 侧边栏与对话中直接驱动 <a href="https://flow.google.com">Google Flow</a> 与按需拉起的 <strong>Colab 远程 GPU Worker</strong> — 提供 17 种节点的创意工作流画布与 AI 双向同步、Nano Banana / Omni / Veo 生成，以及 Wan 2.2 Animate / SteadyDancer 动作复刻、Real-ESRGAN + GPU RIFE 4.9 超分补帧、ACE-Step 配乐、MMAudio 音效、TTS 口型同步与 SAM2 人像抠像。
  </p>
  <p>
    <a href="./README.md">English</a> · <strong>简体中文</strong>
  </p>
  <p>
    <img src="https://img.shields.io/badge/version-1.2.0-18181b?style=flat-square" alt="Version 1.2.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D18-3b82f6?style=flat-square" alt="Node.js >= 18" />
    <img src="https://img.shields.io/badge/Antigravity-MCP%20App%20Plugin-10b981?style=flat-square" alt="Antigravity Plugin" />
    <img src="https://img.shields.io/badge/Colab%20GPU-G4%20%7C%20A100%20%7C%20L4%20%7C%20T4-f59e0b?style=flat-square" alt="Colab GPU Worker" />
    <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-64748b?style=flat-square" alt="Cross-platform" />
  </p>
</div>

---

## 界面展示

<table>
  <tr>
    <td width="50%">
      <img src="./assets/screenshots/studio-workflow-dark.png" alt="节点式工作流画布（深色主题）" />
      <p align="center"><sub><strong>节点式创意工作流画布（深色）</strong> — 17 种专业节点、5 色强类型端口、远程 GPU 模块与自动分层排版</sub></p>
    </td>
    <td width="50%">
      <img src="./assets/screenshots/studio-workflow-light.png" alt="工作流实时运行进度与浅色主题" />
      <p align="center"><sub><strong>实时运行进度与浅色主题</strong> — 节点与分段进度条、跨运行磁盘缓存与一键断点续跑</sub></p>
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
      <p align="center"><sub><strong>设置与远程 GPU 控制</strong> — 有序 GPU 优先级列表、CU 预算熔断、浏览器运行模式、双语切换与 GitHub 一键更新</sub></p>
    </td>
  </tr>
</table>

---

## v1.2.0 核心新特性

### 远程 GPU Worker 与 6 大开源 GPU 节点
- **17 种强类型节点 · 5 色端口 · 5 套内置预设**：新增玫红色 `audio`（`#ec4899`）音频端口、本地 `视频输入 (video_input)`（内置 FFmpeg 预压缩）、`视频拼接 (video_concat)` 单视频 + BGM 混音、`preset_mmd_motion_bgm`（动作复刻 + AI 配乐）预设，以及 6 个由 Colab GPU 驱动的推理节点：
  - **`动作复刻 (motion_transfer)`**：无头 ComfyUI + Kijai **Wan 2.2 Animate-14B FP8 Scaled / LightX2V** 与可切换 **SteadyDancer-14B (I2V)** 双引擎；两阶段 ONNX CUDA 姿态门控 + One-Euro 防抖滤波；针对 2D 动漫深度优化（1px 精细手部骨架、动态 `0.35` 动漫手部阈值补丁、`face_padding=0` + 可调表情强度 `faceStrength`、三档步数快捷预设：`极速 6 步` / `精修 10 步 CFG 1.5` / `原生 16 步`）；支持 `move` / `mix`（像素级遮罩 + Relight LoRA）与 `auxCharacter` 辅助视角参考；T4 (16GB) 自动切换 ONNX OpenPose + AnimateDiff + IP-Adapter 轻量回退。
  - **长视频无缝自动分段引擎**：内置硬切镜检测 + **低运动谷点避转身智能切分**（自动避开高速转身/运镜中段下刀）、**跨段 `start_ref_image` 像素级锁帧续拍**（支持链式缓存失效、硬切镜自动隔离与 `targetOutFrames` 精确 16fps 帧同步）、16fps 无损拼接、原视频音轨无损回贴，以及单段落盘缓存断点续跑。
  - **`超分补帧 (video_upscale)`**：分块 Real-ESRGAN（通用模型 + 动漫专用 `realesr-animevideov3` / `RealESRGAN_x4plus_anime_6B`，2x/4x）+ 流式 **GPU RIFE 4.9** 切镜防重影补帧（`24 / 30 / 60 FPS`）。
  - **`AI 配乐 (bgm_gen)`**：基于 **ACE-Step 1.5** 生成高质量器乐或人声配乐。
  - **`视频音效 (sfx_gen)`**：基于 **MMAudio** 生成与视频画面帧同步的拟音与环境音效。
  - **`配音口型 (tts_lipsync)`**：**CosyVoice / Kokoro** 语音合成 + **LatentSync** 驱动唇形同步。
  - **`人像抠像 (video_matting)`**：**YOLOv10m + SAM2 + MatAnyone** 像素级主体抠图，同时输出主体视频与 `mask` 通道（可直接连入 `motion_transfer` 的 `mix` 精细遮罩端口）。

### 零依赖内置 Colab MCP 与有序 GPU 优先级
- **纯 Node.js 集成 `colab` MCP（`server/colab-mcp-server.mjs`）**：零 Python/`uv` 依赖、秒级启动。工作流优先跑完上游 Google Flow 节点，首次进入远程 GPU 节点而 Worker 未上线时自动停在 `waiting_worker` 卡点（绝不提前空烧 Colab CU），支持 Antigravity 通过 `open_colab_browser_connection` + 零轮询 `run_code_cell_async` 按需拉起并自动续跑。
- **4 档 GPU 专用 Notebook 与自由排序回退**：提供 `google_flow_worker_g4.ipynb`（**G4 RTX PRO 6000 96GB**）、`google_flow_worker_a100.ipynb`（**A100 40GB**）、`google_flow_worker.ipynb`（**L4 24GB**）与 `google_flow_worker_t4.ipynb`（**T4 16GB**）。在「设置 → 远程 GPU」中对允许的 GPU 列表自由增删与上下排序（`#1, #2, ...`），列表顺序即自动启动与降级回退优先级。
- **Drive 环境缓存秒启 + 双隧道支持**：Google Drive 增量 `EnvCache` 实现同架构 GPU 约 45 秒跳过重装秒恢复，同时将重型 HuggingFace 权重锁定本地 NVMe 避免 FUSE mmap 损坏；支持 **Cloudflare Quick Tunnel**（免配置）与 **ngrok v3** 双隧道切换。

### 画布 AI 双向同步与原子增量编辑
- **`flow_patch_workflow` 与分层 DAG 自动排版**：支持 AI 与用户对工作流画布进行实时双向同步、原子增量修改节点配置与连线（`replaceExisting` 原地改连、`autoDuplicate` 自动克隆只读预设），以及无碰撞分层 DAG 自动排版（`server/workflow-layout.mjs`）。
- **`list_workflow_runs` 与实时面板刷新**：随时回溯历史 `runId` 接续断点，外部 MCP 操作通过 `studio_check_revision` 实时同步到侧边栏画布。

---

## 核心功能

- **对话内直接创作与结果回显**：在 Antigravity 聊天栏描述生图、生视频或混合 Google Flow + Colab GPU 工作流，完成后图片直接内联回显并附本地链接，视频自动聚焦在侧边栏流畅播放。
- **Flow 风格画廊工作台**：纯媒体圆角卡片、轻量视频首帧缩略图、毛玻璃悬浮快捷条（复用提示词、下载、发送至画布、`⋮` 更多菜单）与支持键盘翻页（`←` / `→`）的 Lightbox 流式播放器。
- **自适应参数面板**：独立向上弹出 14 种图片画幅 / 2 种视频画幅与模型菜单，按所选模型动态显示支持参数（`1K/2K`、思考深度、首尾帧/参考素材、`360p/720p`、`3–15s` 滑块与实时积分预估）。
- **防 OOM 本地流媒体引擎**：仅监听 `127.0.0.1` 随机端口 + 256-bit 随机 Token + 已记录路径白名单的 HTTP Range 流媒体服务，彻底告别大视频 Base64 内存爆涨。
- **多项目同步、稳健队列与跨平台体验**：4 并发项目素材同步、FIFO 可配冷却队列、失败一键重试、独立窗口登录（桌面端）与 Cookie 导入（无头 Linux）、深浅色主题、中英双语、Windows 多盘符浏览与 GitHub 一键更新。

---

## 支持模型与推理引擎

### Google Flow 云端模型
| 类型 | 模型 | 支持参数 |
| :--- | :--- | :--- |
| **图片** | `Nano Banana 3` | 14 种画幅、`1K` / `2K`、思考深度（低 / 中 / 高）、`x1–x4`、参考图 |
| **图片** | `Nano Banana 2.1` | 14 种画幅、思考深度（低 / 中 / 高）、`x1–x4`、参考图 |
| **图片** | `Nano Banana 2 Lite` | 14 种画幅、`x1–x4`、参考图 |
| **视频** | `Omni 1.2 Flash` | 首尾帧 / 参考素材、`16:9` / `9:16`、`360p` / `720p`、`3–15s` 滑块、`x1–x4`、配乐风格 |
| **视频** | `Veo 3.1 - Lite` | 首尾帧 / 参考素材、`16:9` / `9:16`、`x1–x4`、配乐风格 |

### Colab 远程 GPU Worker 推理引擎
| 节点 | 底层模型 / 引擎 | 推荐显卡 | T4 (16GB) 兼容性 |
| :--- | :--- | :--- | :--- |
| `motion_transfer` | Wan 2.2 Animate-14B (FP8 Scaled / LightX2V) · SteadyDancer-14B | G4 / A100 / L4（`>= 24GB`） | 自动切换 ONNX OpenPose + AnimateDiff + IP-Adapter 轻量回退 |
| `video_upscale` | Real-ESRGAN（通用 / 动漫 v3 / 动漫 6B）+ GPU RIFE 4.9 | T4 / L4 / A100 / G4 | 流畅 |
| `bgm_gen` | ACE-Step 1.5 | T4 / L4 / A100 / G4 | 流畅 |
| `sfx_gen` | MMAudio | T4 / L4 / A100 / G4 | 流畅 |
| `tts_lipsync` | CosyVoice / Kokoro + LatentSync | T4 / L4 / A100 / G4 | 流畅 |
| `video_matting` | YOLOv10m + SAM2 + MatAnyone | T4 / L4 / A100 / G4 | 流畅 |

---

## 环境要求

- **Antigravity**（支持插件与 MCP App）
- **Node.js `>= 18`**（含 `npm`）
- 本机已安装 **Google Chrome** 或 **Chromium**（或 `~/.cache/ms-playwright` 中的 Chromium）
- 可访问 [Google Flow](https://flow.google.com) 的 Google 账号
- *（可选，用于远程 GPU 节点）* **Google Colab** 账号（推荐 Google AI Pro / Colab Pro 使用 L4 / A100 / G4，免费 T4 亦可运行）
- *（FFmpeg 已通过 `ffmpeg-static` 内置，无需手动安装）*

---

## 安装与更新

### macOS / Linux

```bash
git clone https://github.com/LanceHE6/agy-google-flow.git ~/.gemini/config/plugins/google-flow
cd ~/.gemini/config/plugins/google-flow && npm install --omit=dev
```

### Windows (PowerShell)

```powershell
git clone https://github.com/LanceHE6/agy-google-flow.git "$HOME\.gemini\config\plugins\google-flow"
Set-Location "$HOME\.gemini\config\plugins\google-flow"
npm install --omit=dev
```

安装完成后**重载 MCP 服务或重启 Antigravity**，从侧边栏打开插件或直接对 Antigravity 说「打开 Google Flow」。

- **自动检查更新与插件内一键更新**：打开 Studio 面板时每 6 小时自动静默检查 GitHub 新版本（可在「设置 → 关于与更新」随时开关），发现更新时顶部自动弹出提示条支持一键「立即更新」或「忽略此版本」；也可随时在设置中手动「检查更新」→「立即拉取更新」，完成后重载 MCP 服务生效。
- **手动更新**：`cd ~/.gemini/config/plugins/google-flow && git pull --ff-only && npm install --omit=dev`。
- 个人数据（`chrome-profile/`、`state.json`、`workflows.json`、`outputs/`、`workflow-remote/`）均保存在独立的 `~/.gemini/antigravity/plugin_data/google-flow/`，更新绝不覆盖。

---

## 快速上手

### 1. 登录 Google Flow
- **独立窗口登录（桌面端推荐）**：点击右上角账号胶囊 →「启动登录窗口」，登录 Google Flow 后关闭窗口，回到插件点击「检测会话」。
- **Cookie 导入（无桌面远程 Linux）**：切换至「Cookie 导入」，粘贴 `flow.google.com` Cookie（支持 Cookie-Editor JSON、`Cookie:` 头或 `cookies.txt`）与可选的 `accounts.google.com` 续期 Cookie，点击「导入并验证」后直接关闭无痕窗口（切勿点退出）。

### 2. 运行远程 GPU 工作流（Colab）
- **全自动按需拉起（推荐）**：在画布选择或新建含远程 GPU 节点的工作流（如 `preset_mmd_motion_bgm`）并点击运行。遇到 `waiting_worker` 卡点时，Antigravity 会按「设置 → 远程 GPU」中的显卡优先级列表，自动通过内置 `colab` MCP 打开对应 Notebook、仅开启本次所需能力、运行并注入 Worker URL 与 Token 后无缝续跑，完工后自动释放 GPU。
- **手动启动**：在 Google Colab 打开 `colab/` 下对应显卡的 Notebook（L4 用 `google_flow_worker.ipynb`，或 `_a100` / `_g4` / `_t4`），在 Cell 1 选择 `PROFILE` 并运行 Cell 1–4，将输出的 **Worker URL** 与 **Bearer Token** 填入「设置 → 远程 GPU Worker」测试连接即可。

---

## 代理配置

Google Flow 项目页会加载 `www.google.com/recaptcha/enterprise.js`。代理优先级（从高到低）：

1. 侧边栏设置 `settings.proxyServer`
2. `GOOGLE_FLOW_PROXY`
3. `HTTPS_PROXY` / `https_proxy`
4. `HTTP_PROXY` / `http_proxy`
5. `ALL_PROXY` / `all_proxy`

---

## 安全与防超量消费边界

- **严格不绕过验证与风控（`AUTH_REQUIRED` / `CAPTCHA_OR_CHALLENGE`）**：遇到登录墙、二次验证、交互式 CAPTCHA 或 `PUBLIC_ERROR_UNUSUAL_ACTIVITY` 时立即暂停并保留上游缓存，绝不尝试绕过。
- **积分与 Colab CU 熔断保护**：
  - **Flow 积分**：执行前自动预检 `maxCreditsPerRun`（`CREDIT_CAP_EXCEEDED`）与 `minCreditsReserve`（`CREDIT_RESERVE_REACHED`），绝不点击任何付费/升级弹窗（`INSUFFICIENT_CREDITS`）。
  - **Colab 算力**：强制校验有序 `allowedGpus` 机型白名单（`GPU_MODEL_BLOCKED`）与月度 CU 估算上限（`CU_CAP_EXCEEDED`）；内置双定时器看门狗（闲置 15 分钟 / 单会话 180 分钟带运行中任务宽限自动 `unassign()`）、`releaseAfterRun` 完工秒释放、95 MiB 非本机上传预检，且远程 GPU 失败或 OOM 时**绝不自动重试**。
- **隐私与凭据安全**：Bearer Token 与 Cookie 永不回显在界面状态、工作流导出或错误日志中；无遥测、无隐藏外呼。
- **免责声明**：本项目为非官方社区插件，与 Google 无官方关联，使用时请遵守 Google Flow 与 Google Colab 服务条款。

---

## 项目结构与开发

```text
agy-google-flow/
├── plugin.json                     # Antigravity 插件清单 (v1.2.0)
├── mcp_config.json                 # 双 stdio MCP 服务（studio + 纯 Node.js colab）
├── assets/                         # 图标与工作台截图
├── colab/
│   ├── google_flow_worker.ipynb    # 默认 L4 (24GB) Remote GPU Worker Notebook
│   ├── google_flow_worker_g4.ipynb # G4 (RTX PRO 6000 96GB) 显卡变体
│   ├── google_flow_worker_a100.ipynb # A100 (40GB) 显卡变体
│   └── google_flow_worker_t4.ipynb # T4 (16GB) 显卡变体
├── rules/AGENTS.md                 # 工作区行为规则与安全边界
├── skills/google-flow/SKILL.md     # Agent 操作指南
├── scripts/
│   ├── sync-colab-variants.mjs     # 保持 4 份 GPU Notebook cells 字节级同步
│   └── live-e2e-remote-worker.mjs  # 远程 GPU Worker 实机端到端验证脚本
├── server/
│   ├── index.mjs                   # Studio MCP 服务（44 个工具 + ui://google-flow/studio.html）
│   ├── colab-mcp-server.mjs        # 内置零依赖 Colab MCP 服务
│   ├── remote-worker.mjs           # 流式上传 / Range 下载、SSRF 拦截与凭据脱敏
│   ├── store.mjs                   # 状态持久化、CU 账本、机型锁与本地素材存储
│   ├── media-server.mjs            # 127.0.0.1 HTTP Range 流媒体与视频缩略图服务
│   ├── browser.mjs                 # Playwright Chromium 管理、登录认证、同步与远端删除
│   ├── flow-driver.mjs             # Composer 自动化（生图/生视频/首尾帧/参考素材/配乐）
│   ├── job-runner.mjs              # FIFO 串行任务队列与可配冷却间隔
│   ├── workflow-schemas.mjs        # 17 节点、5 端口类型的 Zod 校验与 DAG 验证
│   ├── workflow-presets.mjs        # 5 套内置创意工作流预设
│   ├── workflow-layout.mjs         # 无碰撞分层 DAG 自动排版引擎
│   ├── workflow-store.mjs          # 工作流/运行历史持久化、原子补丁与脱敏导入导出
│   ├── workflow-runner.mjs         # DAG 执行引擎、跨运行缓存、分段动作复刻与 waiting_worker
│   ├── frame-extractor.mjs         # 单帧与批量关键帧提取（ffmpeg-static）
│   ├── video-concat.mjs            # 切镜检测、低运动谷点切分、切片/裁切与 BGM 混音
│   └── updater.mjs                 # GitHub Release/分支更新检测与一键拉取
├── ui/
│   ├── src/                        # React 19 + TypeScript + Tailwind v4 + React Flow 前端
│   ├── build.mjs                   # 单文件 MCP App 打包器
│   └── dist/studio.html            # 预构建的单文件工作台产物
└── tests/                          # 17 组测试套件（153 项用例：133 项后端与单测 + 20 项 UI 端到端测试）
```

```bash
# 类型检查并重新打包单文件 UI (ui/dist/studio.html)
npx tsc --noEmit && npm run build:ui

# 修改 colab/google_flow_worker.ipynb 后一键同步 4 份 GPU 变体
node scripts/sync-colab-variants.mjs

# 严格校验插件清单
agy plugin validate --strict .

# 运行完整测试套件（17 组，153 项用例）
npm test
```
