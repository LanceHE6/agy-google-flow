# Google Flow Studio 插件规则

- 与 Google Flow 交互时，优先直接调用 `google-flow_studio` MCP 工具：`flow_get_account_status`、`flow_generate`、`flow_get_job`、`flow_cancel_job`、`flow_list_models`、`open_studio`。
- 当用户说「打开 Google Flow」「用 Flow 生图 / 生视频」或询问账号、积分与队列状态时，遵循 `google-flow` skill，使用上述直接 MCP 工具并按需调用 `open_studio` 打开或刷新侧边栏工作台。
- 当用户消息包含 `[google-flow-action:login]`、`[google-flow-action:check_login]` 或 `[google-flow-action:generate]` 时，必须先阅读并严格遵循 `google-flow` skill 的对应流程：
  - `[google-flow-action:login]` / `[google-flow-action:check_login]`：调用 `flow_get_account_status({ refresh: true })` 检查持久化会话与实时积分，并同步 `open_studio`；若未登录或会话受阻，引导用户在侧边栏「账号 / Cookie」面板导入本地浏览器 Cookie 或手动完成登录后再次检测。
  - `[google-flow-action:generate]`（如侧边栏「AI 润色并生成」触发）：保留用户原意，按需将中文提示词润色/翻译为清晰的英文 `optimizedPrompt`，再调用 `flow_generate({ ..., wait: true })` 执行真实生成；若返回 `timedOutWhileWaiting: true`（常见于较长的 Veo 视频渲染），轮询 `flow_get_job({ jobId })` 直至任务完成或失败，并在对话中同步结果。
- 严格安全边界：遇到登录墙（`AUTH_REQUIRED`）、二次验证、账号选择（`NEEDS_ATTENTION`）、交互式 CAPTCHA 或 `PUBLIC_ERROR_UNUSUAL_ACTIVITY`（`CAPTCHA_OR_CHALLENGE`）时，**必须立即停止并提示用户手动完成验证或重新导入 Cookie，绝不尝试绕过**；严禁在日志、状态文件或回复中输出原始 Cookie / Token。
