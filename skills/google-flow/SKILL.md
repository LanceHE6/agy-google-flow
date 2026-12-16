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
- `open_studio({ focusJobId?, notice?, view?, workflowId? })`：打开或刷新侧边栏工作台面板；传 `view: "workflow"` 与可选 `workflowId` 可直接切换至节点画布视图。
- `flow_get_account_status({ refresh?, checkRecaptcha? })`：查询/刷新当前登录状态、Google 账号邮箱、实时剩余积分（`nzlxg`）、可用模型（`HTrJv`）、队列汇总与（可选）项目页 `recaptchaReady` 状态。
- `flow_list_models({})`：返回支持的图片模型（`Nano Banana 3`、`Nano Banana 2.1`、`Nano Banana 2 Lite`，支持 14 种画幅比例、按模型支持 `1k`/`2k` 画质与 `low`/`medium`/`high` 思考深度）与视频模型（`Omni 1.2 Flash`、`Veo 3.1 - Lite`，支持 `frames`/`ingredients` 模式与按模型适配的分辨率/时长）。
- `flow_generate({ mode?, videoMode?, prompt, optimizedPrompt?, model?, aspectRatio?, count?, duration?, resolution?, thinkingLevel?, referenceImagePath?, referenceImagePaths?, endFramePath?, projectId?, maxCredits?, autoTranslatePrompt?, wait?, waitTimeoutMs? })`：在调用前先校验本地参考图路径与视频画幅参数（`16:9` / `9:16`），创建队列任务并由无头 Playwright 驱动执行。
- `flow_get_job({ jobId })`：查询任务最新进度（`queued` / `running` / `completed` / `failed` / `cancelled`）、阶段百分比与输出文件路径。
- `flow_cancel_job({ jobId })`：取消排队中的任务，或中止正在运行的生图/生视频任务（含视频 `CK0Pk` 远端取消）。
- `create_job` / `update_job` / `set_auth_status`：保留用于兼容手动或外部任务记录同步。

### 创意节点画布工作流工具
- `flow_list_workflows({})`：列出 4 个内置只读预设与全部用户保存的工作流定义。
- `flow_get_workflow({ id })`：获取指定预设或用户工作流的完整节点、连线与配置。
- `flow_save_workflow({ id?, name?, description?, nodes?, edges?, duplicateFromId? })`：保存、更新或基于 `duplicateFromId` 复制工作流（自动执行 Zod Schema、端口兼容性与 DAG 无环校验；内置预设只读不可覆盖）。
- `flow_delete_workflow({ id })`：删除指定用户工作流（内置预设不可删除）。
- `flow_run_workflow({ workflowId, granularity?, startNodeId?, force?, reuseRunId?, projectId?, wait?, waitTimeoutMs? })`：执行工作流（支持 `full` 整图、`from_node` 从指定节点往下跑、`node` 单节点运行），自动复用跨运行缓存并同步产出到当前 `activeProjectId` 画廊；支持 `wait` / `waitTimeoutMs`（默认 `wait: true`、`50000` ms）。
- `flow_resume_workflow_run({ runId, nodeId?, selectedIndices?, selectedPaths?, force?, wait?, waitTimeoutMs? })`：恢复处于 `waiting_input` 的选图卡点节点（传入 `selectedIndices` 或 `selectedPaths`），或在 `failed` / `cancelled` 后复用上游已完成缓存从断点继续执行。
- `flow_get_workflow_run({ runId })`：查询工作流运行状态、各节点 `nodeStates`、缓存命中与输出文件路径。
- `flow_cancel_workflow_run({ runId })`：取消运行中或等待中的工作流及其关联的底层生成任务。

### 面板专用工具（`visibility: ["app"]`）
- `get_state({})`、`update_settings(...)`、`delete_job({ jobId })`
- `get_media_preview({ path, includeVideoDataUrl? })`、`save_media_copy({ sourcePath, targetPath? })`（同时支持已记录的工作流产物、上传参考图与 `workflow-frames/` 提取帧）
- `export_workflow({ id })`、`import_workflow({ jsonText })`、`list_workflow_runs({ workflowId?, limit? })`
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

### 3. 节点画布工作流编排与执行
1. **查看与切换画布**：
   - 调用 `flow_list_workflows({})` 查看 4 个内置只读预设与已有自定义工作流：
     - `preset_t2i_pick_i2v`：文生图 → 选图 → 图生视频
     - `preset_first_last_frames`：首尾帧转场视频
     - `preset_character_multiscene`：角色一致多场景套图（含 `media` + `template` 变量拼接）
     - `preset_continuous_shot`：连续镜头续拍与拼接（`video_gen` → `frame_extract(末帧)` → `video_gen` → `video_concat`）
   - 需要修改预设时，调用 `flow_save_workflow({ duplicateFromId: "preset_...", name: ... })` 复制为可编辑的自定义工作流；节点支持 `prompt`、`template`、`media`、`image_gen`、`video_gen`、`picker`、`frame_extract`、`video_concat`、`output`（4 种强类型端口：`text`、`image`、`images`、`video`，其中 `images` 连入 `image` 口会自动取第 1 张降级）。
   - 调用 `open_studio({ view: "workflow", workflowId })` 可在侧边栏工作台直接打开并聚焦对应画布。
2. **执行、选图卡点（`picker`）与跨运行断点续跑**：
   - 调用 `flow_run_workflow({ workflowId, granularity?, startNodeId?, wait: true })` 启动执行。
   - 若遇到开启「暂停等待选择」的 `picker` 节点，`flow_run_workflow` 会立即唤醒并返回 `{ ok: true, waitingForInput: true, waitingNodeId, candidates, run }`。将候选图路径/编号展示给用户确认后，调用 `flow_resume_workflow_run({ runId: run.id, selectedIndices: [...] })`（或传 `selectedPaths`）继续执行下游节点。
   - 若返回 `timedOutWhileWaiting: true`，间隔轮询 `flow_get_workflow_run({ runId: run.id })` 直至终态或 `waiting_input`；若后续节点因临时错误或风控中断，已完成的上游节点缓存会保留在 `workflow-runs.json` 中，待问题解决后可直接调用 `flow_resume_workflow_run({ runId: run.id })` 续跑。
   - `frame_extract` 节点优先使用内置 `ffmpeg-static`（或系统 `ffmpeg`）抽帧；若均不可用则自动回退到插件内置 Playwright/Chromium 离屏 `<video>` + `<canvas>` 截帧并落盘 PNG 至 `<dataDir>/workflow-frames/`。
   - `video_concat` 节点支持动态多路有序 `video` 输入（`clip_1`, `clip_2`, ...）及转场效果（`none` 硬切 / `fade` 交叉淡化 / `fadeblack` 渐黑过渡，时长 `0.2–2.0s`），内置 `ffmpeg-static` 开箱即用，拼接落盘 MP4 至 `<dataDir>/workflow-videos/`。
   - 若工作流执行期间遇到 `AUTH_REQUIRED`、`NEEDS_ATTENTION` 或 `CAPTCHA_OR_CHALLENGE`，工作流会立即失败/中止并保留上游缓存，**绝不尝试绕过**，应提示用户手动完成验证后恢复运行。
