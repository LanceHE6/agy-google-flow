# Google Flow Studio 插件规则

- 与 Google Flow 交互时，优先直接调用 `google-flow_studio` MCP 工具：`flow_get_account_status`、`flow_generate`、`flow_get_job`、`flow_cancel_job`、`flow_list_models`、`open_studio`、`flow_extract_keyframes`，节点画布工作流工具 `flow_list_workflows`、`flow_get_workflow`、`flow_save_workflow`、`flow_delete_workflow`、`flow_run_workflow`、`flow_resume_workflow_run`、`flow_get_workflow_run`、`flow_cancel_workflow_run`，以及 Remote GPU Worker 工具 `flow_check_remote_worker`、`flow_configure_remote_worker`、`flow_shutdown_remote_worker`；按需启动 Colab 运行时优先调用插件集成的 `google-flow_colab`（`colab-mcp`）工具。
- **参考视频复刻工作流**：当用户提供本地参考视频要求复刻动作与内容时，可先调用 `flow_extract_keyframes` 批量抽取动作关键帧，再在工作流中使用 `motion_script`（时间轴动作脚本节点）结合 `image_gen`（角色换装/关键帧）与 `video_gen`（首尾帧模式）+ `video_concat` 完成分段复刻与拼接；若已部署 Colab / Remote GPU Worker（`colab/google_flow_worker.ipynb`），优先使用 `video_input` + `motion_transfer` + `bgm_gen` + `video_concat`（如 `preset_mmd_motion_bgm`）完成逐帧动作复刻与 AI 配乐混音。
- 当用户说「打开 Google Flow」「用 Flow 生图 / 生视频」或询问账号、积分与队列状态时，遵循 `google-flow` skill，使用上述直接 MCP 工具并按需调用 `open_studio`（可传 `view: "workflow"` 与 `workflowId` 打开节点画布）打开或刷新侧边栏工作台。
- **工作流运行、选图卡点与按需拉起 Colab GPU（`waiting_worker`）**：
  - 调用 `flow_run_workflow` 后若返回 `waitingForInput: true`（`picker` 选图卡点），向用户展示 `candidates` 候选图供选择，随后调用 `flow_resume_workflow_run({ runId, selectedIndices })`（或 `selectedPaths`）继续执行下游；
  - 若返回 `waitingForWorker: true`（上游 Flow 节点已完成，即将进入远程 GPU 节点但 Worker 未上线或已超时回收），**不要提前空跑 Colab**：直接通过插件集成的纯 Node.js `google-flow_colab`（`server/colab-mcp-server.mjs`，零 `uv`/Python 依赖）调用 `open_colab_browser_connection({ notebook_url: colabNotebookUrl })` 打开预设 L4 GPU 元数据的 `google_flow_worker.ipynb`（或用户配置的个人 Drive 笔记本），按 `requiredCapabilities` 只开启本次所需能力并执行 Cell 1–4；**执行耗时 Cell（如 Cell 2 装包、Cell 4 常驻启动）时优先调用 `run_code_cell_async`（Cell 4 传 `watchOutputPattern: "trycloudflare\\.com[\\s\\S]*Bearer Token"`）**——若返回 `status: "running"`，直接用 `run_command` 后台运行返回的 `waitCommand`（`WaitMsBeforeAsync: 500`）并立即结束本轮，等待系统在 Cell 完成或匹配输出时自动唤醒（**禁止用固定定时/sleep 轮询空等**）；唤醒后读取输出的 Worker URL 与 Bearer Token 调用 `flow_configure_remote_worker({ url, token, releaseAfterRun: true })`，再调用 `flow_resume_workflow_run({ runId })` 无缝续跑（如浏览器会话不可用，则引导用户手动运行 Notebook 后提供 URL/Token）；
  - 若返回 `timedOutWhileWaiting: true`，轮询 `flow_get_workflow_run({ runId })` 直至完成、暂停或中止。
- **对话内直接回显生成结果**：
  - **图片生成完成**：先调用 `open_studio({ focusJobId: job.id })` 同步画廊，再将每张生成的本地图片复制到当前对话的 artifact 目录（`<appDataDir>/brain/<conversation-id>/`），在回复中用 `![生成结果](/绝对路径/文件名)` **直接内联显示到聊天栏**，并附带原始输出文件的 `file://` 可点击链接、使用模型与消耗积分。
  - **视频生成完成**：立即调用 `open_studio({ focusJobId: job.id })` 在侧边栏聚焦对应视频方便直接播放，同时在聊天栏回复视频文件的 `file://` 可点击链接、模型/时长参数与消耗积分。
- 当用户消息包含 `[google-flow-action:login]`、`[google-flow-action:check_login]` 或 `[google-flow-action:generate]` 时，必须先阅读并严格遵循 `google-flow` skill 的对应流程：
  - `[google-flow-action:login]` / `[google-flow-action:check_login]`：调用 `flow_get_account_status({ refresh: true })` 检查持久化会话与实时积分，并同步 `open_studio`；若未登录或会话受阻，引导用户在侧边栏「账号 / Cookie」面板使用「独立窗口登录」或导入本地浏览器 Cookie 后再次检测。
  - `[google-flow-action:generate]`（如侧边栏「AI 润色并生成」触发）：保留用户原意，按需将中文提示词润色/翻译为清晰的英文 `optimizedPrompt`，再调用 `flow_generate({ ..., wait: true })` 执行真实生成；若返回 `timedOutWhileWaiting: true`（常见于较长的视频渲染），轮询 `flow_get_job({ jobId })` 直至任务完成或失败，并按上述规则在聊天栏回显结果。
- 严格安全与防超量消费边界：
  - 遇到登录墙（`AUTH_REQUIRED`）、二次验证、账号选择（`NEEDS_ATTENTION`）、交互式 CAPTCHA 或 `PUBLIC_ERROR_UNUSUAL_ACTIVITY`（`CAPTCHA_OR_CHALLENGE`）时（无论单次任务还是工作流执行），**必须立即停止并保留已完成的上游缓存，提示用户手动完成验证或重新导入 Cookie，绝不尝试绕过**。
  - 遇到积分/算力熔断错误（`GPU_MODEL_BLOCKED`、`CU_CAP_EXCEEDED`、`CREDIT_CAP_EXCEEDED`、`CREDIT_RESERVE_REACHED`、`INSUFFICIENT_CREDITS`）时，**绝不绕过或调高限额、绝不点击任何购买积分/升级付费按钮**，必须如实向用户汇报当前消耗、水位线与阻断原因，由用户明确决策或调整配置；远程 GPU 任务失败或 OOM 时**绝不自动重试**，避免空烧 Colab Compute Units。
  - 任务结束后若用户不再继续使用远程算力，提醒或按用户要求调用 `flow_shutdown_remote_worker` 主动触发 Colab `unassign()` 释放运行时。
  - 严禁在日志、状态文件、工作流导出或回复中输出原始 Cookie 与 Remote GPU Worker Bearer Token（`remoteWorkerToken`）。
