# MCP 标准注解与客户端基础风险评级（MOB-122）

合同：[MOB-122 #451](https://github.com/uichat-mira/mira-mobile/issues/451)。E2/E3 分别由 #452/#453 持有设置和审批行为；本卡不是自动审批上线。

## 单一入口与规则

[协议客户端](../../src/mcp/mcpProtocolClient.ts) 校验 tools/list 中的四个标准布尔字段，保留缺失、显式 false、错误字段名，忽略无关扩展；不因为错误风险注解排除工具。元数据通过 [目录投影](../../src/mcp/mcpServiceCapabilities.ts) 原样进入 ToolManifest.mcpAnnotations，目录 revision 包含注解和当前定义，不从名称、描述、能力分组、旧 destructive/requiresApproval 或目录 riskHints 推导风险。

纯函数 [assessMcpAnnotations](../../src/mcp/mcpToolRisk.ts) 输出 ToolRiskLevel、原因与原始标准布尔依据。以下规则依次匹配：

| 条件 | 等级 | reason |
| --- | --- | --- |
| annotations 缺失 / 非对象或任何标准字段类型错误 | unknown | missing-annotations / invalid-annotations |
| 未获明确声明信任 | unknown | untrusted-annotations |
| readOnlyHint=true | low | read-only |
| readOnlyHint 缺失 | unknown | missing-read-only |
| readOnlyHint=false，destructiveHint=true | high | destructive-write |
| readOnlyHint=false，openWorldHint=true | high | open-world-write |
| readOnlyHint=false，destructiveHint=false，openWorldHint=false | medium | closed-additive-write |
| 其余部分缺失 | unknown | missing-write-hints |

标准 [MCP 2026-07-28 Tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) 及 [schema](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/schema/2026-07-28/schema.json) 区分只读、破坏、幂等、开放环境。规范默认值分别为 false、true、false、true；评级不是协议默认值解释器，未收到字段就没有该项证据。破坏性和幂等性的定义适用于非只读操作；idempotentHint 保留但不参与降级/重试。开放环境只读仍是低**声明副作用**风险，不能据此自动传输私密数据、放开网络目标、信任外部内容或保证没有其他风险。

## 信任与时效（供 E3 消费）

MCP 规范要求除可信服务之外的注解均视为不可信。服务已授权 / bearer 合法 / 固定 serverName，不等于声明经过验证。当前账号目录及 Desktop 配对合同只有身份、授权与治理元数据，没有独立的声明信任依据。Desktop 的 sideEffect 默认 none 还可能低报副作用。因此 **当前真实适配器不自动赋予 annotationTrust**；所有未获独立信任的声明输出 unknown（有效 hints 仍完整可见）。这不是业务白名单，也不把评级权推回服务端。

可信本地 discovery adapter 可明确为其具体 snapshot 提供 annotationTrust=trusted；必须具有实际 bindingKey 和 assertCurrent，不能从远端字段直接消费该信任位。该入口只是供维护者审查的扩展边界，不意味着已有生产信任配置。E3 若要在真实服务产生非 unknown 的有效评级，需明确可依赖的声明信任来源；不要把用户风险阈值、登录或低风险提示当作信任来源。无需为了本卡建设管理后台或改 wire。

下游通过当前 ToolGatewayClient.assessToolRisk(manifest) 查询，不在 UI/审批模块复制规则，不缓存或持久化评级。McpServiceToolGateway 以它实际发出的 manifest 对象匹配当前工具（包括别名），经 owning binding 的原有代际、缓存期限、凭据期限和授权断言再判级。返回 source 绑定真实 serviceId、canonical toolName、catalogRevision 及内部 bindingKey（后者不进入模型或日志）。旧引用、非 MCP 或不在当前目录的 manifest 为 not-current-tool；已知失效为 binding-stale。即使相同名字/定义也不能复用另一 binding 的评级。发现、披露和调用权限不因风险未知而被阻断。

未增加轮询/额外 tools/list 请求，沿用现有元数据窗口和撤权发现边界；不知道的服务端瞬时变化不能声称已发现。E3 必须在实际审批决策时通过当前 binding 重新评估，并遵循 Server/Host 审批、D12 披露许可、取消/接收方等原合同。此卡不触发真实工具调用、审批或自动重试。

## 自动审批阈值设置（E2）

[MOB-123 #452](https://github.com/uichat-mira/mira-mobile/issues/452) 在常规设置中提供唯一的全局自动审批策略，与智能体执行强度相互独立：

| 设置 | 可由 Mobile 代用户放行的已知风险 |
| --- | --- |
| 关闭（默认） | 无；需要审批的操作仍由用户确认 |
| 低风险 | low |
| 中风险 | low、medium |
| 高风险 | low、medium、high |

`unknown` 在任何档位都不自动审批；缺失、错误或旧版没有该字段的配置安全回退为关闭。阈值只决定 Mobile 是否有权跳过自己的确认，不能扩大工具、披露、Host 或服务端权限，也不改变已完成决定。E3 在每次决策时调用 `loadToolAutoApprovalPolicy()`；这是唯一读取入口，不直接读 GeneralSettings 或缓存阈值。

生产真实可代审批路径建立前，该设置只在非 prod 构建显示，避免生产用户看到无效开关；存储、迁移和纯决策合同已可由测试验证。实际自动审批行为仍由 #453 及总卡验收，本卡不修改 Gateway/审批执行。

## 真实审批接线（E3 / MOB-124，普通路径）

Pi Core 的现有 piAgentApproval.ts 决策点读取当前 ToolGatewayClient.assessToolRisk 与 loadToolAutoApprovalPolicy。只有可信本地审批所有者明确在本次请求标记 autoApprovalEligible、调用身份完全一致、当前 MCP binding 评级可用、阈值覆盖时自动决定；无此标记、未知、越阈值或独立披露许可均进入原有人工路径。标记仅为本机适配器的内部合同，不解析任何远端同名字段、不由模型参数生成。自动决策不进入人工等待时钟；自动与人工仍调用同一 resolveApproval，自动分支携带当前 manifest 供 binding 再次校验，不允许目录替换后按旧别名审批。审批事件仅新增来源、阈值、风险等级和原因，不含参数、正文、接收方或凭据；审批决定不是工具执行成功。现有运行活动展示自动审批来源，不新增持久审计存储。未改 Server/Host 审批或 D12 的逐次披露。

123 规则使用唯一有序选项表，不维护双份风险等级映射；全局设置写入未确认时评级策略暂为 off，保存失败仍显示实际已保存值及错误，下一次决策重新读设置。

**可达性与发布缺口：** 实际生产适配器均未提供独立声明信任；已查明 LocalToolGatewayClient 只生成私密结果披露审批，RemoteToolGatewayClient 和 Desktop MCP 生成 Host 审批，本机 web 原本无需审批。没有现成的生产普通可代审批对象，不能因此制造新弹窗或放宽私密数据许可。普通分支由两个独立标准 MCP RPC fixture（真实 Pi、客户端、绑定及 Gateway）验证，可信本地 fixture 的明确请求标记只存在于测试；不等于生产自动审批已可用。生产 UI 仍隐藏；本卡未取得设备候选录屏、真实外部服务/模型调用或重复读信审批减少的证据。

待维护者裁决的 D12/#337 替代方案：第一次由用户明确授权在本轮任务内将指定真实服务、明确数据范围及指定实际模型接收方的结果披露给模型；后续仅在该有效许可范围内使用全局风险阈值，另一个工具/数据类别越界、账号/服务/接收方切换、撤权或本轮结束即重新确认/失效。读权限、只读声明及风险阈值本身不产生披露许可，历史重放/记忆仍独立限制。必须先明确可信声明与可证明的数据范围、接收方身份，再实现并更新 #337/D12；本次不批准、不实现该替代合同。

## 公开及第一方声明样本（2026-12-02 源码核查）

以下 T/F/— 为四个布尔值（readOnly / destructive / idempotent / openWorld）。等级是**假设声明另有可信依据时**的纯函数结果，不代表生产信任授权、真实行为准确率或线上 tools/list 抓包。

| 来源/工具 | 四值 | 等级 |
| --- | --- | --- |
| 狐邮 READ_ONLY（mail get/list） | T/F/T/F | low |
| 狐邮 WRITE_CREATE（draft create） | F/F/F/F | medium |
| 狐邮 WRITE_DISCARD | F/T/T/F | high |
| 狐邮 SEND | F/T/T/T | high |
| Desktop sideEffect none | T/F/F/F | low |
| Desktop local-write | F/T/F/F | high |
| Desktop network | F/F/F/T | high |
| Desktop process | F/T/F/T | high |
| MCP Fetch fetch | T/F/T/T | low |
| MCP Filesystem read_text_file | T/F/T/F | low |
| Filesystem append_file | F/F/F/F | medium |
| Filesystem write_file | F/T/T/F | high |
| Playwright browser_navigate | F/T/—/T | high |
| Playwright browser_snapshot | T/F/—/T | low |
| Supabase list_tables | T/F/T/F | low |
| Supabase execute_sql | F/T/F/T | high |

来源固定版本：
- 狐邮 prod commit [417bf41 · mail.ts](https://github.com/uichat-mira/who-you/blob/417bf414c92732fe95669d263f3ba0e103e49a9e/src/mcp/mail.ts) / [drafts.ts](https://github.com/uichat-mira/who-you/blob/417bf414c92732fe95669d263f3ba0e103e49a9e/src/mcp/drafts.ts)。
- Desktop prod [91cb97b · remote-mcp.ts](https://github.com/uichat-mira/mira-desktop/blob/91cb97bfb333fba4a057fd8c39c8fcea61cad5a4/server/src/routes/remote-mcp.ts)；默认 none 属上游精度债。
- MCP reference servers [b502fd9 · fetch README](https://github.com/modelcontextprotocol/servers/blob/b502fd9fc711de7285977396db3b8a732d1c9f64/src/fetch/README.md) / [filesystem README](https://github.com/modelcontextprotocol/servers/blob/b502fd9fc711de7285977396db3b8a732d1c9f64/src/filesystem/README.md)。
- Microsoft Playwright [6005190 · MCP tool mapping](https://github.com/microsoft/playwright/blob/60051902e020665048f957240d971b800924ce46/packages/playwright-core/src/tools/utils/mcp/tool.ts) / [navigate](https://github.com/microsoft/playwright/blob/60051902e020665048f957240d971b800924ce46/packages/playwright-core/src/tools/backend/navigate.ts) / [snapshot](https://github.com/microsoft/playwright/blob/60051902e020665048f957240d971b800924ce46/packages/playwright-core/src/tools/backend/snapshot.ts)。snapshot 支持 filename（写文件），即使 readOnly 仍暴露声明精度局限；此例不能证明真实副作用为零。
- Supabase [a603b3a · database-operation-tools.ts](https://github.com/supabase/mcp/blob/a603b3a867fe7ef8ab5428b296110ca1d011912b/packages/mcp-server-supabase/src/tools/database-operation-tools.ts)。样本取基础 toolDefs，不推断 read-only 模式实际工具改写结果。

## 可复现验证

- T1：mcpToolRisk.test.ts 四项 true/false/缺失组合（3^4=81）、无效字段、标准声明样本、信任差异。
- T2：mcpProtocolClient.test.ts 和 mcpServiceCapabilities.test.ts，真实客户端 mock 外部 RPC 的混合工具列表、注解保真、错误隔离、annotation-only revision 变化。
- T3：mcpServiceBinding.test.ts 与 accountServiceRegistry.test.ts，已认证目录/绑定、披露、同名别名、刷新/失效/信任变化、原有审批回归。保留 Pi Core 与 Desktop 回归测试。
- 命令：npm run typecheck；npm test -- --runInBand src/mcp src/tools/localAgentToolGateway.test.ts src/tools/dataDisclosure.test.ts src/runtime/piAgentToolCatalog.test.ts src/runtime/piAgentLoop.multiMcpService.test.ts src/runtime/piAgentLoop.mcpService.test.ts；npm run lint。执行结果以 PR 指定 SHA 证据为准。未执行真实外部工具、未修改 Server、无设备/原生构建证据。
