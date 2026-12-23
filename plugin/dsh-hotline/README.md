# dsh-hotline

[![Plugin Security Scan](https://github.com/Qaaxaap/dsh-hotline/actions/workflows/hol-scanner.yml/badge.svg?branch=main)](https://github.com/Qaaxaap/dsh-hotline/actions/workflows/hol-scanner.yml)
[![CI](https://github.com/Qaaxaap/dsh-hotline/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Qaaxaap/dsh-hotline/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Qaaxaap/dsh-hotline?style=flat-square)](https://github.com/Qaaxaap/dsh-hotline/blob/main/plugin/dsh-hotline/LICENSE)

面向 **DeepSeek Harness（DSH）** 0.3.x 的语音热线插件：DSH 页面保持打开（可以后台），用唤醒词、按住 `Ctrl` 或点麦克风说话，识别后发到当前会话或唤醒词绑定的会话；模型回复由 Agent 调用 `hotline_speak` 或按设置自动朗读。识别与朗读默认走 DSH 官方语音服务（DeepSeek ASR/TTS），本地只保留小型唤醒词模型与可选 VAD。

**简体中文** · [English](https://github.com/Qaaxaap/dsh-hotline/blob/main/plugin/dsh-hotline/README.en.md) · [版本记录](https://github.com/Qaaxaap/dsh-hotline/blob/main/CHANGELOG.md) · [兼容契约](https://github.com/Qaaxaap/dsh-hotline/blob/main/docs/compat-contract.md)

> v1 交互与旧 `dsh-voice-mode` 不同：不再有 `toggle/hold/once` 三模式、草稿自动发送、文本匹配唤醒词、空闲退出或自动恢复。旧设置不迁移，首次启动是默认配置。npm 发布尚未处理，当前从源码安装。

---

## 环境要求

- DSH `0.3.0-rc.2`、`0.3.0-rc.4`、`0.3.0-rc.5` 已验证（`engines.dsh: >=0.3.0-rc.2 <0.4.0-0`，支持 0.3.x）；不再支持 0.1/0.2。
- Node.js `^24.22.3` 或 `>=26.13.1`。
- Web profile 启用官方 `voice-input` 与 `read-aloud` 两个 bundle，并已登录 DeepSeek 账号或配置 API key。
- 能使用 `getUserMedia`、Web Audio 与 `AudioWorklet` 的浏览器（Chrome / Edge / Firefox / Safari 16+）或官方桌面端。页面保持打开；后台可收音与播放，但部分浏览器会限制后台 `AudioContext` 或麦克风权限，需按浏览器设置允许。
- `hotline_register` / `hotline_speak` 由 Agent 通过 DSH 工具调用；外部 MCP server 不提供。

## 安装与构建

```sh
# 从源码安装（在插件目录构建后加入目标 profile；按实际环境替换 web）
cd plugin/dsh-hotline
pnpm install --frozen-lockfile
pnpm run build
dsh plugin --profile web add .

# 未全局安装 dsh CLI 时等价写法
npx -y @deepseek-ai/dsh plugin --profile web add .
```

安装或升级后重启 DSH 宿主进程。首次使用唤醒词时才会下载 KWS 模型（固定 ModelScope revision，逐文件 SHA 校验，约 5MB）；选择本地 ASR 或打开回退后才下载本地 ASR 模型；选择本地 TTS 引擎后才下载对应模型。不需要这些能力时不会下载。

## 用法

### 进入与退出

- `Ctrl+Shift+V`（macOS 为 `Control+Shift+V`）、输入框内 `Alt+Enter`（macOS `Option+Return`）或点击输入框旁的麦克风：进入语音模式。再按一次、双击 `Esc` 或再点麦克风退出。
- 进入语音模式后当前会话成为默认目标与首次语音目标；之后切换可见页面不改变默认目标。
- 设置里打开“始终待机监听”（`backgroundListening`）且配置了唤醒词时，未进语音模式也会监听唤醒词；关闭时退出语音模式或关闭 DSH 页面就停止监听。

### 说话方式

- **直接说话**：进入语音模式后（无唤醒词时）或后续追问窗口内直接说；识别完成后有焦点页先显示约 2 秒预览，`Esc` 取消发送，无焦点页直接发送。
- **唤醒词**：说已注册的中文唤醒词并连续说命令，整句（含唤醒词）原样发到绑定会话。只说唤醒词时发送固定文案“（用户只说了唤醒词“A”，没有说具体内容，可能希望你继续）”。系统提示会告诉模型本会话绑定的唤醒词只是呼叫口令，避免把消息开头的唤醒词当成问题内容。未绑定或未知唤醒词会提示且不发送。
- **按住 `Ctrl` 说话**：仅在 DSH 页面有焦点时生效。按住约 180ms 后开始，松开立即发送；同时按其他键（如 `Ctrl+C`）或失焦取消。非 `off` 模式下，按住 `Ctrl` 也是手动打断键。
- **打断（`interruptMode`）**：默认 `open`，朗读中开口连续两帧被判定为语音且高于回声地板即停播并开始录下一句，新话发给刚才朗读的会话。`hold` 只在按住 `Ctrl` 时打断；`off` 关闭开口打断。`Esc` 在焦点页停止朗读。
- **停止**：只停朗读并清空队列，不录音；需要焦点页。
- **后续窗口**：唤醒或发送后默认保留 10 秒（`followUpWindowMs`），窗口内直接说话不用再唤醒，仍发给当前目标/刚才朗读的会话；窗口结束回到待唤醒。
- **预览**：只有焦点页显示最终文字；`Esc` 优先取消待发送预览，其次停止朗读，再双击退出语音模式。

### 唤醒词与路由

- 设置 → 语音模式可添加/修改/删除唤醒词，选择 `exclusive`（独占一个会话）或 `group`（群发到多个会话），绑定会话；也可由 Agent 调用 `hotline_register` 注册。用户设置优先于 Agent 注册时给的选择。
- 独占名换绑会自动解绑旧会话；群发名把所有绑定会话发给同一条消息。用户新增未选择绑定时，Agent 后续可补绑；用户显式保存空绑定则保留为空。
- 默认目标可在麦克风右键/`⋯` 菜单或设置中选择；固定不随页面切换。唤醒未命中时发给默认目标。
- 中文唤醒词先用 `pinyin-pro` 转声母/韵母 token，再按 KWS 模型 `tokens.txt` 校验；无法转换或 OOV 会拒绝注册，不会让原生 KWS 因非法关键词退出。第一版不支持英文名字与每词训练。

### 朗读与工具

- 默认 `readAloud=off`：只有 Agent 调用 `hotline_speak` 才朗读。打开后可选 `voice`（收到语音消息的会话回复）或 `always`（全部会话的模型回复）。
- `hotline_speak` 使用 Hotline 的 TTS 引擎、全局串行队列、字幕与打断；多个会话/工具调用排队，一次只读一份。调用阻塞到播放完成或被用户打断；打断时清空尚未播放的句子并返回正常结果“被用户打断”，不当作错误。
- 默认 `ttsEngine=deepseek`：音色跟随 DSH 设置（`stella` / `tide`），不能调语速；按字符计费，已提交请求不重试。DeepSeek 不可用时报错，不会自动切 Edge 或本地；需显式选择其他引擎。
- 其他引擎保留：`edge`、本地 `vits`、本地 `kokoro`、OpenAI 兼容服务、小米 MiMo。
- 播放回执兜底：目标页未回执时 `hotline_speak` 最多等待 5 分钟（`ackTimeoutMs`，内部配置）后按播放失败返回。

### 浏览器与页面

- 一个 DSH 页面作为“收音页”采集；关闭或切走收音页时自动换另一个已打开页面，全部关闭则停止监听并退出语音模式。
- 进入语音模式后，`Esc` 停止朗读；停止/打断需要页面焦点，后台时用开口打断或唤醒词停止。浏览器后台音频可继续播放（受浏览器自动播放策略限制，首次交互后更可靠）。
- 播放中 `audio-stop` 按 `playbackId` 只清理对应 utterance，不会误停其它正在播放的内容。

## 设置面板与全部配置项

入口：设置（Settings）→ 语音模式（Voice Mode）；0.3.x 同时注册 `settings.section`、`settings.plugin.item` 与 `plugins.bundle.config`。设置写入 `$DSH_HOME/hotline.settings.json`（文件权限 0600；恢复默认请把内容改成 `{}`，不要直接删文件）。所有设置保存后立即生效；本地 ASR/KWS/本地 TTS 模型只在需要时懒下载与加载。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `ttsEngine` | `deepseek` | 朗读引擎：`deepseek`（默认，经 DSH `deepseek-tts`，按字符计费、不重试）/ `edge` / `vits` / `kokoro` / `openai` / `mimo`；DeepSeek 下忽略 `voice`/`rate` |
| `kokoroModel` | `int8` | Kokoro 模型精度：`int8`（约 109MB）/ `fp32`（约 311MB）；仅选 `kokoro` 时加载 |
| `voice` | `zh-CN-XiaoxiaoNeural` | 非 DeepSeek 引擎音色：VITS 说话人 / Kokoro 音色 / Edge ShortName / OpenAI 兼容自由文本 |
| `rate` | `1.1` | 非 DeepSeek 引擎语速（0.5–2.0） |
| `asrBackend` | `deepseek` | 识别后端：`deepseek`（默认，DSH `deepseek-asr`）或 `local`（本地流式 zipformer2） |
| `allowLocalFallback` | `false` | DeepSeek ASR 失败时是否回退本地 ASR；默认关闭 |
| `backgroundListening` | `false` | 始终待机监听；需要有唤醒词，否则不采集 |
| `followUpWindowMs` | `10000` | 后续追问窗口毫秒数（1000–60000） |
| `previewMs` | `2000` | 有焦点时的预览时长毫秒数（0–10000；0 表示直接发送） |
| `interruptMode` | `open` | 开口打断：`open` 开口即打断 / `hold` 仅按住 Ctrl 打断 / `off` 关闭开口打断 |
| `runningMessageMode` | `steer` | Agent 运行中收到语音：`steer` 放进下一 step / `queue` 等当前回合结束 / `cancel` 先取消当前回合再发送 |
| `wakeNames` | `[]` | 唤醒词列表（名字、类型、绑定会话、来源）；设置面板与 `hotline_register` 管理 |
| `defaultTargetSession` | 空 | 默认目标会话；进入语音模式设为当前会话，不随可见页面变化 |
| `silenceMs` | `1500` | 端点静音判定毫秒数（500–30000）；按住说话立即发送不受此等待 |
| `echoGateDb` | `6` | 开口打断要求残差峰值高于回声地板的 dB（3–12） |
| `modelHost` | 空（官方源） | 模型下载源覆盖；自定义主机需插件配置 `allowCustomModelHost` |
| `readAloud` | `off` | 自动朗读：`off` 仅 `hotline_speak` / `voice` 语音目标会话 / `always` 全部会话的模型回复 |
| `showCaptions` | `true` | 朗读字幕浮层 |
| `showStatusBar` | `true` | 输入框上方状态条；关闭后状态只收拢在麦克风按钮 |
| `captionFontSize` | `0` | 字幕字号：0=12px / 1=14px / 2=18px / 3=24px |
| `captionMaxWidth` | `1` | 字幕宽度：0=50vw / 1=70vw / 2=90vw |
| `shortcut` | `Ctrl+Shift+V` | 进入/退出语音模式的快捷键；留空停用 |
| `composerShortcut` | `Alt+Enter` | 输入框内切换快捷键；留空停用 |
| `toolBeep` | `false` | 工具调用提示音 |
| `spokenFormat` | `true` | 朗读前把 Markdown/代码块转成口语化文本 |
| `bargeInSalvage` | `true` | 打断语音抢救：从预录环种子拼接新段；关闭则不积累预录环 |
| `backchannelYield` | `true` | 短应答让位设置（保留） |
| `yieldMs` | `1500` | 让位窗口毫秒数（保留，500–3000） |
| `llmCorrect` | `false` | 发送前用宿主模型做轻量错别字/标点纠错；失败回退原文 |
| `asrReplacements` | `[]` | 识别后替换词表 `[{from:[...],to:'...'}]`（最多 200 条 / 12KB） |
| `senseVoice` | `false` | 仅本地 ASR：启用 SenseVoice 定稿（需约 228MB）；默认关闭 |
| `senseITN` | `true` | 本地 SenseVoice 逆文本归一化 |
| `openaiPreset` | 空 | OpenAI 兼容 TTS 预设；空=手动；`src/tts-openai.ts` 的 `OPENAI_PRESETS` 为真源 |
| `openaiBaseUrl` | 空 | OpenAI 兼容端点覆盖；设置 > 预设 > 配置文件 |
| `openaiModel` | 空 | OpenAI 兼容模型名覆盖 |
| `openaiApiKey` | 空 | 在线 TTS 全局备用 key；存宿主 0600，仅回布尔状态，不回传明文 |
| `openaiApiKeys` | `{}` | 按预设 id 的 key 表；仅回布尔表 |
| `mimoApiKey` | 空 | 小米 MiMo 独立 key；不回传明文 |

**迁移**：旧 `dsh-voice-mode` 设置不读取、不删除、不迁移；`mode`、旧 `wakeWord`、`autoSend`、`autoResume`、`idleTimeoutMinutes`、`interruptLevel`、`bargeInMode` 已删除。首次启动为默认配置。

## 权限、隐私与安全边界

- 只有回环地址（`127.0.0.1` / `::1`）可访问；状态变更端点校验同源与 `Sec-Fetch-Site`，并限流；局域网暴露需显式 `allowLan`（自担风险）。
- 语音音频只上传给本机 DSH 宿主，由宿主调用 DeepSeek ASR/TTS；不会发给其他第三方（选择 Edge/OpenAI/MiMo 时按对应引擎发送）。本插件不保存音频文件。
- 密钥只写宿主 `0600` 设置文件，`/settings`、`/config` 不回传明文；日志英文且脱敏。
- KWS 模型来自 `pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20`（Apache-2.0），固定 revision 与 SHA 校验；下载受模型主机白名单与重定向校验约束。
- 本插件不提供外部 MCP server，不执行系统级全局监听或悬浮层。

## 排障

- **没有麦克风/状态条提示“进入语音模式失败”**：确认浏览器允许麦克风权限、页面有焦点，以及 `voice-input` bundle 已启用。
- **识别失败**：`asr_not_ready` / `asr_sign_in_required` / `asr_service_missing` 等提示会显示在状态条；检查 DeepSeek 登录/API key 与 DSH 语音输入设置。需要时把 `asrBackend` 改为 `local` 或打开 `allowLocalFallback`。
- **没有朗读**：默认 `readAloud=off`，只有 `hotline_speak` 会朗读；确认 DSH `read-aloud` bundle 已启用并选择 `deepseek-tts`；其他引擎需显式选择并下载对应模型。
- **自打断**：外放且浏览器原生 AEC 未生效时，可把 `interruptMode` 设为 `hold` 或 `off`，或使用耳机。
- **唤醒词不生效**：确认设置里有合法中文唤醒词、KWS 状态就绪；无唤醒词时只能用快捷键/按住 Ctrl。模型下载进度与失败原因显示在设置卡与状态条。
- **混合版本提示**：升级插件后只刷新页面不重启宿主会出现界面与宿主 buildTag 不一致；重启 DSH 宿主。

## 开发

```sh
cd plugin/dsh-hotline
pnpm install --frozen-lockfile
pnpm run build
pnpm test
# 仓库根
just check
```

测试使用假的 `speechToText`/`textToSpeech`、假 KWS 后端与假浏览器音频，不调用真实付费接口，不下载大模型；真实 DeepSeek、真实麦克风与真实 Firefox 后台行为作为手工验收。

许可证：MIT。上游归属与第三方声明见 [ACKNOWLEDGMENTS.md](https://github.com/Qaaxaap/dsh-hotline/blob/main/ACKNOWLEDGMENTS.md)、[NOTICE](https://github.com/Qaaxaap/dsh-hotline/blob/main/NOTICE)、[THIRD_PARTY_NOTICES.md](https://github.com/Qaaxaap/dsh-hotline/blob/main/plugin/dsh-hotline/THIRD_PARTY_NOTICES.md)。
