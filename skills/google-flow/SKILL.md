---
name: google-flow
description: >-
  Drive Google Flow (flow.google.com / labs.google/fx/tools/flow) via the
  standalone headless Playwright MCP server (google-flow_studio) with a
  side-pane MCP App workbench UI. Handles account & live credits sync, local
  cookie import, Nano Banana image generation, Omni/Veo video generation,
  reference images, job queue polling, and local gallery management.
---

# Google Flow Studio 工作流

本 Skill 配合 `google-flow` 插件的独立无头 Playwright MCP 服务（`google-flow_studio`）与侧边栏工作台（`ui://google-flow/studio.html`）协同工作，直接复用持久化会话目录（`${PLUGIN_DATA}`，默认 `/home/hycer/.gemini/antigravity/plugin_data/google-flow/`）中的 `chrome-profile/`、`state.json` 与 `outputs/`。

## 真实运行机制与关键约束

1. **Classic Project Composer 与 Flow Agent 模式**：
   - `https://flow.google.com/project/<id>?hl=en` 默认可能打开右侧 `flow-agent-panel`（`flow-creative-agent-prompt-box`），其对话式 `StreamChat` 会隐藏 `.settings-trigger-button` 并弹出人工 `Approve` 卡片。
   - 插件内置的 Playwright 驱动会自动关闭 `flow-agent-panel` 并切换关闭 `flow-agent-mode-switch`，切回 **Classic Project Composer**（`flow-prompt-box` + `.settings-trigger-button`），从而确定性地控制模型、比例、数量、分辨率/时长、参考图与实时积分报价，并触发真实 `batchexecute` RPC（生图 `ogiZ0b`；Veo 生视频 `YhhmEf` / `eb1hJf` / `nprQif` / `MZZa6b` + `jwpduf` 轮询）。
2. **无头 Linux、代理与 `grecaptcha.enterprise` 预检**：
   - 服务端使用 Playwright `--headless=new`、标准化 `User-Agent` 与单一异步互斥锁复用同一持久化浏览器实例，空闲 5 分钟后自动关闭，并仅在锁定进程 PID 已退出时清理陈旧 `SingletonLock`。
   - Flow 会在 `/project/<id>` 路由按需注入 `https://www.google.com/recaptcha/enterprise.js`。若网络无法直连该脚本，提交会失败或卡死；服务端会预检 `window.grecaptcha?.enterprise`，一旦失败立即返回 `RECAPTCHA_UNAVAILABLE`。
   - 需要代理时，可通过侧边栏「设置 -> Proxy Server」或环境变量 `GOOGLE_FLOW_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` 配置（例如 `http://127.0.0.1:7890`；切勿在配置或文档中硬编码个人局域网 IP）。
3. **严格认证与人机验证边界（绝不绕过）**：
   - 遇到登录墙（`AUTH_REQUIRED`）、账号选择、2FA（`NEEDS_ATTENTION`）、交互式 CAPTCHA 或 `PUBLIC_ERROR_UNUSUAL_ACTIVITY`（`CAPTCHA_OR_CHALLENGE`）时，**必须立即停止并暂停任务**，提示用户在本地浏览器手动完成验证或导入最新 Cookie，**绝不尝试自动绕过或破解验证码**。
   - 严禁在 `state.json`、日志或工具返回值中明文记录原始 Cookie 或鉴权 Token。

---

## MCP 工具一览（`google-flow_studio`）

### 模型与面板共用工具
- `open_studio({ focusJobId?, notice? })`：打开或刷新侧边栏工作台面板。
- `flow_get_account_status({ refresh?, checkRecaptcha? })`：查询/刷新当前登录状态、Google 账号邮箱、实时剩余积分（`nzlxg`）、可用模型（`HTrJv`）、队列汇总与（可选）项目页 `recaptchaReady` 状态。
- `flow_list_models({})`：返回支持的图片模型（`Nano Banana 3`、`Nano Banana 2.1`、`Nano Banana 2 Lite`，支持 14 种画幅比例、按模型支持 `1k`/`2k` 画质与 `low`/`medium`/`high` 思考深度）与视频模型（`Omni 1.2 Flash`、`Veo 3.1 - Lite`，支持 `frames`/`ingredients` 模式与按模型适配的分辨率/时长）。
- `flow_generate({ mode?, videoMode?, prompt, optimizedPrompt?, model?, aspectRatio?, count?, duration?, resolution?, thinkingLevel?, referenceImagePath?, referenceImagePaths?, endFramePath?, projectId?, maxCredits?, autoTranslatePrompt?, wait?, waitTimeoutMs? })`：在调用前先校验本地参考图路径与视频画幅参数（`16:9` / `9:16`），创建队列任务并由无头 Playwright 驱动执行。
- `flow_get_job({ jobId })`：查询任务最新进度（`queued` / `running` / `completed` / `failed` / `cancelled`）、阶段百分比与输出文件路径。
- `flow_cancel_job({ jobId })`：取消排队中的任务，或中止正在运行的生图/生视频任务（含视频 `CK0Pk` 远端取消）。
- `create_job` / `update_job` / `set_auth_status`：保留用于兼容手动或外部任务记录同步。

### 面板专用工具（`visibility: ["app"]`）
- `get_state({})`、`update_settings(...)`、`delete_job({ jobId })`
- `get_media_preview({ path, includeVideoDataUrl? })`、`save_media_copy({ sourcePath, targetPath? })`
- `browser_import_cookies({ cookiesText, url? })`、`browser_check_auth({ url? })`、`browser_clear_auth({})`

---

## 标准操作流程

### 1. 打开工作台与检查账号积分（含 `[google-flow-action:login]` / `[google-flow-action:check_login]`）
1. 调用 `flow_get_account_status({ refresh: true })` 获取实时账号、积分与认证状态。
2. 调用 `open_studio({ notice: ... })` 展示或刷新侧边栏工作台。
3. 若返回 `logged_out` / `needs_attention` / `AUTH_REQUIRED` / `CAPTCHA_OR_CHALLENGE`：
   - 告知用户当前登录受阻原因（如未登录或需要人机验证）。
   - 引导用户在本地已登录 Flow 的浏览器中导出 Cookie（支持 `Cookie-Editor` JSON、`Cookie:` 请求头或 `cookies.txt`），粘贴到侧边栏「账号 / Cookie」抽屉点击「导入并验证」。
   - 若此前曾用外部流程，也可在用户手动登录完成后调用 `set_auth_status` / `flow_get_account_status({ refresh: true })` 重新核验。

### 2. 图片生成与视频生成（含 `[google-flow-action:generate]`）
1. **提示词处理**：
   - 若用户要求中文转英文润色，或触发自 `[google-flow-action:generate]`，保留核心主体与意图，将中文 `prompt` 润色为自然、细节丰富的英文 `optimizedPrompt`。
2. **提交生成**：
   - 直接调用 `flow_generate`（模型调用默认 `wait: true`、`waitTimeoutMs: 50000`）：
     - 图片生成示例：`mode: "image"`, `model: "Nano Banana 3"`, `aspectRatio: "16:9"`, `resolution: "2k"`, `thinkingLevel: "medium"`, `count: 1`, 可选 `referenceImagePaths`。
     - 视频生成示例（Omni 1.2 Flash）：`mode: "video"`, `videoMode: "frames"`（或 `"ingredients"`）, `model: "Omni 1.2 Flash"`, `aspectRatio: "16:9"`（或 `"9:16"`）, `resolution: "720p"`, `duration: 8`（3–15s）, 可选 `referenceImagePaths` 与 `endFramePath`。
     - 视频生成示例（Veo 3.1）：`mode: "video"`, `videoMode: "frames"`, `model: "Veo 3.1 - Lite"`, `aspectRatio: "16:9"`, `count: 1`（无需传分辨率与时长）。
3. **长耗时 Veo 视频的 `waitTimeoutMs` 轮询模式**：
   - 由于主机单次 MCP 工具调用通常有 ~60s 超时限制，当 `flow_generate` 在 `waitTimeoutMs`（默认 `50000` ms，最大可设 `600000` ms）内尚未渲染完成时，会**正常返回** `{ ok: true, timedOutWhileWaiting: true, job, state }`，而不是报错。
   - 收到 `timedOutWhileWaiting: true` 后，间隔几秒调用 `flow_get_job({ jobId: job.id })` 轮询进度，直到 `job.status` 变为 `"completed"`、`"failed"` 或 `"cancelled"`；若用户要求终止，则调用 `flow_cancel_job({ jobId: job.id })`。
4. **结果回显（聊天栏直显 + 侧边栏同步）与异常处理**：
   - 先调用 `open_studio({ focusJobId: job.id })` 同步并聚焦侧边栏画廊。
   - **图片任务**：将 `outputPaths`（或 `job.outputs[].path`）中的生成图片复制到当前对话的 artifact 目录（`<appDataDir>/brain/<conversation-id>/`），在回复中用 `![生成结果](/绝对路径/文件名)` 直接内联展示每张成图，并附带原始输出文件的 `file://` 可点击链接、使用模型、消耗积分与剩余积分。
   - **视频任务**：在回复中给出视频文件的 `file://` 可点击链接、模型/画幅/时长与消耗积分，并提示用户已在侧边栏工作台聚焦该视频可直接播放。
   - 若遇 `RECAPTCHA_UNAVAILABLE`，提示用户在侧边栏「设置」填写 `Proxy Server`（如 `http://127.0.0.1:7890`）或设置 `GOOGLE_FLOW_PROXY` / `HTTPS_PROXY`。
   - 若遇 `INSUFFICIENT_CREDITS` 或 `CREDIT_CAP_EXCEEDED`，明确告知当前预估积分与上限/余额，不要强行重试。
   - 若遇 `AUTH_REQUIRED` / `CAPTCHA_OR_CHALLENGE`，立即暂停并请用户手动登录验证或更新 Cookie。
