# 致谢、版权与归属

Hotline（仓库 `dsh-hotline`）直接派生自 [qishuilalala/dsh-voice-mode](https://github.com/qishuilalala/dsh-voice-mode)，后者又派生自 [haoku123/dsh-voice](https://github.com/haoku123/dsh-voice)。Hotline 保留上游与更早上游的版权、许可和归属说明；本项目按 MIT License 发布。

## 上游与派生关系

- [dsh-voice-mode](https://github.com/qishuilalala/dsh-voice-mode)（Copyright (c) 2026 dsh-voice-mode contributors，MIT License）——Hotline 的直接上游，当前基线为 v0.7.55。
- [dsh-voice](https://github.com/haoku123/dsh-voice)（Copyright (c) 2026 haoku123，MIT License）——dsh-voice-mode 的更早来源。
- Hotline fork：Copyright (c) 2026 dsh-hotline contributors，MIT License。

## 社区贡献

- [@dyguests](https://github.com/dyguests)——上游语音按钮状态、快捷菜单等交互改进（上游 README 标注的 PR #16 / #17）。

## 主要组件与服务

- [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)（Apache-2.0）——本地语音识别、VAD 与本地语音合成推理。
- [msedge-tts](https://github.com/Migushthe2nd/MsEdgeTTS)（MIT）——Edge 在线朗读客户端。
- DeepSeek Harness（DSH）——本插件的宿主与集成目标。
- `@voice-mode/core`（MIT）等随包内联的第三方包——完整列表与许可全文见 [THIRD_PARTY_NOTICES.md](plugin/dsh-voice-mode/THIRD_PARTY_NOTICES.md)。

## 许可与版权

- 项目整体按 [MIT License](LICENSE) 发布。`LICENSE` 保持上游原文，未作改写。
- 上游、更早上游与本 fork 的版权及派生归属见 [NOTICE](NOTICE)。
- 第三方包的许可全文见 [THIRD_PARTY_NOTICES.md](plugin/dsh-voice-mode/THIRD_PARTY_NOTICES.md)；运行时按需下载的语音模型遵循其各自上游许可。
