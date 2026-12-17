import { WorkflowDefinitionSchema, validateWorkflowGraph } from "./workflow-schemas.mjs";

const PRESET_TIMESTAMP = "2026-12-15T00:00:00.000Z";

function buildPreset(raw) {
  const parsed = WorkflowDefinitionSchema.parse({
    ...raw,
    isPreset: true,
    createdAt: PRESET_TIMESTAMP,
    updatedAt: PRESET_TIMESTAMP,
  });
  validateWorkflowGraph(parsed);
  return parsed;
}

const RAW_PRESETS = [
  {
    id: "preset_t2i_pick_i2v",
    name: "文生图 → 选图 → 图生视频",
    description:
      "先生成 2 张候选分镜图，在选图卡点人工挑出最佳构图，再将其作为首帧驱动图生视频。",
    nodes: [
      {
        id: "p1",
        type: "prompt",
        position: { x: 40, y: 120 },
        data: {
          label: "画面提示词",
          config: {
            text: "A lone cybernetic traveler standing on a rain-slicked neon rooftop overlooking a misty cyberpunk metropolis at twilight, cinematic 35mm film grain, volumetric rim lighting",
          },
        },
      },
      {
        id: "img1",
        type: "image_gen",
        position: { x: 340, y: 80 },
        data: {
          label: "候选图生成",
          config: {
            prompt: "",
            model: "Nano Banana 3",
            aspectRatio: "16:9",
            resolution: "2k",
            thinkingLevel: "medium",
            count: 2,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "pick1",
        type: "picker",
        position: { x: 680, y: 80 },
        data: {
          label: "挑选最佳首帧",
          config: {
            pauseForSelection: true,
            selectedIndices: [0],
          },
        },
      },
      {
        id: "p2",
        type: "prompt",
        position: { x: 680, y: 540 },
        data: {
          label: "运镜提示词",
          config: {
            text: "Slow cinematic camera push-in as rain streaks across the visor and neon reflections shimmer on the wet rooftop",
          },
        },
      },
      {
        id: "vid1",
        type: "video_gen",
        position: { x: 1040, y: 140 },
        data: {
          label: "图生视频",
          config: {
            prompt: "",
            videoMode: "frames",
            model: "Omni 1.2 Flash",
            aspectRatio: "16:9",
            resolution: "720p",
            duration: 8,
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "out1",
        type: "output",
        position: { x: 1400, y: 160 },
        data: {
          label: "成片预览",
          config: { label: "成片预览" },
        },
      },
    ],
    edges: [
      { id: "e_p1_img1", source: "p1", sourceHandle: "out", target: "img1", targetHandle: "prompt" },
      { id: "e_img1_pick1", source: "img1", sourceHandle: "images", target: "pick1", targetHandle: "in" },
      { id: "e_pick1_vid1", source: "pick1", sourceHandle: "selected", target: "vid1", targetHandle: "startFrame" },
      { id: "e_p2_vid1", source: "p2", sourceHandle: "out", target: "vid1", targetHandle: "prompt" },
      { id: "e_vid1_out1", source: "vid1", sourceHandle: "video", target: "out1", targetHandle: "media" },
    ],
  },
  {
    id: "preset_first_last_frames",
    name: "首尾帧转场视频",
    description: "分别生成起始帧与结束帧画面，再结合转场运镜提示词合成平滑过渡视频。",
    nodes: [
      {
        id: "p_start",
        type: "prompt",
        position: { x: 40, y: 60 },
        data: {
          label: "首帧描述",
          config: {
            text: "Quiet misty alpine lake at dawn, wooden pier in foreground, soft pastel morning light, photorealistic wide shot",
          },
        },
      },
      {
        id: "img_start",
        type: "image_gen",
        position: { x: 360, y: 20 },
        data: {
          label: "生成首帧",
          config: {
            prompt: "",
            model: "Nano Banana 3",
            aspectRatio: "16:9",
            resolution: "2k",
            thinkingLevel: "medium",
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "p_end",
        type: "prompt",
        position: { x: 40, y: 480 },
        data: {
          label: "尾帧描述",
          config: {
            text: "Same alpine lake and wooden pier under a dramatic starry Milky Way night sky with warm lantern glow on the pier",
          },
        },
      },
      {
        id: "img_end",
        type: "image_gen",
        position: { x: 360, y: 440 },
        data: {
          label: "生成尾帧",
          config: {
            prompt: "",
            model: "Nano Banana 3",
            aspectRatio: "16:9",
            resolution: "2k",
            thinkingLevel: "medium",
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "p_motion",
        type: "prompt",
        position: { x: 360, y: 860 },
        data: {
          label: "转场运镜",
          config: {
            text: "Smooth time-lapse transition from calm dawn mist into glowing twilight and star-filled night sky while camera gently glides forward",
          },
        },
      },
      {
        id: "vid1",
        type: "video_gen",
        position: { x: 760, y: 340 },
        data: {
          label: "首尾帧合成视频",
          config: {
            prompt: "",
            videoMode: "frames",
            model: "Omni 1.2 Flash",
            aspectRatio: "16:9",
            resolution: "720p",
            duration: 8,
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "out1",
        type: "output",
        position: { x: 1160, y: 360 },
        data: {
          label: "转场成片",
          config: { label: "转场成片" },
        },
      },
    ],
    edges: [
      { id: "e_ps_imgs", source: "p_start", sourceHandle: "out", target: "img_start", targetHandle: "prompt" },
      { id: "e_pe_imge", source: "p_end", sourceHandle: "out", target: "img_end", targetHandle: "prompt" },
      { id: "e_imgs_vid1", source: "img_start", sourceHandle: "first", target: "vid1", targetHandle: "startFrame" },
      { id: "e_imge_vid1", source: "img_end", sourceHandle: "first", target: "vid1", targetHandle: "endFrame" },
      { id: "e_pm_vid1", source: "p_motion", sourceHandle: "out", target: "vid1", targetHandle: "prompt" },
      { id: "e_vid1_out1", source: "vid1", sourceHandle: "video", target: "out1", targetHandle: "media" },
    ],
  },
  {
    id: "preset_character_multiscene",
    name: "角色一致多场景套图",
    description: "固定参考图与角色描述变量，使用模板拼接多组场景提示词，批量生成一致角色套图。",
    nodes: [
      {
        id: "char_ref",
        type: "media",
        position: { x: 40, y: 40 },
        data: {
          label: "角色参考图",
          config: {
            mediaPaths: [],
            mode: "list",
            placeholderFilenames: ["character-reference.png"],
          },
        },
      },
      {
        id: "char_desc",
        type: "prompt",
        position: { x: 40, y: 340 },
        data: {
          label: "角色特征",
          config: {
            text: "a young silver-haired explorer wearing an emerald canvas trench coat and brass goggles",
          },
        },
      },
      {
        id: "s1",
        type: "prompt",
        position: { x: 40, y: 600 },
        data: {
          label: "场景 A",
          config: {
            text: "walking through a sunlit botanical conservatory filled with giant ferns, warm golden hour rays",
          },
        },
      },
      {
        id: "s2",
        type: "prompt",
        position: { x: 40, y: 860 },
        data: {
          label: "场景 B",
          config: {
            text: "standing inside a cozy lantern-lit steampunk library examining an antique brass astrolabe",
          },
        },
      },
      {
        id: "tpl1",
        type: "template",
        position: { x: 380, y: 300 },
        data: {
          label: "场景 A 拼接",
          config: {
            template: "{{character}}, {{scene}}, cinematic portrait, ultra-detailed",
            variables: ["character", "scene"],
          },
        },
      },
      {
        id: "tpl2",
        type: "template",
        position: { x: 380, y: 740 },
        data: {
          label: "场景 B 拼接",
          config: {
            template: "{{character}}, {{scene}}, cinematic portrait, ultra-detailed",
            variables: ["character", "scene"],
          },
        },
      },
      {
        id: "scene1",
        type: "image_gen",
        position: { x: 740, y: 120 },
        data: {
          label: "生成场景 A",
          config: {
            prompt: "",
            model: "Nano Banana 3",
            aspectRatio: "3:4",
            resolution: "2k",
            thinkingLevel: "medium",
            count: 2,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "scene2",
        type: "image_gen",
        position: { x: 740, y: 580 },
        data: {
          label: "生成场景 B",
          config: {
            prompt: "",
            model: "Nano Banana 3",
            aspectRatio: "3:4",
            resolution: "2k",
            thinkingLevel: "medium",
            count: 2,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "out1",
        type: "output",
        position: { x: 1120, y: 140 },
        data: {
          label: "场景 A 成果",
          config: { label: "场景 A 成果" },
        },
      },
      {
        id: "out2",
        type: "output",
        position: { x: 1120, y: 600 },
        data: {
          label: "场景 B 成果",
          config: { label: "场景 B 成果" },
        },
      },
    ],
    edges: [
      { id: "e_cd_tpl1", source: "char_desc", sourceHandle: "out", target: "tpl1", targetHandle: "var:character" },
      { id: "e_s1_tpl1", source: "s1", sourceHandle: "out", target: "tpl1", targetHandle: "var:scene" },
      { id: "e_cd_tpl2", source: "char_desc", sourceHandle: "out", target: "tpl2", targetHandle: "var:character" },
      { id: "e_s2_tpl2", source: "s2", sourceHandle: "out", target: "tpl2", targetHandle: "var:scene" },
      { id: "e_ref_sc1", source: "char_ref", sourceHandle: "images", target: "scene1", targetHandle: "refs" },
      { id: "e_tpl1_sc1", source: "tpl1", sourceHandle: "out", target: "scene1", targetHandle: "prompt" },
      { id: "e_ref_sc2", source: "char_ref", sourceHandle: "images", target: "scene2", targetHandle: "refs" },
      { id: "e_tpl2_sc2", source: "tpl2", sourceHandle: "out", target: "scene2", targetHandle: "prompt" },
      { id: "e_sc1_out1", source: "scene1", sourceHandle: "images", target: "out1", targetHandle: "media" },
      { id: "e_sc2_out2", source: "scene2", sourceHandle: "images", target: "out2", targetHandle: "media" },
    ],
  },
  {
    id: "preset_continuous_shot",
    name: "连续镜头续拍与拼接",
    description: "生成前段镜头视频 → 自动抽取末帧作为下段首帧续拍 → 自动拼接两段视频输出完整成片。",
    nodes: [
      {
        id: "p1",
        type: "prompt",
        position: { x: 40, y: 120 },
        data: {
          label: "前段镜头提示词",
          config: {
            text: "Tracking shot following a red vintage sports car cruising along a winding coastal cliff highway at golden sunset",
          },
        },
      },
      {
        id: "vid1",
        type: "video_gen",
        position: { x: 340, y: 100 },
        data: {
          label: "前段视频",
          config: {
            prompt: "",
            videoMode: "frames",
            model: "Omni 1.2 Flash",
            aspectRatio: "16:9",
            resolution: "720p",
            duration: 8,
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "ext1",
        type: "frame_extract",
        position: { x: 700, y: 80 },
        data: {
          label: "抽取末帧",
          config: {
            mode: "last",
            percent: 100,
          },
        },
      },
      {
        id: "p2",
        type: "prompt",
        position: { x: 700, y: 460 },
        data: {
          label: "续拍镜头提示词",
          config: {
            text: "Continuous smooth camera orbit rising above the sports car as it enters a lit coastal tunnel overlooking crashing waves",
          },
        },
      },
      {
        id: "vid2",
        type: "video_gen",
        position: { x: 1040, y: 140 },
        data: {
          label: "续拍视频",
          config: {
            prompt: "",
            videoMode: "frames",
            model: "Omni 1.2 Flash",
            aspectRatio: "16:9",
            resolution: "720p",
            duration: 8,
            count: 1,
            autoTranslatePrompt: true,
          },
        },
      },
      {
        id: "concat1",
        type: "video_concat",
        position: { x: 1400, y: 140 },
        data: {
          label: "拼接成片",
          config: {
            slots: ["clip_1", "clip_2"],
            transition: "none",
            transitionDuration: 0.5,
          },
        },
      },
      {
        id: "out1",
        type: "output",
        position: { x: 1760, y: 160 },
        data: {
          label: "完整成片",
          config: { label: "完整成片" },
        },
      },
    ],
    edges: [
      { id: "e_p1_vid1", source: "p1", sourceHandle: "out", target: "vid1", targetHandle: "prompt" },
      { id: "e_vid1_ext1", source: "vid1", sourceHandle: "video", target: "ext1", targetHandle: "video" },
      { id: "e_ext1_vid2", source: "ext1", sourceHandle: "frame", target: "vid2", targetHandle: "startFrame" },
      { id: "e_p2_vid2", source: "p2", sourceHandle: "out", target: "vid2", targetHandle: "prompt" },
      { id: "e_vid1_concat1", source: "vid1", sourceHandle: "video", target: "concat1", targetHandle: "clip_1" },
      { id: "e_vid2_concat1", source: "vid2", sourceHandle: "video", target: "concat1", targetHandle: "clip_2" },
      { id: "e_concat1_out1", source: "concat1", sourceHandle: "video", target: "out1", targetHandle: "media" },
    ],
  },
  {
    id: "preset_mmd_motion_bgm",
    name: "MMD / 参考视频动作复刻 + AI 配乐",
    description:
      "导入本地参考视频与角色图，在 Remote GPU 上逐帧复刻舞蹈/动作并生成同步 AI 背景音乐，最后本机混音合成成片。",
    nodes: [
      {
        id: "char_ref",
        type: "media",
        position: { x: 40, y: 40 },
        data: {
          label: "角色参考图",
          config: {
            mediaPaths: [],
            mode: "single",
            placeholderFilenames: ["character.png"],
          },
        },
      },
      {
        id: "drv_vid",
        type: "video_input",
        position: { x: 40, y: 340 },
        data: {
          label: "参考动作视频",
          config: {
            videoPath: "",
            precompress: true,
            targetResolution: "480p",
            maxFps: 24,
            placeholderFilename: "dance-reference.mp4",
          },
        },
      },
      {
        id: "motion_1",
        type: "motion_transfer",
        position: { x: 400, y: 120 },
        data: {
          label: "动作复刻渲染",
          config: {
            mode: "move",
            resolution: "480p",
            steps: 20,
            precompress: true,
            seed: null,
          },
        },
      },
      {
        id: "bgm_prompt",
        type: "prompt",
        position: { x: 400, y: 500 },
        data: {
          label: "配乐提示词",
          config: {
            text: "Energetic J-pop anime dance track, bright synth leads, punchy drums, 128 BPM",
          },
        },
      },
      {
        id: "bgm_1",
        type: "bgm_gen",
        position: { x: 740, y: 480 },
        data: {
          label: "AI 背景配乐",
          config: {
            prompt: "",
            durationSec: 15,
            instrumental: true,
            tags: "j-pop, anime, dance",
            seed: null,
          },
        },
      },
      {
        id: "concat_1",
        type: "video_concat",
        position: { x: 1080, y: 200 },
        data: {
          label: "音画混音合成",
          config: {
            slots: ["clip_1", "clip_2"],
            transition: "none",
            transitionDuration: 0.5,
            bgmPath: "",
            bgmVolume: 0.45,
            muteOriginalAudio: false,
            bgmFadeOut: 1.0,
          },
        },
      },
      {
        id: "out_1",
        type: "output",
        position: { x: 1440, y: 220 },
        data: {
          label: "最终成片",
          config: { label: "最终成片" },
        },
      },
    ],
    edges: [
      { id: "e_char_motion", source: "char_ref", sourceHandle: "image", target: "motion_1", targetHandle: "character" },
      { id: "e_drv_motion", source: "drv_vid", sourceHandle: "video", target: "motion_1", targetHandle: "drivingVideo" },
      { id: "e_motion_concat", source: "motion_1", sourceHandle: "video", target: "concat_1", targetHandle: "clip_1" },
      { id: "e_bgmp_bgm", source: "bgm_prompt", sourceHandle: "out", target: "bgm_1", targetHandle: "prompt" },
      { id: "e_bgm_concat", source: "bgm_1", sourceHandle: "audio", target: "concat_1", targetHandle: "bgm" },
      { id: "e_concat_out", source: "concat_1", sourceHandle: "video", target: "out_1", targetHandle: "media" },
    ],
  },
];

export const PRESETS = RAW_PRESETS.map((raw) => buildPreset(raw));

const PRESET_ID_SET = new Set(PRESETS.map((p) => p.id));

export function isPresetId(id) {
  return PRESET_ID_SET.has(String(id || "").trim());
}

export function listPresets() {
  return PRESETS.map((p) => structuredClone(p));
}

export function getPresetById(id) {
  const cleanId = String(id || "").trim();
  const found = PRESETS.find((p) => p.id === cleanId);
  return found ? structuredClone(found) : null;
}
