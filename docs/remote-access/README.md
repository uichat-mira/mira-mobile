# Remote / Relay / Tailscale 工程归档

归档日期：2026-08-27

本目录保存 Mira Mobile 早期 Remote Host、Relay、Tailscale 联通、配对与 Transport 施工文档。

这些文档继续作为历史协议、设计决策、实现过程和验收证据保留，但**不再承担当前任务台账职责**。文档内部出现的“当前”“下一阶段”“P0/P1/P2”“排期”等描述，应按各自原始更新时间理解。

例外：[远程连接 V1](remote-connection-canonical-v1.md) 已在 2026-11 的 D1/D2/D4 决策中更新，现行连接行为合同不因本目录早期工程归档而失效。其他旧方案不能覆盖该合同或当前代码。

当前移动端工作的事实来源：

- [Mira Mobile GitHub Issues](https://github.com/uichat-mira/mira-mobile/issues) —— 当前任务契约和验收状态。
- [Pi Core Mobile 工程说明](../engineering/pi-core-mobile-bridge.md) —— 当前 Local Agent 实现及执行预算。
- dev 分支的源码、配置和 CI —— 当前运行与构建事实。

归档原则：

- 不删除旧协议和验收证据；
- 不用旧排期覆盖新的 MOB 系列任务；
- 当前工作项合同及验收以 GitHub Issues 为准；旧 Markdown 台账不再更新或复制；
- Host / Desktop canonical contract 仍是服务端能力真相源，Mobile 不自行发明接口。
