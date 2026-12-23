# Hotline 文档索引（v1）

本仓库是 Hotline，远端为 [Qaaxaap/dsh-hotline](https://github.com/Qaaxaap/dsh-hotline)。v1 行为以 [需求规格](plan/2026-12-17-hotline-requirements.md) 为准，实现见 [实现设计](plan/2026-12-17-hotline-implementation.md)，批次与审查记录见 [执行计划](plan/2026-12-17-hotline-execution.md)；前期草稿与 fork 基建审计保留在 [改造草稿](plan/2026-12-17-hotline-plan.md) 与 [Fork 基建审计](plan/2026-12-17-fork-infrastructure.md)。上游历史文档（ADR、findings、archive 等）保留供回溯，其中关于流式识别、草稿发送、toggle/hold/once、文本唤醒词的描述属于 v0.x 记录，不代表 v1 现态。

当前状态见[当前恢复点](rules/STATE.md)；开发者从[贡献指南](../CONTRIBUTING.md)开始，v1 运行链路、不变量与设置语义见[开发者上下文](../CONTEXT.md)。

> 终端用户请直接阅读仓库根 [README.md](../README.md)、[plugin/dsh-hotline/README.md](../plugin/dsh-hotline/README.md) 或 [English README](../plugin/dsh-hotline/README.en.md)。

## 快速导航

1. **安装与上手** → [README.md](../README.md) / [plugin/dsh-hotline/README.md](../plugin/dsh-hotline/README.md)
2. **用法与设置项** → [插件中文说明](../plugin/dsh-hotline/README.md)（「用法」和「设置面板与全部配置项」）
3. **宿主与平台兼容性** → [docs/compat-contract.md](compat-contract.md)（仅支持 DSH 0.3.x；历史实证归档）
4. **故障排查与手工验收** → [插件排障](../plugin/dsh-hotline/README.md#排障) + [执行计划](plan/2026-12-17-hotline-execution.md)
5. **架构与设计决策** → [CONTEXT.md](../CONTEXT.md) + [实现设计](plan/2026-12-17-hotline-implementation.md) + [docs/adr/](adr/README.md)（历史 ADR）+ [docs/glossary.md](glossary.md)
6. **本地开发与贡献** → [CONTRIBUTING.md](../CONTRIBUTING.md) + [依赖策略](dependency-policy.md)

## 文档目录

| 目录 | 说明 |
| --- | --- |
| [adr/](adr/README.md) | 架构决策记录（ADR 0001–0015）：关键技术方案的背景、取舍与后果 |
| [plan/](plan/README.md) | v1 需求、设计、执行计划与历史规划 |
| [qa/](qa/README.md) | 历史测试分层、离线基准与验收记录（v0.x 口径，按记录时点解读） |
| [findings/](findings/README.md) | 声学测量、运行时行为分析与真机录制结论 |
| [competitive/](competitive/README.md) | 同类语音方案调研与长期需求备忘 |
| [governance/](governance/2026-11-12.md) | 项目治理记录与阶段决策纪要 |
| [rules/](rules/README.md) | [当前恢复点](rules/STATE.md)与早期进度归档 |
| [archive/](archive/README.md) | 已完成阶段的历史实施计划与专项审查归档 |
| ~~research/~~ | 本地临时调研底稿（gitignored，不纳入公开仓库） |

## 核心参考文件

- [docs/compat-contract.md](compat-contract.md) —— DeepSeek Harness 多版本兼容记录、跨平台运行时支持矩阵与验证边界
- [docs/dependency-policy.md](dependency-policy.md) —— 运行时依赖、内联第三方包与版本锁定策略
- [docs/glossary.md](glossary.md) —— 声学、识别、打断与播放链路术语表
- [docs/fixture-recording.md](fixture-recording.md) —— 本地声学调试录制开关与离线分析用法
- [docs/mkdocs.yml](mkdocs.yml) —— 文档站构建配置（本地按需构建，未接入自动部署）
