# 当前恢复点（2026-12-23）

> 本文件是唯一任务恢复点，按状态重写，保持 ≤120 行。历史批次记录见[旧账本档案](archive/STATE-until-2026-11-12.md)。

## 当前版本与发布状态

- 最新已发布版本仍为 `v0.7.55`（上游 `dsh-voice-mode` 基线；CHANGELOG 最新已发布段）。v1 改造在工作区实现，尚未发布、未推 tag；`package.json` 版本暂保持 `0.7.55`，待发布时统一滚动。
- v1 改造状态与提交记录见 [执行计划](../plan/2026-12-17-hotline-execution.md)。
- 兼容性已收窄到 DSH **0.3.x**：`engines.dsh >=0.3.0-rc.2 <0.4.0-0`；Node `^24.22.3 || >=26.13.1`；支持矩阵 3/3/3（`0.3.0-rc.2`、`0.3.0-rc.4`、`0.3.0-rc.5`；rc.4 已完成独立 profile 真实端到端验收，rc.5 完成锚点与双端类型补验），历史 0.1/0.2 证据保留在 [兼容契约](../compat-contract.md) 与归档。
- `dsh.client.inject` 为 8 个锚点（移除 `@deepseek-ai/dsh-client-ui-settings-plugins`）；devShell 使用 Node 24.22.3。

## 本机运行态与部署边界

- **安装与构建**：npm 发布尚未处理，当前按源码安装；源码安装、重建与提交产物见[贡献指南](../../CONTRIBUTING.md#本地开发)。
- **生效方式与升级**：浏览器侧 bundle 按请求读盘（刷新页面即生效）；宿主入口在进程启动时加载（**需重启宿主**）。只刷新不重启会形成“界面新、宿主旧”的混合版本，状态条会提示 buildTag 不一致。
- **回滚锚点**：上一正式版本 `v0.7.54`，当前正式版本 `v0.7.55`。

## 后续工作重点

- **v1 手工验收**：真实 DeepSeek ASR/TTS（计费）、真实麦克风/KWS、Firefox 后台收音/播放、`hotline_speak` 打断与多标签页迁移；自动化测试使用假服务，不替代真机。
- **发布前**：完成 `just check`、`check-engines`、`check-anchors`、`check-doc-anchors`、`verify-install` 全绿；同步 CHANGELOG/README/STATE/版本号；不执行 npm 发布或推 tag，除非维护者明确要求。
- 历史 `docs/qa/` 与 `docs/archive/` 中的 v0.x 验收记录保留作参考，但不代表 v1 状态。

## 维护者职责边界

- **真机声学验收**：真实麦克风、回声打断与听感；自动化测试与隔离浏览器冒烟不替代真实音频硬件体验。
- **仓库与发布管理**：正式版打标签发布及私有环境凭据管理由维护者执行；公开仓库文档不记录私有主机路径、进程信息或密钥内容。

## 关键参考入口

| 入口 | 说明 |
| --- | --- |
| [执行计划](../plan/2026-12-17-hotline-execution.md) | v1 批次、审查记录、验证门与测试处置 |
| [实现设计](../plan/2026-12-17-hotline-implementation.md) | 模块职责、契约与现态符号锚点 |
| [需求规格](../plan/2026-12-17-hotline-requirements.md) | 用户确认的目标行为 |
| [兼容契约](../compat-contract.md) | 现行 DSH 0.3.x 支持与历史证据 |
| [变更日志](../../CHANGELOG.md) | Unreleased v1 与已发布版本 |
| [根 CONTEXT](../../CONTEXT.md) | v1 运行链路、不变量与设置语义 |
| [依赖政策](../dependency-policy.md) | 依赖升级与 engines 准入判据 |
