# dsh-hotline —— 开发者上下文（v1 现态）

> 本文件是现行开发者上下文；历史设计见 `docs/adr/` 与 `docs/archive/`，需求见 [docs/plan/2026-12-17-hotline-requirements.md](docs/plan/2026-12-17-hotline-requirements.md)，实现与执行记录见 [docs/plan/2026-12-17-hotline-implementation.md](docs/plan/2026-12-17-hotline-implementation.md) 与 [docs/plan/2026-12-17-hotline-execution.md](docs/plan/2026-12-17-hotline-execution.md)。用户说明见 [插件中文说明](plugin/dsh-hotline/README.md)。

## 是什么

DSH 当前会话的语音热线：在任意打开的 DSH 页面（可后台）进入语音模式或打开始终待机监听，用唤醒词、按住 `Ctrl` 或点麦克风说话，识别后发到目标会话，并朗读模型回复或 Agent 的 `hotline_speak`。

- 语音识别/朗读默认走 DSH 官方语音服务：`speechToText` 的 `deepseek-asr` 与 `textToSpeech` 的 `deepseek-tts`（需启用 `voice-input` 与 `read-aloud` bundle，并有 DeepSeek 登录或 API key）。
- 本地只保留小型 KWS（sherpa-onnx zh-en 3M）与可选 Silero VAD；本地流式 ASR（zipformer2 + SenseVoice + Silero VAD）与本地 TTS（VITS/Kokoro）只在显式选择或回退时加载。
- 浏览器只负责采集、播放、UI 与把 `audio-stop`/播放回执转给 host；路由、ASR、预览/取消、发送策略、TTS 队列都在 host。

## 运行链路

```
浏览器 voice-controller
  采集（AudioWorklet/ScriptProcessor → 16k 帧 → AEC 回声参考）→ POST /hotline/audio（f32le PCM）
  ← SSE /hotline/stream（state / collector / display / wake / preview / notice / audio / audio-stop / kws-*）
host listener
  VAD + KWS（仅收音页）→ 唤醒词绑定路由 / 直接说话 / 按住 Ctrl / 打断
  → 120s 以内整段 WAV → DeepSeek ASR（或 local / 回退）
  → 替换词 → LLM 纠错（可选）→ 预览（仅焦点页，Esc 取消）或无焦点直发
  → outbound（sessionController.prompt 优先；steer/queue/cancel）
  ← 回复流经 llm/stream tap（readAloud=voice|always）或 hotline_speak → SpeechCoordinator
  → 全局串行 TtsQueue → 逐句 audio 帧到目标页 → 浏览器播放 → POST /hotline/playback 回执
```

## 关键不变量

- **收音页单活**：一个 DSH 页面采集；收音页关闭或失联时 `listener` 自动换页，全部关闭则退出语音模式并停止监听；`backgroundListening=true` 且已配置唤醒词时，未进语音模式也保留待机监听。
- **唤醒词先校验再进原生层**：`pinyin-pro` 生成声母/韵母 token，对照 `tokens.txt` 严格校验；OOV/无法转换在注册时拒绝，绝不让原生 `KeywordSpotter` 因非法关键词退出。模型固定 revision 逐文件下载并校验 SHA（ModelScope）。
- **独占/群发/用户优先**：`wakeNames` 条目含 `type`、`sessions`、`typeSource`、`bindingSource`；Agent 注册不覆盖用户已指定的类型/绑定；用户新增未选绑定时绑定来源留空给 Agent 补绑；独占名换绑自动解绑旧会话。
- **唤醒词命令整句保留**：命中后录音不剥离唤醒词；只有整句归一化后等于唤醒词（仅差标点）才发送固定中文文案“（用户只说了唤醒词“A”，没有说具体内容，可能希望你继续）”。语音系统提示另注入会话绑定的唤醒词说明（`hotline:voice-wake`，`wakePrompt`），告诉模型开头的唤醒词只是呼叫口令；用户消息保持原样。
- **后续窗口**：唤醒/发送/朗读后按 `followUpWindowMs` 续期；窗口内直接说话不发唤醒词，目标沿用当前目标/刚才朗读的会话；窗口结束回待唤醒并清空当前目标。
- **预览与 Esc**：仅当焦点页存在且 `previewMs>0` 时显示最终文字并延时发送；`Esc` 优先取消预览，其次停止朗读（需焦点），最后双击退出语音模式。无焦点时直接发送。
- **打断**：默认 `open`；浏览器本地需连续 2 帧 `isSpeech` 且高于回声地板才停播并 `POST /control interrupt`；host 中止当前朗读、从预录环起录下一句，新话发给刚才正在朗读的会话（没有则默认目标）。`hold` 仅在按住 `Ctrl` 时打断；`off` 关闭开口打断。`hotline_speak` 被打断返回正常文本（不当作失败）。
- **停止**：只停朗读并清队列，不录音；需要焦点页。
- **计费边界**：DeepSeek TTS 引擎 `retryable=false`，已提交请求不重试；合成失败直接报错。DeepSeek ASR/TTS 不可用不自动切换本地/Edge，除非用户显式打开回退或选择其他引擎。
- **全局 TTS 串行**：`SpeechCoordinator` 只有一个 `global:true` 的 `TtsQueue`；多会话/多工具调用一次只合成/下发一份；工具调用阻塞到全部句子回执；`ackTimeoutMs`（默认 300000）防止目标页不回执时永久阻塞；带 `playbackId` 的 `audio-stop` 只发目标页并由客户端按 `playbackId` 局部清理，避免误停其它 utterance。
- **发送**：优先 `sessionController.prompt`（始终传 `AbortSignal`，`requestId` 幂等，source 由宿主记为 user）；`cancel` 模式用 `agent.cancel({kind:'user'},{keepInbox:true})` 保留排队消息后再投递；无 `sessionController` 时退回 `agents.get` + 手工 UserMessage。
- **120 秒/8MiB**：录音超过 120s 中止并提示 `audio_too_long`；DeepSeek ASR 提交前本地校验 WAV 与大小。
- **设置**：旧 `dsh-voice-mode` 设置不迁移、不读取；覆盖层为 `$DSH_HOME/hotline.settings.json`（0600），`/hotline/settings` 读写；所有设置即时生效，本地模型按需懒加载；密钥只回布尔，不回传明文。

## 设置语义

| 键 | 默认 | 语义 |
|---|---|---|
| ttsEngine | deepseek | 朗读引擎：`deepseek`（默认，经 DSH `deepseek-tts`，按字符计费、不重试）/ `edge` / `vits` / `kokoro` / `openai` / `mimo`；DeepSeek 下忽略 `voice`/`rate` |
| kokoroModel | int8 | Kokoro 精度 `int8`（约 109MB）/ `fp32`（约 311MB）；仅 `ttsEngine=kokoro` 时加载 |
| voice | zh-CN-XiaoxiaoNeural | 非 DeepSeek 引擎音色；VITS 说话人 / Kokoro sid 或中文名 / Edge ShortName / OpenAI 兼容自由文本 |
| rate | 1.1 | 非 DeepSeek 引擎语速（0.5–2.0） |
| asrBackend | deepseek | 识别后端：`deepseek`（默认，DSH `deepseek-asr`）或 `local`（本地 zipformer2 + 可选 SenseVoice） |
| allowLocalFallback | false | DeepSeek ASR 失败时是否回退本地；默认关闭，开启后才需要本地 ASR 模型 |
| backgroundListening | false | 始终待机监听：未进语音模式也监听并响应唤醒词；无唤醒词时不采集 |
| followUpWindowMs | 10000 | 唤醒/发送后的后续追问窗口（1000–60000） |
| previewMs | 2000 | 有焦点时识别结果预览时长（0–10000；0=直接发送） |
| interruptMode | open | 开口打断：`open` 开口即打断 / `hold` 仅按住 Ctrl 打断 / `off` 关闭开口打断 |
| runningMessageMode | steer | Agent 运行中收到语音：`steer` 下一 step / `queue` 等回合结束 / `cancel` 先取消当前回合再投递 |
| wakeNames | [] | 唤醒词列表：`{name,type,sessions,typeSource,bindingSource}`；由设置或 `hotline_register` 管理；用户设置优先 |
| defaultTargetSession | '' | 默认目标会话；进入语音模式设为当前会话，不随可见页面变化 |
| silenceMs | 1500 | 端点静音判定（500–30000）；按住说话不受此等待影响 |
| echoGateDb | 6 | 开口打断要求残差峰值高于回声地板此 dB（3–12） |
| modelHost | '' | 模型下载源（默认官方源）；中国大陆可自定义镜像，需 `allowCustomModelHost` |
| readAloud | off | 自动朗读：`off` 默认（仅 `hotline_speak` 朗读）/ `voice` 收到语音消息的会话回复 / `always` 全部会话的模型回复 |
| showCaptions | true | 朗读字幕浮层 |
| showStatusBar | true | 输入框上方状态条 |
| captionFontSize | 0 | 字幕字号：0=12px / 1=14px / 2=18px / 3=24px |
| captionMaxWidth | 1 | 字幕宽度：0=50vw / 1=70vw / 2=90vw |
| shortcut | Ctrl+Shift+V | 进入/退出语音模式的快捷键；留空停用 |
| composerShortcut | Alt+Enter | 输入框内切换语音模式的快捷键；留空停用 |
| toolBeep | false | 工具调用提示音 |
| spokenFormat | true | 朗读前把 Markdown/代码块转成口语化文本 |
| bargeInSalvage | true | 打断语音抢救：从预录环种子拼接新段；关闭则不积累预录环 |
| backchannelYield | true | 短应答让位开关（保留设置；v1 默认策略以 `interruptMode` 为主） |
| yieldMs | 1500 | 让位窗口（保留设置，500–3000） |
| llmCorrect | false | 发送前用宿主模型做错别字/同音字/标点轻量纠错；失败回退原文 |
| asrReplacements | [] | 识别后替换词表 `[{from:[...],to:'...'}]`（最多 200 条 / 12KB） |
| senseVoice | false | 仅本地 ASR：启用 SenseVoice 定稿（需约 228MB 模型）；默认关闭 |
| senseITN | true | 本地 SenseVoice 逆文本归一化（数字/日期规范化） |
| openaiPreset | '' | 在线 TTS 预设 id；空=手动；真源 `src/tts-openai.ts` `OPENAI_PRESETS` |
| openaiBaseUrl | '' | OpenAI 兼容端点覆盖；优先级 设置 > 预设 > 配置文件 |
| openaiModel | '' | OpenAI 兼容模型名覆盖 |
| openaiApiKey | '' | 在线 TTS 全局备用 key；只存宿主 0600 设置，不回传明文 |
| openaiApiKeys | {} | 按预设 id 的 key 表；只回布尔表 |
| mimoApiKey | '' | 小米 MiMo 独立 key；不回传明文 |

## 诊断与验证

- `GET /hotline/config` 返回运行态 boot（含 `buildTag`、`ttsStatus/asrStatus/kwsStatus`）；客户端与 host `buildTag` 不一致时状态条提示混合版本。
- `GET /hotline/models/status` 返回 tts/asr/kws/vad/speech/coordinator 状态；`/hotline/wake-words` 返回 KWS 状态与拒绝词。
- 开发测试用假 `speechToText/textToSpeech`、假 KWS 后端与假浏览器音频；不调用真实付费接口。真实 DeepSeek/麦克风/Firefox 后台作为手工验收。
- 常用门禁：`just check`、`just check-engines`、`just check-anchors`、`just check-doc-anchors`、`just verify-install`。

## 关键源文件

`src/index.ts`（路由/SSE/装配/设置/tap）· `src/listener.ts`（监听管线与路由）· `src/tools.ts`（hotline_register/hotline_speak）· `src/dsh-speech.ts`（DSH 语音适配与错误码）· `src/tts-deepseek.ts`（DeepSeek TTS 引擎）· `src/tts-queue.ts` + `src/speech-coordinator.ts`（全局队列/回执/打断）· `src/audio-engine.ts`（浏览器播放）· `src/wake-words.ts` + `src/kws-model.ts` + `src/kws-worker.ts` + `src/kws.ts`（唤醒词）· `src/wake-registry.ts`（注册表）· `src/outbound.ts`（发送策略）· `src/mic-capture.ts` + `src/echo-reference.ts` + `src/vad.ts`（采集/回声/端点）· `src/voice-controller.ts` + `src/client.tsx`（浏览器控制器与 UI）· `src/settings-schema.ts` + `src/settings-form.tsx` + `src/settings-store.ts` + `src/strings.ts`（设置与文案）· `src/models.ts`（下载/校验）· `src/llm-correct.ts`、`src/asr-replacements.ts`、`src/prompts.ts`（保留能力）。

## 兼容与已知边界

- 只支持 DSH 0.3.x（`engines.dsh >=0.3.0-rc.2 <0.4.0-0`）；历史 0.1/0.2 验证证据保留在 `docs/compat-contract.md` 与 `docs/archive/`，不再作为支持承诺。
- 真实 DeepSeek ASR/TTS 计费与效果、真实 ModelScope 下载、真实原生 KWS 推理、真实麦克风/AEC/Firefox 后台未在自动测试中验证；测试覆盖假服务与假浏览器边界。
- 历史 ADR/归档中关于流式识别、草稿自动发送、toggle/hold/once、`wakeWord` 文本匹配、`bargeInMode` 档位的描述是 v0.x 记录，不代表 v1 现态。
