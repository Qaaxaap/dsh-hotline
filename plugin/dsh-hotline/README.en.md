# dsh-hotline

[![Plugin Security Scan](https://github.com/Qaaxaap/dsh-hotline/actions/workflows/hol-scanner.yml/badge.svg?branch=main)](https://github.com/Qaaxaap/dsh-hotline/actions/workflows/hol-scanner.yml)
[![CI](https://github.com/Qaaxaap/dsh-hotline/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Qaaxaap/dsh-hotline/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Qaaxaap/dsh-hotline?style=flat-square)](https://github.com/Qaaxaap/dsh-hotline/blob/main/plugin/dsh-hotline/LICENSE)

A voice hotline for **DeepSeek Harness (DSH)** 0.3.x: keep a DSH page open (it may be in the background), then speak through a wake word, hold `Ctrl`, or click the mic. Speech is sent to the current session or to sessions bound to a wake word. Model replies are spoken by an agent calling `hotline_speak`, or automatically according to settings. Recognition and synthesis default to the official DSH voice services (DeepSeek ASR/TTS); locally only a small wake-word model and an optional VAD remain.

[简体中文](https://github.com/Qaaxaap/dsh-hotline/blob/main/plugin/dsh-hotline/README.md) · **English** · [Changelog](https://github.com/Qaaxaap/dsh-hotline/blob/main/CHANGELOG.md) · [Compatibility Contract](https://github.com/Qaaxaap/dsh-hotline/blob/main/docs/compat-contract.md)

> v1 differs from the old `dsh-voice-mode`: there are no `toggle/hold/once` modes, auto-sent drafts, text-matching wake words, idle exit, or auto-resume. Old settings are not migrated; first launch uses defaults. npm publishing is not handled yet; install from source.

---

## Requirements

- DSH `0.3.0-rc.2`, `0.3.0-rc.4`, and `0.3.0-rc.5` verified (`engines.dsh: >=0.3.0-rc.2 <0.4.0-0`, supporting 0.3.x); DSH 0.1/0.2 are no longer supported.
- Node.js `^24.22.3` or `>=26.13.1`.
- The Web profile must enable the official `voice-input` and `read-aloud` bundles and have a DeepSeek sign-in or API key.
- A browser with `getUserMedia`, Web Audio, and `AudioWorklet` (Chrome / Edge / Firefox / Safari 16+) or the official desktop app. Keep the page open; background capture and playback work, but some browsers restrict background `AudioContext` or mic permission, so allow them in browser settings.
- `hotline_register` and `hotline_speak` are DSH tools called by agents; no external MCP server is provided.

## Install and build

```sh
# From source (build in the plugin directory, then add to the target profile; replace "web" as needed)
cd plugin/dsh-hotline
pnpm install --frozen-lockfile
pnpm run build
dsh plugin --profile web add .

# Equivalent when the dsh CLI is not installed globally
npx -y @deepseek-ai/dsh plugin --profile web add .
```

Restart the DSH host after installing or upgrading. The KWS model is downloaded only when a wake word is first used (fixed ModelScope revision, per-file SHA verification, about 5 MB). Local ASR models download only when local ASR is selected or fallback enabled; local TTS models only when a local TTS engine is selected. None of these download otherwise.

## Usage

### Enter and exit

- `Ctrl+Shift+V` (`Control+Shift+V` on macOS), `Alt+Enter` (`Option+Return` on macOS) in the composer, or clicking the mic: enter voice mode. Press the same shortcut again, double-press `Esc`, or click the mic to exit.
- Entering voice mode makes the current session the default target and the first voice target; switching the visible page later does not change the default target.
- With “always-on standby listening” (`backgroundListening`) enabled and at least one wake word configured, wake words are also listened for outside voice mode. When off, exiting voice mode or closing the DSH page stops listening.

### Speaking

- **Speak directly**: in voice mode (when there are no wake words) or inside a follow-up window. If a DSH page has focus, the final text is previewed for about 2 seconds and `Esc` cancels sending; without focus the message is sent immediately.
- **Wake word**: say a registered Chinese wake word followed by a command; the whole sentence, including the wake word, goes to the bound sessions unchanged. Saying only the wake word sends the fixed Chinese message `（用户只说了唤醒词“A”，没有说具体内容，可能希望你继续）`. The voice system prompt tells the model that wake words bound to this session are call phrases only, so a leading wake word is not treated as request content. Unknown or unbound wake words show a notice and send nothing.
- **Hold `Ctrl` to talk**: only while a DSH page has focus. After about 180 ms it starts recording; release sends immediately; pressing another key (such as `Ctrl+C`) or losing focus cancels. Unless `interruptMode=off`, holding `Ctrl` is also the manual interrupt key.
- **Interrupt (`interruptMode`)**: default `open`; during playback, two consecutive frames judged as speech above the echo floor stop playback and start recording the next utterance, routed to the sessions that were speaking. `hold` interrupts only while holding `Ctrl`; `off` disables open-mic interruption. `Esc` with focus stops playback.
- **Stop**: stops playback and clears the queue without recording; requires a focused page.
- **Follow-up window**: after a wake word or send, a 10-second window (`followUpWindowMs`) allows speaking without another wake word, still routed to the current target or the session that just spoke; after the window it returns to standby.
- **Preview**: only a focused page shows the final text. `Esc` first cancels a pending preview, then stops playback, and a double `Esc` exits voice mode.

### Wake words and routing

- In Settings → Voice Mode, add/edit/delete wake words, choose `exclusive` (one session) or `group` (multiple sessions), and bind sessions. Agents can also register names with `hotline_register`. User settings take precedence over agent registration choices.
- Re-binding an exclusive name automatically unbinds the old session; a group name sends the same message to all bound sessions. If a user creates a name without choosing bindings, an agent may bind it later; an explicit empty binding saved by the user stays empty.
- Choose the default target in the mic right-click/`⋯` menu or Settings; it is fixed and does not follow the visible page. Unmatched speech goes to the default target.
- Chinese wake words are converted to initial/final tokens with `pinyin-pro`, then checked against the KWS `tokens.txt`. Unconvertible or OOV names are rejected, so the native KWS never exits on an invalid keyword. v1 does not support English names or per-word training.

### Read-aloud and tools

- Default `readAloud=off`: only `hotline_speak` speaks. `voice` reads replies in sessions that received voice messages; `always` reads model replies in every session.
- `hotline_speak` uses the Hotline TTS engine, global serial queue, captions, and interruption rules. Multiple sessions/tool calls queue and play one at a time. The call blocks until playback finishes or the user interrupts; an interruption clears unplayed sentences and returns a normal “interrupted by the user” result, not an error.
- Default `ttsEngine=deepseek`: voice follows DSH settings (`stella` / `tide`), rate is fixed, billing is per character, and submitted requests are not retried. If DeepSeek is unavailable, it fails with a notice instead of switching to Edge or local engines; choose another engine explicitly.
- Other engines remain available: `edge`, local `vits`, local `kokoro`, OpenAI-compatible servers, and Xiaomi MiMo.
- Ack fallback: if the target page does not ack playback, `hotline_speak` waits up to 5 minutes (internal `ackTimeoutMs`) and then fails as a playback failure.

### Browser and pages

- One DSH page captures the microphone. If it closes or stops being the capture page, another open page takes over; when all pages close, listening stops and voice mode exits.
- In voice mode `Esc` stops playback; stop/interrupt require page focus. In the background, interrupt by speaking or use a wake word. Background audio can continue playing, subject to browser autoplay policies.
- `audio-stop` with a `playbackId` clears only that utterance; it does not stop other playing content.

## Settings panel and full key reference

Entry: Settings → Voice Mode. On 0.3.x the plugin registers `settings.section`, `settings.plugin.item`, and `plugins.bundle.config`. Settings are stored in `$DSH_HOME/hotline.settings.json` (mode 0600; to reset, write `{}` instead of deleting the file). All settings apply immediately; local ASR/KWS/TTS models download and load lazily when needed.

| Key | Default | Description |
| --- | --- | --- |
| `ttsEngine` | `deepseek` | Read-aloud engine: `deepseek` (default, via DSH `deepseek-tts`, billed per character, no retry) / `edge` / `vits` / `kokoro` / `openai` / `mimo`; DeepSeek ignores `voice`/`rate` |
| `kokoroModel` | `int8` | Kokoro precision: `int8` (~109 MB) / `fp32` (~311 MB); loaded only for `kokoro` |
| `voice` | `zh-CN-XiaoxiaoNeural` | Voice for non-DeepSeek engines: VITS speaker / Kokoro voice / Edge ShortName / OpenAI-compatible text |
| `rate` | `1.1` | Speech rate for non-DeepSeek engines (0.5–2.0) |
| `asrBackend` | `deepseek` | Recognition backend: `deepseek` (default, DSH `deepseek-asr`) or `local` (local streaming zipformer2) |
| `allowLocalFallback` | `false` | Fall back to local ASR when DeepSeek ASR fails; off by default |
| `backgroundListening` | `false` | Always-on standby listening; requires a wake word, otherwise no capture |
| `followUpWindowMs` | `10000` | Follow-up window in ms (1000–60000) |
| `previewMs` | `2000` | Preview duration on a focused page in ms (0–10000; 0 sends directly) |
| `interruptMode` | `open` | Open-mic interruption: `open` / `hold` (Ctrl only) / `off` |
| `runningMessageMode` | `steer` | Voice message while an agent runs: `steer` next step / `queue` after the turn / `cancel` cancel the turn then send |
| `wakeNames` | `[]` | Wake-word list (name, type, bound sessions, sources); managed in Settings or `hotline_register` |
| `defaultTargetSession` | empty | Default target session; set to the current session when entering voice mode, not changed by page switches |
| `silenceMs` | `1500` | Endpoint silence in ms (500–30000); hold-to-talk sends immediately without waiting |
| `echoGateDb` | `6` | dB by which residual peak must exceed the echo floor for open-mic interruption (3–12) |
| `modelHost` | empty (official) | Model download host override; custom hosts require `allowCustomModelHost` |
| `readAloud` | `off` | Auto read-aloud: `off` only `hotline_speak` / `voice` voice-target sessions / `always` model replies in all sessions |
| `showCaptions` | `true` | Caption overlay during playback |
| `showStatusBar` | `true` | Status bar above the composer; when off, state folds into the mic button |
| `captionFontSize` | `0` | Caption size: 0=12px / 1=14px / 2=18px / 3=24px |
| `captionMaxWidth` | `1` | Caption width: 0=50vw / 1=70vw / 2=90vw |
| `shortcut` | `Ctrl+Shift+V` | Enter/exit voice mode shortcut; empty disables |
| `composerShortcut` | `Alt+Enter` | Toggle shortcut inside the composer; empty disables |
| `toolBeep` | `false` | Tool-call beep |
| `spokenFormat` | `true` | Speak Markdown/code blocks as natural spoken text |
| `bargeInSalvage` | `true` | Barge-in salvage: prepend the pre-roll seed to the new utterance; off disables the pre-roll ring |
| `backchannelYield` | `true` | Short backchannel yield setting (reserved) |
| `yieldMs` | `1500` | Yield window in ms (reserved, 500–3000) |
| `llmCorrect` | `false` | Lightweight host-LLM typo/punctuation correction before sending; falls back to raw text |
| `asrReplacements` | `[]` | Post-recognition replacement rules `[{from:[...],to:'...'}]` (max 200 rules / 12 KB) |
| `senseVoice` | `false` | Local ASR only: enable SenseVoice finalization (~228 MB); off by default |
| `senseITN` | `true` | Local SenseVoice inverse text normalization |
| `openaiPreset` | empty | OpenAI-compatible TTS preset; empty = manual; `OPENAI_PRESETS` in `src/tts-openai.ts` is authoritative |
| `openaiBaseUrl` | empty | OpenAI-compatible endpoint override; settings > preset > config file |
| `openaiModel` | empty | OpenAI-compatible model override |
| `openaiApiKey` | empty | Global fallback key for online TTS; stored 0600 on the host, only booleans returned, never echoed |
| `openaiApiKeys` | `{}` | Per-preset key map; only booleans returned |
| `mimoApiKey` | empty | Xiaomi MiMo key; never echoed |

**Migration**: old `dsh-voice-mode` settings are not read, deleted, or migrated. `mode`, old `wakeWord`, `autoSend`, `autoResume`, `idleTimeoutMinutes`, `interruptLevel`, and `bargeInMode` are removed. First launch uses defaults.

## Permissions, privacy, and security

- Only loopback (`127.0.0.1` / `::1`) is accepted; state-changing endpoints check same-origin and `Sec-Fetch-Site`, and are rate limited. LAN exposure requires explicit `allowLan` at the operator's risk.
- Voice audio is uploaded only to the local DSH host, which calls DeepSeek ASR/TTS. It is not sent to other third parties unless you choose Edge/OpenAI/MiMo. The plugin stores no audio files.
- Secrets are written to the host's 0600 settings file; `/settings` and `/config` never return plaintext. Logs are English and redacted.
- The KWS model comes from `pkufool/icefall-kws-zipformer-zh-en-3M-2025-12-20` (Apache-2.0) with a fixed revision and SHA verification; downloads are constrained by the model host allowlist and redirect checks.
- No external MCP server, system-wide global hotkeys, or floating overlay are provided.

## Troubleshooting

- **No microphone / “could not enter voice mode”**: allow microphone permission, focus the DSH page, and enable the `voice-input` bundle.
- **Recognition fails**: `asr_not_ready`, `asr_sign_in_required`, `asr_service_missing`, etc. appear in the status bar. Check DeepSeek sign-in/API key and DSH voice-input settings. If needed, set `asrBackend=local` or enable `allowLocalFallback`.
- **No read-aloud**: default `readAloud=off`; only `hotline_speak` speaks. Ensure the DSH `read-aloud` bundle is enabled and `deepseek-tts` is selected; other engines must be selected explicitly and downloaded.
- **Self-interruption**: on speakers without native browser AEC, set `interruptMode=hold` or `off`, or use headphones.
- **Wake word does not work**: check that a valid Chinese wake word exists and KWS is ready; without wake words use shortcuts or hold Ctrl. Download progress and failures appear in the settings card and status bar.
- **Mixed-version banner**: after upgrading the plugin, reloading the page without restarting the host leaves client and host build tags mismatched; restart the DSH host.

## Development

```sh
cd plugin/dsh-hotline
pnpm install --frozen-lockfile
pnpm run build
pnpm test
# repository root
just check
```

Tests use fake `speechToText`/`textToSpeech`, a fake KWS backend, and fake browser audio; they do not call paid APIs or download large models. Real DeepSeek, real microphones, and real Firefox background behavior are manual acceptance checks.

License: MIT. Attribution and third-party notices: [ACKNOWLEDGMENTS.md](https://github.com/Qaaxaap/dsh-hotline/blob/main/ACKNOWLEDGMENTS.md), [NOTICE](https://github.com/Qaaxaap/dsh-hotline/blob/main/NOTICE), [THIRD_PARTY_NOTICES.md](https://github.com/Qaaxaap/dsh-hotline/blob/main/plugin/dsh-hotline/THIRD_PARTY_NOTICES.md).
