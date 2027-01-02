---
name: flow-director
description: >-
  End-to-end AI Director for Google Flow Studio (`[google-flow-action:director]`
  or natural-language production requests): turns a one-sentence concept into a
  finished 2D anime short drama, music video (MV), dance/motion-transfer clip,
  or multi-shot cinematic short without manual node wiring. Guides the user
  through concept & shot list, 2K character turnaround & empty scene assets via
  Nano Banana 3, N×5s single-window MiniMax-H3 workflow assembly, on-demand
  Colab GPU rendering & auto-release, and frame-by-frame review with cached
  single-clip patching.
  当用户触发 `[google-flow-action:director]`，或要求在 Google Flow Studio
  中一站式导演制作动漫短剧、音乐 MV、舞蹈动作复刻视频或电影感多镜头短片时使用。
---

# Google Flow Studio — AI Director SOP

本 Skill 作为 `google-flow` 插件的内置导演工作流，帮助普通用户把一句创意想法转化为完整成片（动漫短剧 / 音乐 MV / 舞蹈动作复刻 / 多镜头电影短片），**全程屏蔽 19 节点画布的手动连线细节**，通过清晰的导演确认卡点推进制作，底层自动编排 `google-flow_studio` 与 `google-flow_colab` MCP 工具。

> 底层工具细则、登录/代理排障与熔断错误码请配合 [google-flow SKILL.md](../google-flow/SKILL.md) 与 [AGENTS.md](../../rules/AGENTS.md) 执行。

---

## 0. 触发解析与交互准则

### 0.1 解析入口参数
- **Studio UI 触发（`[google-flow-action:director]`）**：Studio 的 AI 导演弹窗默认直接发起全新创作项目，解析弹窗发送的双语结构化字段：
  - `片型` / `Project Type`：`anime_short`（动漫短剧）| `music_mv`（音乐 MV）| `motion_transfer`（动作复刻）| `cinematic_short`（电影感短片）
  - `核心创意` / `Core Idea`：用户的一句话核心创意或剧情梗概
  - `画风锁定` / `Visual Style`：预设或自定义画风描述；若留空或为 `"由导演根据创意自动匹配"` / `"Auto-matched to idea"`，则在 Stage 1 结合片型给出 2–3 个清晰风格选项供用户定调
  - `目标时长` / `Target Duration`：`5s`（`1×5s`）| `10s`（`2×5s`）| `15s`（`3×5s`）| `20s`（`4×5s`）（或自然语言指定的时长）
  - `对白与音频` / `Dialogue & Audio`：`ja` | `zh` | `en` | `bgm_only`（自然语言中的 `ko` / `instrumental` / 纯配乐按对应语种标签或 `bgm_only` 映射）
  - `配音方式` / `Voice Mode`：`qwen_tts`（独立配音，短剧默认推荐）| `h3_native`（原生音画）| `bgm_only`（仅配乐，MV/动作复刻默认）
  - `1080p 超分` / `1080p Upscale`：`是 (video_upscale)` / `Yes (video_upscale)` 或 `否` / `No`
  - `关键帧先行` / `Keyframe First`：`是 (FL2VA)` / `Yes (FL2VA)` 或 `否` / `No`
  - `烧录字幕` / `Burn Subtitles`：`是 (SRT/ASS)` / `Yes (SRT/ASS)` 或 `否` / `No`
- **通过对话附带画布上下文（`[Google Flow Studio — Live Workflow Canvas Context]`）**：若用户希望在已有画布上继续修改或精修，可在画布工具栏点击「同步给 AI / 问 AI」将实时画布上下文附带进对话：
  - **已保存工作流（含持久化 `workflowId`）**：如需完整节点参数可调用 `flow_get_workflow({ id: workflowId })` 读取已有素材与结构避免重复生成；若目标为只读预设（`isPreset: true`），修改时务必在 `flow_patch_workflow` 中传 `autoDuplicate: true`（或在 `flow_save_workflow` 中传 `duplicateFromId`）。
  - **未保存草稿（`isDirty: true` 或无持久化 `workflowId`）**：**切勿调用 `flow_get_workflow`**（会返回 `NOT_FOUND`）；直接读取该上下文块内联附带的完整未保存草稿图 JSON，整合并改完后通过 `flow_save_workflow` 落盘保存。
- **自然语言触发**：自动归纳上述要素；仅对缺失的关键决策提问，不重复询问用户已明确的内容。

### 0.2 导演沟通原则
1. **单卡点、低负担**：每次只提 1 个需要拍板的问题，给出不超过 3 个编号选项方便回复数字；在关键节点（脚本/分镜、2K 资产、上云渲染）获得明确确认后再花积分或算力。
2. **绝不暴露底层噪音**：不要向用户倾倒原始工作流 JSON、端口 ID 或让用户手动画连线；用导演语言汇报（镜头表、角色定妆、场景空镜、渲染预计耗时与 CU 成本）。
3. **按需预检**：动用 Flow 生图前可先调 `flow_get_account_status({ refresh: false })` 确认账号已登录且积分充足；Studio 导演弹窗默认发起全新创作，若用户另行通过「同步给 AI / 问 AI」在对话中附带 `[Google Flow Studio — Live Workflow Canvas Context]`，再按 0.1 规则复用画布已有资产（已持久化调 `flow_get_workflow`，未保存草稿直接读内联图 JSON）。

---

## 1. 管线 A：多镜头短剧（`anime_short` / `cinematic_short`）

适用于带人物表演、镜头切换与同期声对白的 2D 动漫短剧或写实电影短片。

### 同族同构双轨选型（v1.4.0 核心约束）
> **严禁在单条工作流中混用 `FL2VA`（`i2v` / `flf2v`）与 `Ref2VA`（`r2v`）**：混用会在 Colab 上触发 `LOADED_MODEL_TAG` 卸载与二次拉取/重载另一套 33B DiT（~25–44 GB），大幅拖慢渲染并浪费 CU。单条工作流必须保持**全段同族同构**，由导演按入口参数与片型锁定以下两条轨道之一：

- **轨道 A — 关键帧先行 `FL2VA`（`mode: "i2v"` / `"flf2v"`）**：
  - **适用场景**：用户勾选 `关键帧先行: 是 (FL2VA)` / `Keyframe First: Yes (FL2VA)`，或强构图、强镜头调度控制的电影感短片、动作镜头与视觉主驱动短剧。
  - **连续性机制**：先用 `Nano Banana 3` 生成 2K 基础角色/场景设定图，再以设定图为参考逐段生成 **2K 关键首帧**（强转场或精确落点镜头可补尾帧），经用户确认每一镜构图后再统一组装 `mode: "i2v"` / `"flf2v"` 工作流；连续动作镜头通过 `frame_extract(mode: "last")` 将上段末帧直连下段 `startFrame` 实现像素级接力（**注意**：`FL2VA` 不支持 `refImages` 与 `refAudio`，但可解锁 **`turbo_8` (768p)** 精渲档位；可参考内置预设 `preset_minimax_h3_keyframe_drama`）。
- **轨道 B — 多图参考 + 跨段音色锁 `Ref2VA`（`mode: "r2v"`）**：
  - **适用场景**：多角色对白驱动的 2D 动漫短剧默认轨道（当 `关键帧先行: 否` 时默认采用）。
  - **连续性机制**：生成 2K 角色多视角定妆表 + 严格无人空镜底图，统一组装 `mode: "r2v"` 工作流，并默认串联 **`h3_clip_1.audio`（`.flac`）→ `h3_clip_2.refAudio` / `h3_clip_3.refAudio`** 锁定主角跨段声线；同一场景紧接镜头可选追加 `frame_extract(mode: "last")` → 下段 `refImages` 进一步锁死站位与光影（**注意**：`Ref2VA` 无 `turbo_8` LoRA，精渲档位使用 `576p + latentUpscale: true` 或 `native_20`）。

### 音频路线选型（默认推荐音画解耦独立配音）
- **路线 1 — `qwen_tts` 独立配音（对白短剧默认推荐，告别 4 步电音与字幕漂移）**：
  - 使用 1 个 **Qwen3-TTS 1.7B `voice_gen` 节点（`mode: "script"` 多角色剧本模式）**统一合成全剧中文/多语种对白：中文短剧优先使用 **`Qwen3-TTS-12Hz-1.7B-CustomVoice` 内置声优**（如 `Serena` + `Vivian`，其他角色可选 `Uncle_Fu` / `Dylan` / `Eric` / `Ryan` / `Aiden` / `Ono_Anna` / `Sohee`）配合**逐句强情绪 `line.instruct` 指令**，避免全剧单一平淡朗读腔；需要定制全新声线或克隆外部音色时，再分别切换为 `VoiceDesign`（`voiceSource: "design"`）或 `Base` 克隆（`refAudioPath` / `voiceSource: "clone"`）。在 `lines` 中按 MiniMax-H3 单窗实际时长 **`clipDurationSec: 5.17`**（`clipIndex: 1..N`、`offsetSec: 0.25`、`fitToClipSlot: true`、`generateSubtitles: true`）排布逐镜台词。
  - 连线：`voice_gen.audio → video_concat.voice`、`voice_gen.subtitles → video_concat.subtitles`、`bgm_gen.audio → video_concat.bgm`；`video_concat` 默认 **`muteOriginalAudio: true`、`loudnessNormalize: true`、`bgmDucking: true`**（若需保留少量 H3 环境底噪，可关静音并设 `originalAudioVolume: 0.15–0.3`、`voiceVolume: 1.0`）。
  - **关键约束**：启用 `voice_gen` 独立配音时，MiniMax-H3 画面提示词只聚焦表演、眼神、肢体与自然说话口型开合，**严禁在画面提示词中写入中文台词文本、`<d>` 标签或画面字幕**（彻底根除 H3 画面乱蹦乱码中文字幕的问题）；同时**严禁对 2D 动漫硬套真人 LatentSync（`tts_lipsync`）**，避免毁坏二维线条与脸型。
  - Colab Cell 1 同步勾选 **`ENABLE_VOICE_GEN = True`**。
- **路线 2 — `h3_native` 原生音画（备选）**：直接由 MiniMax-H3 同期生成口播对白与环境音，推荐使用 **轨道 A `FL2VA` + `turbo_8`** 显著降低 4 步电音感，或走轨道 B `h3_clip_1.audio → h3_clip_i.refAudio` 跨段音色锁。
- **路线 3 — `bgm_only` 仅配乐（备选）**：无人物对白，使用 `bgm_gen`（ACE-Step 1.5 / DiffRhythm 2）连入 `video_concat.bgm`，`muteOriginalAudio: true` 或保留轻环境音。

### Stage 1：定调、风格锚点、反跳切分镜与 N × 5s 脚本
1. **锁定逐字复用的英文视觉风格锚点（Visual Style Anchor）**：
   - 拟定 1 句精炼、无歧义的英文风格声明，明确媒介、线条/光影质感与色彩倾向，并**显式排除冲突质感**（例如 2D 动漫需明确排除写实胶片颗粒、3D 塑料渲染与真人皮肤纹理；写实电影短片需明确镜头焦段、胶片/数字影调与排除卡通描边）。
   - 该句子将在**所有角色设定图、场景空镜图、每镜关键帧与每一段视频提示词中逐字原样复用**，防止跨镜画风漂移。
2. **反跳切镜头语言铁律（30-Degree Rule + 景别交替矩阵 + 180° 轴线）**：
   - **严禁相邻硬切同景别 + 同机位**：硬切相邻两镜必须**至少跳一档景别，或机位角度变化 ≥ 30°**，彻底消灭“机位不动、人物瞬间位移”的业余跳切感。
   - **景别交替矩阵（每镜必标 3 要素）**：分镜表中每一镜都必须显式标注 **景别 + 机位角度 + 运镜动作**：
     - 景别标签：`WS`（建立全景）/ `MS`（双人中景）/ `OTS-L` 或 `OTS-R`（左/右过肩正反打）/ `CU`（单人特写）/ `Insert`（桌面/手部/道具俯拍特写）。
     - 机位角度：例如正面平视、左侧 45°、右侧过肩 35°、45° 俯拍、低角度仰拍。
     - 运镜动作：例如缓推（slow push-in）、缓拉（slow pull-back）、微摇（subtle pan）、静止呼吸（locked-off breathing hold）。
   - **180° 轴线铁律**：同场戏中角色左右站位（如角色 A 恒在画面左侧向右看，角色 B 恒在画面右侧向左看）与视线朝向跨镜严禁穿轴反转。
3. **按 5 秒单窗切分总时长**：
   - `5s` = `1 × 5s`（仅当无外挂配音、无外挂 BGM、未静音原声、未开启 `loudnessNormalize` 且无字幕时直连输出/超分并省略 `video_concat`），`10s` = `2 × 5s`，`15s` = `3 × 5s`，`20s` = `4 × 5s`（单个 `video_concat` 节点最多支持 24 槽，常规短片建议 2–6 段）。
   - 每段 5s 聚焦 1 个核心戏剧动作或 1–2 个紧密衔接的小节拍，保证情绪起承转合清晰。
4. **角色、场景与台词节奏**：
   - **角色锚点**：为每位出场角色设定高辨识度的外观特征（轮廓、发色/发型、标志性服装或配饰），便于跨角度锁脸与锁装；走 `qwen_tts` 时同步规划每个角色的声线方案（中文短剧优先绑定 `CustomVoice` 内置声优，如 `Serena` / `Vivian` / `Uncle_Fu` / `Dylan` / `Eric` / `Ryan` / `Aiden` / `Ono_Anna` / `Sohee`，搭配逐句强情绪 `line.instruct`；需定制新声线或克隆外部音频时再选 `VoiceDesign` `voiceSource: "design"` 或 `Base` `voiceSource: "clone"`）。
   - **场景光影反差**：为不同场次或情绪转折规划明显的光照/色温区分（如冷蓝雨夜外景 vs 暖琥珀室内特写），提升剪辑节奏感。
   - **台词节奏**：每段 5s（实际 `5.17s` 槽位）内的对白控制在舒适语速范围（中文约 8–18 字，英文约 8–14 词），并为说话人分配固定编号（`S1`、`S2`），贯穿全片不混用；走 `qwen_tts` 时由 `voice_gen` 自动生成精确对齐的 SRT 字幕，走 `h3_native` 且开启 `烧录字幕: 是` 时同步规划每段字幕时间轴。
5. **卡点 1（脚本、配音与轨道确认）**：向用户呈现简洁的「选定画面轨道（轨道 A `FL2VA` / 轨道 B `Ref2VA`）+ 配音方式（`qwen_tts` / `h3_native` / `bgm_only`）+ 风格锚点 + 角色（含声线卡）/场景清单 + 逐段 5s 镜表（景别/机位角度/运镜/动作/台词）」，获准后再进入 Stage 2。

### Stage 2：解耦生成 2K 基础资产与（轨道 A）差异化逐镜关键帧（Flow `Nano Banana 3`, `2k`, `16:9`）
使用 `flow_generate`（`mode: "image"`, `model: "Nano Banana 3"`, `resolution: "2k"`, `aspectRatio: "16:9"`, `thinkingLevel: "medium"`, `count: 1`）生成基础资产：
1. **角色多视角定妆表（Character Turnaround Sheet）**：
   - 每位主要角色生成 1 张干净的 16:9 多视角参考图（正面、侧面、背面、3/4 侧面同屏排布，纯色中性背景，全身或七分身比例统一，**严禁任何文字标签、标注框、字样或水印**），开头或结尾附带逐字 Visual Style Anchor。
   - 如某角色含关键手持道具，一并在定妆描述中固定材质与配色。
2. **纯空镜场景底图（Strictly Empty Scene Plates）**：
   - 每个独立场景/光照状态生成 1 张**严格无人物、无路人、无角色入镜**的环境空镜，复用完全相同的 Visual Style Anchor，锁死建筑结构、材质与主光源方向。
3. **轨道 A（`FL2VA`）追加：差异化逐镜 2K 关键帧（Per-Shot Keyframe Stills）**：
   - 仅在走**轨道 A（关键帧先行）**时执行：以步骤 1–2 产出的基础角色定妆图与场景空镜作为 `referenceImages`，用 `Nano Banana 3`（`2k`, `16:9`）为每个独立起镜生成 1 张构图、景别与光影锁死的 **2K 关键首帧**（若本段含大幅转场或指定落幅画面，可补生 1 张关键尾帧走 `flf2v`；与上段同一场景无缝衔接的连续镜头可省略独立首帧，改由上段 `frame_extract(mode: "last")` 自动接力）。
   - **差异化关键帧出图铁律（防跳切必守）**：
     - **仅建立全景（`WS`）与双人中景（`MS`）**复用全景空镜 `scene_plate` 的构图与机位透视。
     - **单人特写（`CU`）、过肩正反打（`OTS-L`/`OTS-R`）、桌面道具俯拍（`Insert`）**生成关键帧时，全景空镜**仅作为冷暖色调、光影方向与建筑材质参考**；生图提示词中**必须显式要求全新机位角度、近景/特写构图、长焦浅景深虚化背景（shallow depth of field, soft bokeh background）与符合 180° 轴线的视线方向**，严禁复刻全景机位导致硬切跳切！
4. **视觉质检与对话内直显（卡点 2）**：
   - 逐张检查成图是否存在文字杂讯、人物多余肢体、风格偏移、空镜误入人物，以及轨道 A 相邻两镜是否严格满足景别/机位 ≥ 30° 差异与 180° 轴线一致；有问题仅重出对应单张。
   - 按插件规范先调 `open_studio({ focusJobId })`，并将图片复制到当前对话 artifact 目录，以 `![资产名称](/绝对路径/文件名)` 内联回显并附 `file://` 链接，请用户确认定妆、场景（及轨道 A 的每镜关键帧）后再进入视频阶段。

### Stage 3：N × 5s 单窗 MiniMax-H3 工作流自动组装

> **关键开源工程规范（必守）**：
> 开源权重 ComfyUI MiniMax-H3 的原生时序上下文窗口为 **5 秒（124 帧 @ 24fps）**。如果把 10s–15s 的多镜头长脚本塞进单个 `minimax_h3_video` 节点走 `MiniMaxH3ContextWindows` 滑动窗口，整段脚本会被反复注入每一个 ~5s 窗口，导致**动作循环复读、台词重复念白与镜头结构崩坏**。
> 因此，凡总时长 **> 5 秒**的多镜头叙事短片，**必须拆分为 N 个独立的 5 秒单窗 `minimax_h3_video` 节点**，再通过 `video_concat` 顺序拼接！且全条工作流严格保持单一模型族（全部 `FL2VA` 或全部 `Ref2VA`）。

#### 3.1 节点拓扑与连线规范
为每段 `i = 1..N` 建立独立支路并汇入总剪辑线：
- **提示词节点（`prompt`）**：`prompt_clip_i`（`data.config: { text: "<结构化多模态提示词>" }`）→ `out` 连入 `h3_clip_i.prompt`。
  - **为何必须外挂 `prompt` 节点**：`minimax_h3_video.data.config.prompt` 有 4000 字符内联上限，经由 `prompt` 节点输入可彻底绕过长度截断并方便后续单段热修。
- **按轨道连线参考素材与连续性端口**：
  - **轨道 A（关键帧先行 `FL2VA`）**：
    - `h3_clip_i` 设 `mode: "i2v"`（仅首帧）或 `mode: "flf2v"`（首尾双帧）；独立起镜将关键首帧 `media` → `h3_clip_i.startFrame`（`flf2v` 另接尾帧 → `endFrame`）。
    - 与上段紧接的连续动作镜头：串联 `h3_clip_{i-1}.video` → `frame_extract(mode: "last")` → `h3_clip_i.startFrame`，实现像素级零跳变续拍（参考内置预设 `preset_minimax_h3_keyframe_drama`）。
  - **轨道 B（多图参考 + 音色锁 `Ref2VA`）**：
    - `h3_clip_i` 设 `mode: "r2v"`；参考图节点 `media_clip_i`（`data.config: { mode: "list", mediaPaths: [path1, path2, ...] }`）→ `images` 连入 `h3_clip_i.refImages`。
    - **顺序强一致**：`mediaPaths` 的数组顺序**必须与提示词中 `<Picture 1>`、`<Picture 2>`、…、`<Picture K>` 逐一严格对应**；只放入本段实际出场的角色定妆图与本段场景空镜。
    - **跨段音色锁（默认开启）**：将首段主对白片段的原生音轨 **`h3_clip_1.audio`（`.flac`）→ `h3_clip_2.refAudio` / `h3_clip_3.refAudio`** 连线，锁定跨段说话人音色不漂移；同一场景紧接镜头可选追加 `frame_extract(mode: "last")` → `h3_clip_i.refImages` 进一步锁死站位与光影。
- **单窗视频节点（`minimax_h3_video`）粗剪默认配置**：`h3_clip_i`
  - `durationSec: 5`（强制 5 秒 124 帧单窗）
  - `resolution: "480p"`、`stepsMode: "turbo_4"`、`latentUpscale: false`（Stage A 粗剪经济甜点；Stage B 锁种精渲再按轨道升级）
  - `seed: null`（Colab Worker 自动生成真随机整数种子并回传到 `nodeState.outputs.seed`，用于 Stage 5 锁种精渲）
- **独立配音节点（`voice_gen`，路线 1 `qwen_tts` 默认）**：
  - 使用 1 个 `voice_gen` 节点（`mode: "script"`, `language: "zh"` 等, `clipDurationSec: 5.17`, `fitToClipSlot: true`, `generateSubtitles: true`, `speakerPrefixInSubtitles: true`）配置 `characters`（优先设置 `speaker` 如 `"Serena"` / `"Vivian"` 并设 `voiceSource: "preset"`；需定制全新声线时留空 `speaker` 改用 `voiceSource: "design"` + `instruct`；需克隆外部音色时提供 `refAudioPath` / `voiceSource: "clone"`）与逐镜 `lines`（`clipIndex: 1..N`, `offsetSec: 0.25`, `character`, `text`, 强情绪 `instruct`）。
  - 输出连线：`voice_gen.audio → video_concat.voice`；若开启字幕烧录，直连 `voice_gen.subtitles → video_concat.subtitles`。
- **后期三轨母带拼接节点（`video_concat`）与 `5s`（`N = 1`）直连例外**：
  - **多段拼接（`N >= 2`）**：使用 `video_concat`，配置 `slots: ["clip_1", "clip_2", ..., "clip_N"]`，按序接入各 `h3_clip_i.video`；**含对白剪辑必须设 `transition: "none"`**，硬切保留每段首尾音节完整，避免 `fade`/`fadeblack` 叠化吞掉句首/句尾台词。
  - **本机 FFmpeg 三轨母带与字幕（零 GPU 成本）**：
    - **独立配音三轨混音（`qwen_tts` 默认）**：接入 `voice_gen.audio → video_concat.voice`、`voice_gen.subtitles → video_concat.subtitles` 与可选 `bgm_gen.audio → video_concat.bgm`，默认设 `muteOriginalAudio: true`、`voiceVolume: 1.0`、`loudnessNormalize: true`、`bgmDucking: true`（若需保留少量视频原声环境底噪，可设 `muteOriginalAudio: false` + `originalAudioVolume: 0.15–0.3`）。
    - **原生音画母带（`h3_native`）**：默认开启 `loudnessNormalize: true`（对每段原声独立执行 EBU R128 `loudnorm=I=-16:TP=-1.5:LRA=11` 再拼接）；混入 BGM 时开启 `bgmDucking: true`（`sidechaincompress` 有人说话时配乐自动下潜 + `alimiter` 防爆音）。
    - **自动字幕烧录**：走 `qwen_tts` 时直接通过 `voice_gen.subtitles → video_concat.subtitles` 端口注入自动对齐 SRT；走 `h3_native` 且开启 `烧录字幕: 是` 时写入 `video_concat.config.subtitleText`（或外部 `.srt`/`.ass` 至 `subtitlePath`），由本机 FFmpeg 硬烧带 CJK 字体回退与安全边距的 ASS 字幕。
  - **`N = 1`（`durationSec === 5` 单段）直连例外（精确条件）**：仅当 `N = 1` **且同时满足**无外挂配音（`voice` 端口未连）、无外挂 BGM（`bgm` 端口 / `bgmPath` 为空）、`!muteOriginalAudio`、`!loudnessNormalize` 且无字幕（`subtitles` 端口未连且 `subtitlePath` / `subtitleText` 均为空）时，**必须省略 `video_concat`**，直接将 `h3_clip_1.video` 连入 `video_upscale.video`（若开启超分）或 `output.media`（否则会触发 `INVALID_ARGUMENT`）。若单段需要混入配音、BGM、静音原声、响度均衡或烧录字幕中的任意一项，则正常将 `h3_clip_1.video` 接入 `video_concat.clip_1`。
- **可选超分节点（`video_upscale`）**：当开启 `1080p 超分` 时，接入上游 `video_concat.video`（或省略 `video_concat` 时的 `h3_clip_1.video`）→ `video_upscale.video`（动漫短剧用 `modelPreset: "anime"`，电影短片用 `modelPreset: "general"`，`scale: 2`，`targetFps: "keep"` 或 `"24"`，`interpolator: "rife"`）。
- **输出节点（`output`）**：末端接入 `output.media`。

#### 3.2 每段 5s MiniMax-H3 多模态提示词结构
每个 `prompt_clip_i` 采用清晰的六段英文结构（口播对白按目标语种写在 `<d>` 标签内）：

```text
subject_definitions:
- <Subject 1> (<Picture 1>): [Character name, core silhouette, hair, outfit, signature accessory]
- <Subject 2> (<Picture 2>): [Second character if present]
- <Scene> (<Picture K>): [Empty location plate, key architectural/lighting features]

summary:
[1-2 concise sentences stating the 5-second beat objective, emotional shift, and the verbatim Visual Style Anchor.]

retention_analysis:
[1-2 sentences explaining the opening visual hook, kinetic focal point, and camera motivation that keep the 5-second shot engaging.]

detailed_description:
[Verbatim Visual Style Anchor sentence.]
0.0s-1.8s: [Shot size, camera movement, <Subject 1> blocking, hand/object contact, facial expression, and lighting interaction in <Scene>.]
1.8s-3.6s: [Action progression or cut-in reaction; dialogue line in format: S1 speaks calmly: <d>[Chinese] 台词内容。</d>]
3.6s-5.0s: [Beat payoff, micro-expression hold, camera settle for a clean cut into the next clip.]

overall_soundscape:
[Diegetic ambience and foley synced to the action — footsteps, fabric rustle, rain, door latch, wind — with realistic spatial balance.]

non_diegetic_music:
[Subtle underscore mood, instrumentation, tempo, and dynamic curve that leaves clear frequency headroom for spoken dialogue.]
```

提示词校验清单：
- 每张 `<Picture N>` 都在 `media_clip_i.mediaPaths` 对应索引位存在且顺序一致。
- **配音模式分支**：
  - 启用 **`qwen_tts`（`voice_gen` 独立配音）** 时：`detailed_description` 只描写人物表演、视线、肢体动作与**自然说话的唇部开合节奏**，**严禁写入任何中文台词正文、`<d>` 标签或文字/字幕描述**（杜绝 H3 画面乱蹦中文字幕）；台词与说话人统一由 `voice_gen` 节点承接。
  - 启用 **`h3_native`（原生音画）** 时：说话人 ID（`S1`/`S2`）在全片多段中保持同一人物绑定，声线/语气描述一致；对白语言标签规范为 `[Chinese]`、`[Japanese]`、`[English]`、`[Korean]`。
- Visual Style Anchor 在每段 `summary` 与 `detailed_description` 中逐字无改动复用。

### Stage 4：保存画布、按需拉起 Colab GPU 与自动释放
1. **落盘并展示画布**：
   - 调用 `flow_save_workflow({ name, description, nodes, edges, autoLayout: true })` 保存工作流。
   - 调用 `open_studio({ view: "workflow", workflowId })` 在侧边栏呈现自动排版的完整工作流。
2. **卡点 3（渲染预算确认）**：
   - 向用户汇报总段数、画质/是否超分、推荐卡型与预估耗时/CU 消耗（**L4 24GB 约 5 CU/h，480p Turbo-4 单段 5s 实测约 4 分钟**，是 N×5s 单窗性价比甜点；A100/G4 速度更快但单价更高），获得明确同意后再启动执行。
3. **按需拉起 Colab（`waiting_worker`）**：
   - 调用 `flow_run_workflow({ workflowId, wait: true })`；若返回 `waitingForWorker: true`，严格按 `colabFallbackCandidates` 顺序通过 `google-flow_colab` 拉起对应 Notebook：
     - Cell 1 设为 `PROFILE = "Custom"`，**仅开启本次所需开关**：`ENABLE_MINIMAX_H3 = True`（走 `qwen_tts` 独立配音再加 `ENABLE_VOICE_GEN = True`，含配乐加 `ENABLE_BGM_GEN = True`，含超分再加 `ENABLE_VIDEO_UPSCALE = True`，其余关闭以省时省显存）。
     - 先运行 Cell 1 核对 `[Runtime GPU]`：若目标卡无货或被 Colab 降级为 T4（`< 20 GB`，MiniMax-H3 不支持）或 CPU，直接调用 `open_colab_browser_connection({ gpu_type: nextGpu, force_reconnect: true })` 切换下一档——默认 `release_current_runtime: true` 会在切卡前自动执行 `google.colab.runtime.unassign()` 释放旧运行时，防止并发卡上限与空烧 CU。
     - 耗时 Cell（Cell 2 装环境、Cell 4 常驻启动）务必使用 `run_code_cell_async`（Cell 4 传 `watchOutputPattern: "trycloudflare\\.com[\\s\\S]*Bearer Token"`）；返回 `status: "running"` 时用 `run_command` 后台运行 `waitCommand`（`WaitMsBeforeAsync: 500`）并结束本轮等待自动唤醒，**禁止 sleep 轮询**。
   - 获取 Worker URL 与 Bearer Token 后，调用 `flow_configure_remote_worker({ url, token, releaseAfterRun: true })`（**严禁在任何回复或日志中输出 Token**），再调 `flow_resume_workflow_run({ runId, wait: true })` 续跑。
   - 若 `flow_run_workflow` 或 `flow_resume_workflow_run` 返回 `timedOutWhileWaiting: true` 且附带 `waitCommand`，**立即用 `run_command` 后台执行 `waitCommand`（`WaitMsBeforeAsync: 500`）并立即结束本轮**，系统会在工作流完成、暂停或任意节点报错时 `< 1 秒` 即时唤醒（**严禁使用 `schedule` 盲等定时器**，防止早早报错后 Colab GPU 空烧 CU）；仅当无 `waitCommand` 时才回退轮询 `flow_get_workflow_run({ runId })`。完工后核实运行时已自动释放，若仍在线则主动调用 `flow_shutdown_remote_worker({})`。

### Stage 5：逐帧验收 + 粗剪抽卡 → 锁种精渲两阶段闭环
1. **成片回显与多维质检**：
   - 调 `open_studio({ view: "workflow", workflowId })`（或聚焦对应生成任务）方便侧边栏直接流式播放，并在回复中提供最终成片的 `file://` 可点击链接，同时向用户展示各段实际生效的随机种子（来自 `flow_get_workflow_run` 返回的 `nodeStates[id].outputs.seed`）。
   - 按需抽取关键帧或复核成片，重点检查 4 项：
     1. 角色一致性（发色、五官、服装、配饰跨段不串戏）
     2. 手部与道具接触物理（握持、递物、交互无穿模/融化）
     3. 场景光照与剪辑衔接（色调统一、无突兀跳光）
     4. 对白清晰度、跨段音色与口型同步（无吞字、无复读、字幕时间轴与音画对齐）
2. **Stage A（粗剪抽卡 & 缓存级单段热修）**：
   - 初版默认以 `480p + turbo_4`、`seed: null`（真随机）快速出片验表演与节奏。
   - 如果只有局部某一段存在瑕疵（例如 Clip 2 口型偏快或手部畸变），**绝对不要推翻整条工作流重跑**：调用 `flow_patch_workflow({ id: workflowId, updateNodes: [{ id: "prompt_clip_2", configPatch: { text: "<修正后的提示词>" } }] })`（或仅修改对应 `media_clip_2` / 保持 `seed: null` 重抽单段），重新运行 `flow_run_workflow({ workflowId })`——引擎基于每节点指纹缓存自动跳过满意片段，**仅重算被修改的单段及下游 `video_concat` / `video_upscale`**。
3. **Stage B（锁种精渲出片，Locked-Seed Refine）**：
   - 当各段粗剪表演全部定型后，询问用户是否进入高画质精渲；获准后读取各胜出片段的 `outputs.seed`，通过一次 `flow_patch_workflow` 将目标 `h3_clip_i` 的 `seed` 锁死为对应 `outputs.seed` 并升级精渲参数：
     - **轨道 A（`FL2VA`）**：升级至 `resolution: "768p", stepsMode: "turbo_8"` 或 `resolution: "576p", latentUpscale: true`；
     - **轨道 B（`Ref2VA`）**：升级至 `resolution: "576p", latentUpscale: true`，或对关键特写段升级 `stepsMode: "native_20"`。
   - 再次运行 `flow_run_workflow({ workflowId })`：上游 2K 角色/场景图、关键帧、BGM 与提示词 **100% 命中缓存跳过**，在完整保留已认可表演与构图的前提下产出高精成片。

---

## 2. 管线 B：音乐视频 / 歌曲 MV（`music_mv`）

适用于原创歌曲 MV、角色形象 PV 或带独立配乐的节奏剪辑短片。

1. **Stage 1 — 先定音乐，再定画面**：
   - 若用户尚未提供音频，优先通过 `bgm_gen` 锁定曲目：
     - **默认 `engine: "acestep_15"`**：适合纯音乐配乐或高质量多语种人声歌曲，可精确指定 `bpm`（30–300）、`instrumental`、`vocalLanguage`（`auto`/`zh`/`ja`/`en`/`ko`）、`tags`、`lyrics` 与风格 `refAudio`。
     - **可选 `engine: "diffrhythm_2"`**：适合 ~10s 极速带 `[verse]`/`[chorus]` 结构的人声副歌。
   - 若用户已有本地音频，直接作为音乐母带使用（填入 `video_concat.bgmPath`）。
2. **Stage 2 — 节拍分镜与 2K 资产**：
   - 将歌曲结构（前奏 / 主歌 / 副歌 / 尾奏）按 5 秒颗粒拆分为 `N × 5s` 视觉分镜，设计镜头律动与情绪递增曲线。
   - 锁定 Visual Style Anchor，使用 Flow `Nano Banana 3`（`2k`, `16:9`）生成角色多视角定妆图与舞台/外景空镜，内联回显获准。
3. **Stage 3 — 工作流组装与混音连线**：
   - 每段 5s 视觉通过 `prompt_clip_i` + `media_clip_i` → `minimax_h3_video`（`durationSec: 5`, `mode: "r2v"`, `resolution: "480p"`, `stepsMode: "turbo_4"`）生成；若歌曲纯外挂 BGM，在每段视频提示词中将 `non_diegetic_music` 写为静音或极轻氛围，避免与主曲目打架。
   - 将所有 `h3_clip_i.video` 接入 `video_concat` 的 `clip_1..clip_N`，并将 `bgm_gen.audio` 接入 `video_concat.bgm`（或填本地 `bgmPath`）。
   - 混音参数建议：`muteOriginalAudio: true`（纯 MV 播放）或保留轻量环境声（`bgmVolume: 0.85`–`1.0`）；蒙太奇抒情转场可选 `transition: "fade"` 或 `"fadeblack"`（`transitionDuration: 0.4–0.6`），`bgmFadeOut: 1.0–1.5`。
   - 末端按需接 `video_upscale` → `output`。
4. **Stage 4–5 — 按需拉起 Colab 渲染与单段热修**：
   - Cell 1 仅开启所需能力（如 `ENABLE_BGM_GEN = True` + `ENABLE_MINIMAX_H3 = True` + 可选 `ENABLE_VIDEO_UPSCALE = True`），`releaseAfterRun: true`。
   - 审核卡点节奏与画面质感，单段微调同样走 `flow_patch_workflow` + 缓存跳过。

---

## 3. 管线 C：舞蹈 / 动作复刻（`motion_transfer`）

适用于将用户提供的舞蹈/表演参考视频动作精准迁移到指定角色上。

1. **Stage 1 — 绑定驱动视频与角色参考**：
   - 检查用户参考视频路径，通过 `video_input` 节点绑定（`precompress: true`, `targetResolution: "480p"` 或 `"720p"`, `maxFps: 24`），本机预压缩避免触碰 Cloudflare 95 MiB 上传上限。
   - 若用户已有清晰角色图则直接复用；若只有角色文字设定，先用 Flow `Nano Banana 3`（`2k`）生成正面主图与可选多视角定妆表，内联确认。
2. **Stage 2 — 引擎选型与连线**：
   - **默认首选 `engine: "minimax_h3"`**（需 Colab L4 / A100 / G4，显存 `>= 24 GB`）：
     - 连线：`video_input.video` → `motion_transfer.drivingVideo`；主角色图 `media.image` → `motion_transfer.character`；其余侧面/背面参考图 `media.images` → `motion_transfer.auxCharacter`（支持多图）。
     - 推荐配置：`resolution: "480p"`（L4 稳跑）、`stepsMode: "turbo"`（精修用 `"refine"`）、`autoSplit: true`、`maxSegmentSec: 5`、`segmentOverlapSec: 0`、`preserveAudio: true`；若舞蹈动作幅度极大或需硬锁骨架，可开启 `useControlNet: true`（`controlNetStrength: 0.8`）。
   - **按需回退（仅在无 L4+ 仅可用 T4 或用户显式指定时）**：
     - 切换 `engine: "wan22_animate"`（动漫角色设 `stylePreset: "anime"`，背景替换设 `mode: "mix"` + 可选 `video_matting.mask`；T4 16GB 自动轻量回退）或 `engine: "steadydancer"`。
   - **配乐与后处理**：如需替换新音乐，将 `motion_transfer.video` → `video_concat.clip_1` 并串联 `bgm_gen.audio` → `video_concat.bgm`（`muteOriginalAudio: true`）；若保留原声且无外挂 BGM，则直接省略 `video_concat`，将 `motion_transfer.video` 直连 `video_upscale.video`（如需高清成片）或 `output.media`。
3. **Stage 3–4 — 按需渲染、验收与微调**：
   - Cell 1 仅开启实际用到的模块（`ENABLE_MINIMAX_H3` 或 `ENABLE_MOTION_TRANSFER`，加按需 `ENABLE_BGM_GEN` / `ENABLE_VIDEO_UPSCALE`），`releaseAfterRun: true`。
   - 重点验收四肢轨迹跟随度、转身背面一致性与面部表情保真；如需调整姿态锁强度或切换精修步数，用 `flow_patch_workflow` 局部修改并重跑。

---

## 4. 关键节点配置速查表

| 场景用途 | 节点类型 | 关键配置与连线要点 |
| :--- | :--- | :--- |
| 长提示词载体 | `prompt` | `{ text }` → `out` 连 `minimax_h3_video.prompt`（绕过 4000 字符上限） |
| 有序参考图集 | `media` | `{ mode: "list", mediaPaths: [...] }` → `images` 连 `refImages`（严格匹配 `<Picture 1..K>`） |
| 本地参考视频 | `video_input` | `{ videoPath, precompress: true, targetResolution: "480p" \| "720p", maxFps: 24 }` → `video` |
| 单窗音画视频 | `minimax_h3_video` | `{ mode: "r2v" \| "i2v" \| "flf2v", durationSec: 5, resolution: "480p", stepsMode: "turbo_4", latentUpscale: false, seed: null }`（同条工作流严禁混用 `FL2VA` 与 `Ref2VA`；`r2v` 推荐将 `h3_clip_1.audio` → `h3_clip_2.refAudio` 锁跨段音色；`seed: null` 真随机并回传 `outputs.seed` 供锁种精渲） |
| 末帧连续接力 | `frame_extract` | `{ mode: "last" }` → `FL2VA` 连下段 `startFrame`（参考 `preset_minimax_h3_keyframe_drama`）或 `Ref2VA` 追加至 `refImages` |
| 动作复刻 | `motion_transfer` | `{ engine: "minimax_h3", resolution: "480p", stepsMode: "turbo", autoSplit: true, maxSegmentSec: 5, segmentOverlapSec: 0, preserveAudio: true }` |
| 独立配音与字幕 | `voice_gen` | `{ mode: "single" \| "script", language: "zh", clipDurationSec: 5.17, characters: [{ id, name, speaker, voiceSource, instruct }], lines: [{ clipIndex, offsetSec, character, text, instruct }], speed: 1.0, generateSubtitles: true, fitToClipSlot: true, seed: null }` → `audio` 连 `video_concat.voice`，`subtitles` 连 `video_concat.subtitles`（优先 `CustomVoice` 内置声优 + 逐句强情绪 `line.instruct`；需捏声/克隆时切换 `design`/`clone`；Cell 1 开启 `ENABLE_VOICE_GEN = True`） |
| 双引擎配乐 | `bgm_gen` | `{ engine: "acestep_15" \| "diffrhythm_2", durationSec, instrumental, bpm, vocalLanguage, prompt, lyrics }` → `audio` |
| 三轨母带与字幕 | `video_concat` | `{ slots: ["clip_1", ..., "clip_N"], transition: "none" (对白) \| "fade" (MV), originalAudioVolume, voiceVolume, bgmVolume, muteOriginalAudio, bgmFadeOut, loudnessNormalize: true (多段推荐), bgmDucking: true (有BGM+对白推荐), subtitlePath, subtitleText }` + `voice` / `bgm` / `subtitles` 端口（注：仅当 `N = 1` 且无外挂配音/BGM、`!muteOriginalAudio`、`!loudnessNormalize` 且无字幕时省略本节点，单段视频直连 `video_upscale` 或 `output`，避免 `INVALID_ARGUMENT`） |
| 成片超分补帧 | `video_upscale` | `{ scale: 2, modelPreset: "anime" \| "general", targetFps: "keep" \| "24", interpolator: "rife" }` |

---

## 5. 安全、预算与防超量消费红线

1. **先确认、再花钱**：未获用户明确同意脚本/资产与预算前，绝不调用 `flow_generate` 大批量出图，也绝不提前拉起 Colab GPU。
2. **严格不绕过验证与限额**：遇 `AUTH_REQUIRED`、`NEEDS_ATTENTION`、`CAPTCHA_OR_CHALLENGE` 立即暂停并保留上游缓存；遇 `CREDIT_CAP_EXCEEDED`、`CREDIT_RESERVE_REACHED`、`INSUFFICIENT_CREDITS`、`GPU_MODEL_BLOCKED`、`GPU_VRAM_OR_RAM_INSUFFICIENT`、`CU_CAP_EXCEEDED` 如实汇报水位与原因，**绝不调高限额或点击任何购买/升级按钮**。
3. **零自动重试与及时释放**：远程 GPU 任务失败或 OOM 时**绝不自动重试**；运行配置默认开启 `releaseAfterRun: true`，完工后确认 Colab 运行时已释放，防止空烧 CU。
4. **凭据零泄漏**：严禁在对话回复、工作流描述、提示词或日志中打印任何 Cookie 或 Remote GPU Worker Bearer Token。
