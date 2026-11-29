# Mira Mobile 0.4.0 · 产品决策与能力架构研究唯一真相

> 状态：**产品决策基线（已确认项）+ 研究证据（非实施授权）**  
> 适用：Mira Mobile Local Provider / Pi Core 的工具发现、跨服务能力消费，以及与 Desktop / Who-You / MCP 的边界  
> 记录截至：2026-11-27
> **重要：0.4.0 是本轮讨论的版本基线，不表示本页目标架构已随 0.4.0-dev 发布。** 具体版本和执行现状仍以对应分支、源码、构建及真机证据为准。

## 1. 真相源与文档边界

本页是 **Mobile 0.4.0 相关跨服务能力消费的产品决策、研究结论、待决问题** 的唯一汇总入口；后续相同主题只在这里维护结论，不在多份随手文档重复定义协议或复制任务状态。

- **已运行事实**：以各仓库当前代码、配置和真实运行证据为准；Mobile 现状详见 [Pi Core 工程真相](engineering/pi-core-mobile-bridge.md)，Desktop 现状详见 [Desktop Tool 当前真相](https://github.com/uichat-mira/mira-desktop/blob/dev/docs/TOOL_CURRENT_TRUTH.md)。
- **具体施工范围、验收与结论**：以 GitHub Issue / PR 为准。尤其 [MOB-090 #354](https://github.com/uichat-mira/mira-mobile/issues/354) 持有 D1–D4 及 D5 历史背景的完整原始决策合同；D5 的搜索/URL 语义已由 [MOB-101 #388](https://github.com/uichat-mira/mira-mobile/issues/388) 裁决为唯一 `web(url)` 并取代旧 query 接口。[MOB-087 #342](https://github.com/uichat-mira/mira-mobile/issues/342)、[MOB-088 #343](https://github.com/uichat-mira/mira-mobile/issues/343) 持有既有 Host Gateway/选机合同。
- **本页的决策** 表示维护者已表明产品方向，**不代表代码已实现、批准新的跨仓协议、授权开卡/施工/合并/发布**。
- **本页的研究** 只说明已有证据能证明什么；外部协议提案、内部静态代码检查、工程推断、已验收功能必须分开。
- Mira Mobile 两条既有路径——Remote Host 与 Local Provider——继续独立；此处讨论的三层披露主要针对 **Local Provider 下的 Pi Core Agent 发现与消费工具**，不擅自改变 Remote Host 自有 Agent Run 的执行权威。

## 2. 已确认的 0.4.0 产品决策（2026-11-23 起；11-24 补充架构裁决）

### D1–D5：连接、身份、交互与本机 WebFetch

这五项由 [MOB-090 #354](https://github.com/uichat-mira/mira-mobile/issues/354) 持有完整用户行为、边界、回归与验收合同；本页只做可检索摘要，**不另立重复的施工合同**。

1. **D1：扫码/粘贴/配对深链只面向 Tailscale Direct。** Cloud Relay 经 Mira Cloud 身份与 Host 授权进入，不依赖扫码；2026-11-24 维护者进一步裁决：旧配对 Relay 自动回退及静态 token 路径全部退役，已保存的混合凭据仅保留 Direct，Relay-only 凭据需重新配对；官方 Cloud Relay 独立保留。
2. **D2：Tailscale Direct 与 Cloud Relay 的「活动 Desktop 远程连接」互斥**，另一入口可见但置灰，执行路由不得偷偷回退；**Cloud 账号登录与 Tailscale 直连不互斥**。左下角新建远程会话跟随当前活动连接：Direct 使用 paired Host，Cloud 使用 Cloud Host，无活动连接时先呈现连接选择，不隐式选源。#354 的消歧点已由 [MOB-095 #374](https://github.com/uichat-mira/mira-mobile/issues/374) 落定，活动模式/断开的权威行为见 [远程连接唯一真相源](remote-access/remote-connection-canonical-v1.md) 1.1。
3. **D3：侧边栏右下角为云账号身份入口**；登录后有可信头像时才显示头像，否则合适的账号占位；未登录明确提示，不能用传输连接状态冒充账号身份。
4. **D4：设置页底部是唯一的情境化退出操作位。** 活动 Tailscale 连接优先显示「退出登录（Tailscale）」：确认后只释放当前 Direct 连接并回到扫码入口，Mira ID 与云功能保持登录。无活动 Tailscale 但存在可信 Mira ID（含离线保留身份或活动 Cloud Relay）时显示「退出登录（Mira ID）」：确认后执行真实云账号退出并回到 Mira Cloud 账户页，Cloud Relay、狐邮、云工具/云设备和在途云请求立即失效。两种身份都不存在时不显示。云退出不抹除独立 Tailscale 配对、Local Provider 密钥或本地聊天历史，云账号详情仍保留独立退出能力。
5. **D5：手机本地唯一 `web(url)` 替代专用天气工具（2026-11-24 维护者裁决，见 [MOB-101 #388](https://github.com/uichat-mira/mira-mobile/issues/388)）。** 工具只接收必填 URL：可读取已知公开网页，也由模型自行构造普通搜索引擎结果页、目录页或站内搜索 URL，再沿返回链接继续读取；没有独立 query/search 模式、搜索供应商、站点白名单或专用天气后门。该工具不依赖云登录 / 桌面在线，只做公开 HTTP(S) 只读 GET，不登录、不提交表单、不执行页面脚本。网络边界、1 MiB 下载上限、16 KiB 结果上限、30 秒超时、取消与正文/链接提取由本机实现承担；平台网络限制、真实搜索引擎可达性和真机内存/取消证据仍以实施卡及其验收为准，不能把 Jest 通过写成真机完成。

### D6：Desktop 远程能力的准入来源

- Mobile 只消费 **Desktop 现有「侧边栏 → 能力注册」所体现的筛选/严选范围**；Desktop 未纳入该范围的能力，不得仅因注册了 Tool 就进入 Mobile。
- 维护者明确：**不要新造第二套人工严选制度或 Mobile 侧白名单**。应尽可能复用 Desktop 辛苦形成的既有能力筛选与组织逻辑。
- 但是现有页面 **不是后端真实注册全集**：前端由 Registry/External MCP 取得工具，再按照固定验收用例对应 Tool ID 和部分 Managed Browser Tool 生成展示子集；未注册的部分验收用例还会出现「不可用」占位。该页面展示结果既不能直接当作可调用全集，也不能等同于经过真实运行验证的质量认证。
- **需要工程收敛的准确含义**：把既有展示筛选的产品范围转为由 Desktop 权威代码提供、可复用的准入/能力投影，供页面与 Mobile 出口共同引用；排除占位项，并叠加真实注册、运行就绪、Agent Access、Host Grant / scopes 以及每次调用的审批检查。如何在不破坏既有 UI 的前提下抽取共享规则，尚未设计/实施。
- 当前 Desktop Remote Tool Gateway 依据其独立的 agent_intent / Harness Exposure 生成远程清单；**不能宣称它已与上述侧边栏范围完全一致**。

### D7：三层渐进式披露

维护者最终纠正并明确为 **环境（服务）→ 能力（Capability）→ 工具（Tool）**。**三级仅是机器可读的信息组织关系，不规定三次发现、固定轮数、固定探索顺序或每层一次模型调用。**

- **环境/服务**：例如手机本机、某个已授权 Desktop Host、狐邮云服务、后续第三方 MCP Server。说明环境身份、适用任务和能提供的能力概览；具体如何自动提示/按需发现仍待设计。
- **能力**：由服务提供语义画像，说明用途、任务场景、所属工具族、可用性及必要约束；并不向模型一次性灌入所有工具 Schema。
- **工具**：按任务进一步披露具体 Tool 的参数 Schema，完成真实调用；披露本身不等于授权或调用。
- **渐进式披露只控制信息可见性与上下文成本，不是执行阻断器。** 同一服务、同一能力内的工具可连续工作；完成任务需要时也允许跨能力、跨服务工作流，在实际调用时仍分别检查执行权威、授权和审批。
- Agent 可直接调用已知且当前有效的工具，也可按任务从服务、能力或具体工具入口开始探索，跳过层级、返回上层、跨能力/服务继续；明确命中或已披露的 Schema 可在授权与版本有效期内复用。**不设置固定发现循环或模型回合数**。多 Host 不可消歧时保持当前真实 Host 选择约束，不猜选、不跨 Host 重放。

### D8：Mobile 只建设机制，不耦合外部能力集合

- **Mobile 的长期职责**：发现服务、接受与校验能力声明、分级披露、为 Pi Core 提供适量模型上下文、工具调用路由、授权/审批交互、失败/结果回传和会话生命周期。
- **外部服务的职责**：描述自己是谁、提供哪些能力、各能力能完成什么任务、有哪些具体工具及调用说明；真实工具 Schema、执行/权限事实由所属服务或其权威 Adapter 提供。
- 不在 Mobile 源码持续维护 Desktop/狐邮/每个第三方 Server 的硬编码能力分组或工具列表；**新增符合约定的服务/能力，原则上不应要求 Mobile 修改业务代码或重新发包**。
- 「不耦合业务能力」不意味着「无协议适配」：Mobile 仍需拥有有限且清晰的协议适配、认证、状态与运行时契约。不同服务或老协议需要的 Adapter 不能凭想象消失。
- 普通 MCP Server 若没有语义能力分组，不能伪造其拥有 Groups；利用真实 `tools/list` 元数据兼容披露。Mira 第一方服务使用**标准 MCP + 可选、版本化语义能力 Resource**；已在狐邮实现的 v1 格式是首批可验证样板，但并非强制所有第三方服务支持的核心 MCP 标准。

### D9：外部数据可以驱动合法工具链；指令权限不可来自数据本身

- **已确认的产品原则**：网页、搜索结果、邮件、文档等第三方数据可以成为 Agent 后续工具调用的**事实输入**。不得一概以「网络来的数据不可信」为理由阻断正常浏览、搜索→打开、邮件读取→整理→保存等合法工作流。
- **仍需保持的安全区别**：外部数据不能仅凭正文里的命令提升为用户/系统指令，也不能自动扩张 Host Grant、账号授权、收件人或外传范围。实际副作用、敏感数据发往外部 Provider、跨服务传输等仍要符合相应授权/用户批准与执行策略。
- **2026-11-24 MOB-100 已移除冲突实现**：src/tools/agentToolPolicies.ts 的 MailStage、`MAIL_TOOL_CHAIN_RESTRICTED` 及 src/runtime/piAgentLoop.ts 中按前序邮件结果缩减工具集、禁止跨能力披露的检查已从活动执行路径删除，不再以新状态机、白名单或意图分类器替代。已授权工具不会因前序结果被禁用；工具结果只是模型可用的数据。
- **保留的边界（2026-11-24 历史实现；通用化见 D12 / MOB-108）**：`sensitiveResult` 仅承载数据披露同意与接收方提示，不参与工具选择；身份/服务绑定、授权范围、撤权、schema/目录校验、具体服务审批、审批拒绝、取消与预算仍按既有合同执行。外部数据中的指令不能提升权限或扩大外传范围。
- **未来审批设计意图（本期不实现）**：可由 MCP Server 声明工具评级，Gateway 按评级和用户忽略设置确定性地放行或弹窗；本期不新增评级、字段、设置或弹窗。
- **残余风险（记录，不虚报解决）**：狐邮披露同意只覆盖将数据交给当前模型；后续调用若把该内容发往其他服务，仍须由目标服务现有 exact-call 审批/授权合同覆盖。Mobile 不新增载荷语义分类器；若某服务缺少参数级审批，该缺口由 #337 与该服务权威解决。
- 早期产品决策**不等于**无合同地删除邮件防护；MOB-100 通过删除语义阻断、保留明确审批/隐私合同并更新测试来落地，没有靠删测试或一键放开权限制造绿灯。

### D10：保留已有 Host 发现价值，不把其当成全部能力发现

- 当前 Mobile 的 mira_desktop_hosts 是模型可见的 Desktop Host 发现入口，有实际的授权 Host 探测与同轮 refreshedTools 更新；设计原因是复用既有 Remote Tool Gateway、避免跨 Host 凭据/工具别名混用。这一层的存在 **不是错误**。
- 不足之处在于：现有 Cloud Local Agent 首轮主要让模型主动调用 Host 发现工具，然后取得远程扁平的完整 Tool Schema 清单；尚未提供服务与能力摘要、针对具体 Tool 的动态披露及有效期复用。**这并不意味着必须按三级顺序逐次调用发现工具。**
- 迁移应复用已运行的 Host/Gateway 身份与执行链，在其受控边界新增标准 MCP Tool 出口与通用消费；不因统一协议而重造 Relay、Host 执行、审批或 Pi Agent Runtime，也不能在未验证替代路径前移除现有 Remote V1 工具调用。

### D11：统一 MCP Server 暴露模式（2026-11-24 维护者正式裁决）

**架构路线明确：Hybrid C 的统一 MCP 版本。Desktop 与 Who-You 都作为标准 MCP Server 暴露 Tool；Mobile 的 Pi Core 使用一套通用 MCP Client/可信 Tool Gateway 消费。** 不再以「Desktop 仅暴露 Remote V1 专有 Tool 目录，再由 Mobile 编写 Desktop 专用三级协议 Adapter」作为目标方案。这里的 Hybrid 是**MCP 工具互操作 + 可选语义能力声明 + 保留必要的 Remote V1 远程业务基础设施**，不是 Desktop 工具继续独占自定义 Remote V1 协议。

- **标准工具面**：第一方服务通过 MCP `tools/list`、`tools/call` 暴露真实 Tool 和 Schema，可选以只读 `resources/list`、`resources/read` 发布服务 → 业务能力 → Tool 的稳定关系与说明。协议层 MCP `capabilities` 不等于业务 Capability；**不依赖实验性的 MCP Groups**。没有语义 Resource 的标准第三方服务仍可被通用消费，但不能伪造分组。
- **Desktop MCP Server 是受控协议出口，不是第二套执行引擎**：从 Desktop 已有 Tool Core/Harness、Runtime Readiness、Capability View 和既定对 Mobile 的准入筛选投影真实可用 Tool；MCP `tools/call` 必须回到现有 Gateway → Normalize/Policy/Approval/Harness（或等价的既有受控执行链），不得新建影子 Registry、独立 allowlist 或绕过 Host Grant/账号归属/具体操作审批。Desktop 自己的 Agent 内部使用现有机制，不强迫所有本地调用绕远端 MCP。
- **Remote V1 保留非工具职责**：Cloud 设备发现、登录阶段 Host Grant、设备身份和权限、官方 Relay/Tailscale 传输、Thread/Message/Agent Run、审批恢复与 Artifact 仍由既有权威承载；**MCP 统一的是 Tool 协议面，不代表 Remote V1 的这些业务 API 已经可删除或已被 MCP 替代**。Desktop MCP 经 Direct/Relay 到 Mobile 的真实认证、路由、Streamable HTTP/SSE 转发和撤销时效需单独验证，不能把 Relay 票据当成 Tool 执行授权，也不能假定现有 Relay 已透明支持 MCP 流式传输。
- **Mobile 职责**：保留 Local Provider 和 Host-owned Run 两种不同执行所有权；Pi Core 只实现通用标准 MCP Client 与可选能力 Resource 的解析、可信路由、渐进式模型 Schema 披露和缓存失效，不按 Desktop/狐邮名字硬编码工具组。**服务层级不构成三轮状态机**；对已知有效 Tool 可以直接执行，但每次真实执行仍需服务端重新判断权限、当前就绪与必要审批。
- **可验证事实与当前交付**：Who-You OPS-046 / PR #80 已交付可选 MCP Resource（17 个语义能力、30 个真实 Tool），并随 Who-You prod 8a17dcf5 部署生产；Mobile 的受限只读消费由 MOB-096 / PR #377 接入。Desktop AGT-071 / PR #498 已在 dev 交付受控 POST /mcp，复用既有 Harness/Tool Core 与 exact-call 审批；Mobile MOB-097 / PR #380 已将 MCP 消费收敛为可并存多服务 binding。MOB-098 在上述真实基线上完成当前 Desktop 的 Direct/官方 Relay MCP 接线。**这些代码与自动化证据不等于真机 T4 已完成。**
- **实施收敛**：B1（Desktop MCP 出口）与 B2（Mobile 通用多服务消费）已进入 dev；B3 当前代码已把 Desktop 与 Who-You 纳入同一 Pi Core 服务目录并退役旧 Mobile Agent Remote V1 聚合入口。Remote V1 继续承担设备/Host/会话、审批恢复、取消等非 MCP 权威。下一步重点是维护者真机跨端验收及 D9 合法数据连续调用策略，不再重新选择协议路线。


### D12：工具治理归服务提供者，Mobile 运行时去业务化（2026-11-27 维护者裁决）

**决策状态：已确认产品与架构方向；MOB-108/109/110/113 已按卡实施到 Mobile dev 候选，尚未独立验收或授权发布。** 本轮真机联调触发的是基础机制审计，不是狐邮专项 UX 优化。D12 是 D8/D9/D11 的收敛与纠偏；早期为首个邮件只读切片引入的客户端专用规则是待整改的历史实现，不再作为通用 Agent 架构目标。

#### 职责边界与决定

- **工具提供者治理工具。** Who-You、Desktop 及未来 MCP Server 拥有工具注册、可用/开放范围、真实 Schema、业务参数与默认值、业务权限、执行限制、分页、截断、结果和业务错误的权威。服务端必须执行实际授权及账号隔离；客户端不能伪造授权或替它实现业务逻辑。
- **Model 拥有语义决策权；Pi Core 拥有工具循环。** 合法工具由模型按任务选择、构造参数、消费结果、修正错误、换工具或总结部分结果。普通工具失败不等于 Agent Run 失败。MCP 的 `isError: true` 以及可安全处理的协议/网络/参数/权限拒绝须以带调用身份的真实失败结果反馈模型，保留可披露的具体错误及原始语义，不吞掉、伪造成成功或一律提升为 fatal。内部异常可以存在，但必须在正确执行边界转换。用户取消、预算耗尽、不可继续的 Runtime/会话故障可终止或暂停；副作用结果不确定不得盲目重试，撤权/失效绑定必须拒绝执行，其他合法工具仍可继续。
- **Mobile 是通用消费者，而非业务代理。** 保留标准 MCP 传输、协议结构校验、Mira ID/Host 认证、服务实例绑定、凭据及目录生命周期、同名工具的确定性路由/别名、三层渐进披露、本机工具接入、取消与运行状态呈现。不得按服务名、工具前缀或业务类别维护远程工具白名单、参数约束、结果字段、分页或专用执行器。协议适配与服务端治理必须区分；不为新服务增加 Mobile 业务代码，不魔改 MCP。
- **Pi Core 适配层按职责拆分（MOB-114）。** Mobile 保留既有 Provider、Gateway、预算/审批与会话事件适配；Pi 原生工具声明、Schema 校验、调度和完成事件作为运行依据。真正终止后不得再 dispatch 同批后续工具，普通失败仍可恢复。模块职责与实现见 [Pi Core 工程说明](engineering/pi-core-mobile-bridge.md#pi-adapter-responsibility-boundaries-mob-114)，不设行数 KPI、不改变审批策略。
- **Gateway 做减法。** 审计并收敛其实际必要职责，优先归还给 MCP Client、服务绑定、Pi Core 或独立通用安全边界；删除重复层、无消费者的旧实现及测试合同。不以换名、迁目录、新代理或新增 Planner/toolGuardNode/toolSelectNode 代替删除。是否能彻底去掉某一层由真实依赖和替代路径证据决定，不能为追求行数盲删。保留必要的 Remote Host 非工具权威以及本机真实工具所有权。
- **客户端数据安全与服务端工具治理是不同问题。** 用户授权读取不自动等于授权把敏感结果发给某个模型、其他服务或持久记忆。将已有邮件专用披露、接收方、历史及记忆保护迁移为通用、与可信服务/调用身份绑定的数据披露机制；不能以隐私为理由重写远程业务参数、静默丢字段或接管工具准入。服务声明/评级只能提供决策输入，不自行授予权限。既有 #337 的逐页/正文披露合同在明确批准替代方案之前仍然有效；不擅自放宽写/发/删除、外传、持久化或其他权限。任务级有界授权是否替换逐次授权、采用何种可信元数据和缺省策略仍须另行设计及裁决，本轮优先基础稳定性。

#### 2026-11-27 审计证据（Mobile/Who-You dev 静态核查，非修复结果）

| 位置（仓库内路径） | 已证实缺陷 / 风险 |
| --- | --- |
| [Mobile accountServiceRegistry.ts](../src/mcp/accountServiceRegistry.ts) | 按 `whoyou_` 前缀进入 mailPolicy；强制 whoami、按名称筛出两个工具、优先披露搜索、注入邮件角色与专用 executor。V1 实例目录通用化不等于执行链通用化；前缀还可能误匹配其他服务。普通 MCP 路径也将 `isError: true` 抛为 SERVICE_TOOL_REJECTED，丢失原始内容；文本化结果丢弃非文本块、在已有文本时不保留结构化结果，并裁剪。 |
| [Mobile whoYouMcpReadTools.ts](../src/mcp/whoYouMcpReadTools.ts) | 重复业务 Schema：字段白名单、长度、folder=inbox、limit 1–10（缺省 10）、include=text；参数错误抛 ToolGatewayError，实际 RPC 前即可终止。真实服务端允许合法但客户端拒绝的调用。 |
| [Mobile whoYouReadContract.ts](../src/whoYou/whoYouReadContract.ts) / [whoYouMailTools.ts](../src/tools/localTools/whoYouMailTools.ts) | 将合法 MCP 失败结果转异常；要求特定 structuredContent 及邮件字段；多次裁剪、重组。结果丢失服务端 coverage 等事实；假如页大小允许超过 10 而仍按原 cursor 裁剪，会跳过记录（当前输入上限会先拦截，此为整改时必须防止的潜在缺陷）。 |
| [Mobile localToolGatewayClient.ts](../src/tools/localToolGatewayClient.ts) | 通用本地 executor 保留邮件工具名特判及专用参数逻辑；当前动态路径优先使用 normalizeArguments，旧分支生产可达性尚需证明，不能当作已确认死代码。 |
| [Mobile toolGatewayClient.ts](../src/tools/toolGatewayClient.ts) / [agentToolPolicies.ts](../src/tools/agentToolPolicies.ts) / [localConversationExecution.ts](../src/runtime/localConversationExecution.ts) | 基础接口以 mail-search/mail-body 表示敏感结果，运行时按固定邮件工具名验证隐私角色，会话持久化和记忆也按固定名称判断。业务耦合扩散到基础类型与历史数据；别名及未来工具的保护覆盖必须验证。 |
| [Mobile mcpServiceToolGateway.ts](../src/tools/mcpServiceToolGateway.ts) / [piAgentLoop.ts](../src/runtime/piAgentLoop.ts) | MCP 错误被重新包装；普通 ToolGatewayError 记录 fatalError，finishTurn 终止；只有 RecoverableToolCallError 有明确非 fatal 路径，代码搜索中本机 web 是实际生产工具使用者。ToolCallResult 基础接口仅 content:string，无通用工具失败标记。披露/批次/调用预检失败也可能终止 run；须区分安全/协议必要阻断与可恢复调用失败。通用字节上限需显式传达截断且不破坏结构/分页；不能假装完整结果。 |
| [Mobile localAgentRunController.ts](../src/runtime/localAgentRunController.ts) / piAgentLoop.ts | 审批等待使用单 pending slot；executor 另持一次性待执行调用，两者职责不同，不直接判定错误。Run 的绝对 deadline 在等待人工批准时继续计时；连续审批、过期/旧审批、取消、批准后执行失败与部分结果保留需专项验证。 |
| [Who-You mail.ts](https://github.com/uichat-mira/who-you/blob/dev/src/mcp/mail.ts) / [server.ts](https://github.com/uichat-mira/who-you/blob/dev/src/mcp/server.ts) / [service-capabilities.ts](https://github.com/uichat-mira/who-you/blob/dev/src/mcp/service-capabilities.ts) | 服务端已注册并治理真实工具。search limit 1–50、默认 20；folder inbox/archive/trash/all；message include metadata/text/html、默认 metadata；实际账号归属、分页、覆盖、长度及业务权限均在服务端；失败返回 isError:true、具体错误 code/detail。可选语义 Resource 不替代真实工具与授权。Mobile 的重复契约和错误转换与这些事实冲突。 |

上述 Mobile 路径链接指向仓库内对应源码；审计主要证据来自 11-27 dev 源码（accountServiceRegistry blob `c9c7c223e1a2aa573a2aabcf1447d5988acdcea5`、piAgentLoop blob `9906713b824e3e3ca4c10858689d9d275ec95489`、mcpServiceToolGateway blob `89db1c44b6045c5ecd78b270d1ff27c60cafee90`；Who-You mail.ts blob `42031237a12d1d1dbb5e37e95365ea0ba45edab2`）。当前仍有必要的通用能力：多实例绑定与失效、冲突别名、路由、渐进披露、Local/Direct/Relay 接入。不得误删安全边界或将 Gateway 整体已可删除当成既定事实。

**真机证据（维护者 11-27 联调）**：普通邮件请求遇到“Mobile Agent 每次搜索仅允许返回最多 10 封邮件”；模型展示 limit=50 的计划，显式要求 10 封后可返回邮件摘要、识别分页，并至少部分读取正文。维护者报告为这 10 封信点击审批至少 10 次后 run 失败，界面出现通用发送失败文案。已证明真实邮件能力至少部分可达，但不能认定连续任务已通过。尚未捕获失败调用原始参数、确切错误码、计时、生产服务实时 Schema 或真机日志；最后一次中断原因未定位。不能把审批次数推定为具体超时或 ID bug。没有真实邮件内容进入本记录。

#### 整改顺序与验收方向（后续 Issue 持有具体施工合同）

1. **架构减法**：对以上已证实业务耦合和同类代码逐项删除或收敛，核实历史入口可达性；不要把专用代理搬到新 Adapter。先确定通用披露授权的等价安全边界，未获批准的权限扩张不做。
2. **机制修复**：保留原始 MCP 成功/失败语义、稳定 call ID 及可供模型修正的错误；验证错误经过发现/调用/审批后仍可回到 Pi Core，服务局部失效不能拖垮其他服务。预算、人工等待、部分成功、取消、失效与不确定副作用分开处理。诊断可定位真实失败，禁止隐式自动重试副作用。
3. **独立验收**：使用至少两个未知且独立授权的 MCP 服务（含同名工具、无语义 Resource 的标准服务）、真实 Pi Core 与 MCP 客户端/绑定路径，mock 仅外部模型/网络等必要边界。新增工具/修改 Schema 无需修改 Mobile；合法参数与结果保持服务端语义；非法参数返回模型后能修正；服务拒绝、网络故障、审批失败后合法工作可继续；分页不漏项，部分结果不假报成功。用足够预算的测试 run 验证至少 20 次连续工具调用、连续人工批准模拟及取消/撤权/账号切换，明确审批耗时与执行预算语义。安全负例需覆盖未授权外传、历史/记忆、旧凭据、跨实例路由及副作用不确定。真实 Android/iOS 与授权服务联调另记脱敏版本、计数、错误码和结果，不以 fixture 冒充真机。验收对象是通用 Runtime 的稳定性，不仅是狐邮能读信。

本节不新建工作项，不批准施工/合并/发布，不改变 #337 当前授权范围；与 #337、#386、#392 及后续实施合同冲突之处须按本次最新产品方向在授权施工时明确收口。

## 3. 源码证实的历史技术基线（不是当前实现或目标状态）

下列旧版本记录仅用于追溯演进，已被 D12 及 MOB-108–113 取代的约束（邮件本地白名单、10 封/正文限制、专用代理）不得作为当前施工依据。

截至 2026-11-23 静态核对的 Mobile dev：

- package.json 版本为 **0.4.0**；但版本号不能证明本页新架构已经交付，也不能代替已安装 APK/IPA 的运行证据。
- src/runtime/piAgentLoop.ts 已以 Pi Core 1.6 为本机 Local Provider 的正式编排路径，原 Loop 已退役；当前 Tool Gateway 提供本机+Who-You MCP+Desktop Remote Host 等来源。
- src/tools/localToolGatewayClient.ts 在 App 内直接注册 web、whoyou_mail_search、whoyou_mail_message_get 三个 Tool：`web(url)` 经平台原生有界 HTTP 传输读取公开网页，后两者经狐邮的 Streamable HTTP MCP Client。旧的 local_weather_current / Open-Meteo 路径已移除；实际能力与限制见 D5 和 [MOB-101 #388](https://github.com/uichat-mira/mira-mobile/issues/388)。
- src/tools/localAgentToolGateway.ts 的 Cloud Local Agent 起始工具包含本机工具和 mira_desktop_hosts；发现授权 Desktop 后通过 refreshedTools 替换模型工具集合。src/tools/remoteToolGatewayClient.ts、cloudToolHostClient.ts 通过既有 /remote/v1/tools 和远端 invocation/approval/cancel，而不是直接将 Desktop MCP Server 透传给手机。
- **MOB-100 / 语义工具链阻断移除（2026-11-24）**：src/tools/agentToolPolicies.ts 的 MailStage/邮件调用链限制和 src/runtime/piAgentLoop.ts 的结果驱动工具集缩减/跨能力披露阻断已删除。授权工具在前序结果后保持可见，邮件结果可用于后续合法调用参数；`sensitiveResult` 仅保留披露审批与接收方提示。身份/绑定/撤权/schema/审批/取消/预算仍按现有合同。**旧拦截已不在活动路径；自动化只证明源码行为，不代表 0.4.0 真机 T4。**
- **MOB-094 / PR #370 基座切片（2026-11-24）**：`src/tools/toolDisclosure.ts` / `toolGatewayClient.ts` 与 Pi Core 新增受信任的服务目录、可选语义能力、`mira_tools_disclose` 按需获取真实 Schema、运行中动态工具集及版本核对。已知有效工具可直接调用，无固定发现层数或回合；现有 Local Tool Gateway/Host 仍为协议中立基线。**该基座切片本身未实现 Who-You Resource 的真实 MCP 消费、Desktop 标准 MCP Server、Relay MCP 转发或 B3 多服务真机验收；Who-You 消费由下一条 MOB-096 切片另行补充。** 本项的真实交付与验收状态以 PR #370、Issue #369 和相应代码/运行证据为准，不能把代码合并等同于真机与跨服务完成。
- **MOB-096 / 首个 OPS-046 消费切片（2026-11-24）**：`src/mcp/mcpProtocolClient.ts` 提供通用 MCP `initialize`（后由 MOB-107 替换为 2026-07-28 `server/discover`）/ 分页 `tools/list` / 可选 `resources/*` / `tools/call`；`src/mcp/whoYouMcpService.ts` 复用既有 RFC 9728、短期 `whoyou.read` 凭证与身份校验，读取可选 `mira://service/who-you/capabilities` v1，并由 `src/mcp/mcpServiceCapabilities.ts` 投影为 MOB-094 服务/能力/Schema。**只暴露既有狐邮邮件披露审批覆盖的 `whoyou_mail_search` 与 `whoyou_mail_message_get`**；Resource 缺省、未知版本、跨服务或不一致映射降级为真实 `tools/list` 扁平目录；write/send/destructive 仍不可调用。真实 MCP 的两项许可只读 Tool 经每 run 专用一次性邮件审批后，交由已鉴权的 MCP Client 调用并裁剪为原 Mobile 不可信邮件结果；保留现有静态 UI Reader 路径。收件箱每次最多 10 封、纯文本正文的 Mobile 本地隐私限制显式拒绝超限参数；审批前后验证 Cloud 账号、同账号会话令牌及凭证有效期，不新增影子 Tool Registry。**当前证据为协议 fixture 与 Pi/Gateway 集成测试，不等于 OPS-046 已部署生产、真实账号 T4 或跨端联调完成。**
- **MOB-097 / 多服务绑定基线（2026-11-24）**：`src/mcp/mcpServiceBinding.ts` 将动态 MCP 来源收敛为可并存的独立服务 binding，每个 binding 自带稳定服务类型、授权/凭证校验、执行适配器、generation 与有界元数据复用；`LocalAgentToolGateway` 只做通用组合、确定性的工具名冲突拒绝、按工具/服务路由，并在单个 binding 丢失授权时隔离失败而不影响兄弟服务或本机普通聊天。`src/mcp/mcpServiceCapabilities.ts` 不再硬编码只读：能力分组由显式 `permittedAccess` 与 `permittedToolNames` 策略决定，允许真实非只读能力被分组但不会因此获得未许可 Tool。Desktop 的服务类型统一为 `mira-desktop`，Direct/Cloud 只改变内部实例与连接 generation；同模式重连、断线或账号变化会让既有 Desktop Tool 绑定失效。**验证使用两个独立 JSON-RPC MCP fixture 与真实 Pi Core/Gateway 路由；Desktop 标准 MCP Server、Relay MCP 传输和真实第三方 MCP 联调仍未交付，不能据此宣称跨端 MCP 已上线。**
- **MOB-098 / Desktop MCP 跨端接线（2026-11-24）**：在 Desktop dev 已交付受控 POST /mcp（AGT-071 / PR #498）与 Mobile 多服务 binding（MOB-097 / PR #380）的真实基线上，Mobile 当前活动 Desktop 现以统一服务类型 mira-desktop 接入标准 MCP：Direct 通过既有设备凭据向当前 Host 的 /mcp 发 JSON-RPC，Cloud 通过官方 Relay 向选定 Host 的 /mcp 转发；tools/list / tools/call 不再以 /remote/v1/tools / tool-invocations/stream 作为 Local Agent 主链。需要用户确认的调用仍复用既有 Remote V1 exact-call 审批/取消权威。Direct/Cloud 的 binding 按账号、Host 与 connection generation 隔离并短期复用元数据；同一 generation 可复用，切换/重配后强制失效。Who-You 与 Desktop 可同时进入同一 Pi Core 服务目录，任一服务失败不应拖垮另一服务或本机工具。旧 mobileToolGatewayClient 聚合入口已退役；底层 Remote V1 Tool adapter 暂保留作真机验收前的可回滚实现，不再由 Local Agent 生产入口引用。**当前证据包含协议/transport/联合 Gateway 测试与全仓自动化；真实 iPhone/Android + Desktop + 生产 Who-You 的 T4 仍需维护者真机验收，不能把自动测试写成真机完成。**
- **MOB-105 / 历史 V0 服务目录（已由下述 V1 替代）**：cloud-auth #198 已冻结服务注册 V0，注册到明确 Mira Account ID 即授权，Mobile 不再是每个服务一份业务工具清单。`src/mcp/accountServiceRegistry.ts` 以现有 device-bound Cloud Session 调用 `GET /v1/services` 与 `POST /v1/services/:serviceId/credential`，严格校验 serviceId/projectId/audience/https endpoint/协议/scope/revision/expiry 与服务 bearer claims；只向 Cloud Auth 发送 Cloud Session，只向目标服务发送对应 service bearer。目录按 `protocol.name=mcp` 与客户端支持版本筛选，未知协议不展示；descriptor + revision + bearer + expiry 作为同一授权绑定缓存，按账号/会话/设备/revocation/revision/endpoint 变化失效，409 时刷新一次目录，离线凭据自然过期，不宣称即时远端撤销。每个兼容注册独立成为标准 MCP binding，`tools/list` 与可选能力 Resource 仍按 MOB-094/096 的渐进披露消费，新增 Tool 首轮不注入。同名工具按服务身份确定性别名并映射回 canonical 调用；单服务故障隔离。A3 完成前保留狐邮旧入口并排除 `who-you`/`mira-desktop` 重复绑定；狐邮隐私/披露策略不泛化到其他服务。**验证使用两个独立 MCP 协议 fixture、一个不兼容协议 fixture、目录/凭证 issuer fixture 与真实 Pi Core/Gateway；不是生产注册、真实账号或真机 T4，A3 真实迁移后才能退休旧入口。**
- **MOB-109 / 云 MCP 执行链去业务化（2026-11-29）**：`accountServiceRegistry.ts` 的活动执行链不再按 `whoyou_` 前缀进入专用策略，不再调用 `whoyou_whoami` 探测身份，不再把工具列表裁成固定业务子集、改写参数（folder/limit/include/长度/默认值）或重组成邮件结果；模型原始参数直接进入标准 MCP `tools/call`，服务端文本、`structuredContent`、coverage、游标与非文本块保留，模型消费边界的单一 UTF-8 字节上限会显式返回不完整预览，不把截断 JSON 或游标伪装成完整结果。`whoYouMcpReadTools.ts`、`whoYouReadContract.ts`、`whoYouMailTools.ts`、`whoYouError.ts` 及其专用测试已删除；`localToolGatewayClient.ts` 的旧邮件名称特判已删除，披露审批默认展示未经改写的真实参数。`mcpServiceBinding.ts` 不再依赖 Who-You 错误类型。**剩余过渡边界（已由 MOB-113 移除）**：当时 `whoYouServicePolicy.ts` 保留既有只读准入与两项邮件结果的 `sensitiveResult` 分类，因为服务 `tools/list` 尚未按 scope 过滤且没有标准私密结果元数据；MOB-112 提供服务端合同后，MOB-113 已删除该文件并改为消费可信目录声明。证据为本轮类型检查、Lint 与相关 Jest；真机 T4 与真实服务联调仍未执行。
- **MOB-107 / MCP 2026-07-28 直接切换（2026-11-25）**：`src/mcp/mcpProtocolClient.ts` 只实现 MCP `2026-07-28` stateless 合同：每个请求在 `params._meta` 携带 protocolVersion/clientInfo/clientCapabilities，HTTP 同步 `MCP-Protocol-Version`、`Mcp-Method` 与必要 `Mcp-Name`，以可选 `server/discover` 获取 supportedVersions/capabilities/serverInfo；本客户端不再发送 `initialize` / `notifications/initialized`，不保留 2025-06-18 / 2025-11-25 常量、legacy negotiation、多版本 supported set 或失败降级开关。`tools/list` / `tools/call` / `resources/list` / `resources/read` 结果接受 `resultType=complete`（缺省按该版本前向兼容规则视为 complete），未知类型与 `input_required` 显式失败。`accountServiceRegistry.ts`、`whoYouMcpService.ts` 与 `desktopMcpService.ts` 的直接调用点改用 `discover()`，不改变目录/凭证/缓存/审批/执行权威。**证据为 2026-07-28 wire fixture、旧协议负向 fixture 与真实 Pi Core/Gateway 路由测试；Who-You/Desktop 真实 2026-07-28 跨仓联调与真机 T4 仍由 OPS-053/维护者最终验收。**
- **MOB-108 / 通用数据披露边界（2026-11-28）**：`ToolManifest.sensitiveResult` 从 `mail-search`/`mail-body` 枚举改为可信 `{ serviceId, toolName, kind }`；`src/tools/dataDisclosure.ts` 校验策略完整性、服务归属及重复占用，已声明的私密策略无审批执行器、身份或接收方不匹配时 fail-closed；未声明服务的可信分类仍待裁决，不宣称已解决。`LocalToolGatewayClient` 的逐次披露许可绑定 invocationId、callId、canonical tool、实际参数、接收方与 5 分钟有效期；MCP 别名只改变模型可见名称，不改 `dataDisclosure`；Pi Core 对已声明私密结果拒绝无审批的直接返回，并核对审批的服务、工具、调用、参数及接收方；执行器核对实际批准接收方与运行接收方一致。Pi Core 在 `tool-result` 事件携带该身份；`localConversationExecution`、请求上下文与本地持久化改按通用 `localSensitiveData` 标记保护，旧 `mailPrivate` 记录以只读迁移继续阻止再次外传，记忆整合只在无私有结果时进行。已删除 `agentToolPolicies.ts` 的 `requiredMailRole`/`validateMailManifests` 与基础接口的邮件角色类型。**剩余过渡依赖**：本卡交付时 Who-You 工具分类、`whoami` 校验、只读执行器与参数裁剪仍由 `whoYouMcpReadTools.ts`/`accountServiceRegistry.ts` 服务适配器拥有；MOB-109 已删除 `whoami`、参数/结果代理与专用执行器，MOB-113 已进一步删除 `whoYouServicePolicy.ts` 的只读准入和两项私密结果分类，改由 MOB-112 服务端合同与 Mira ID 目录 `toolGovernance` 收口。未声明服务不因此获得新权限。证据为类型检查、Lint 与 Jest；真机与真实服务 T4 未执行。
- **MOB-110 / Pi Core 工具失败恢复（2026-11-29）**：标准 MCP `isError:true` 不再被 `accountServiceRegistry.ts` 抛成 `SERVICE_TOOL_REJECTED`；完整结果（含 `content`、`structuredContent`、错误 code/detail）转成 `ToolCallResult.isError`，经真实 Header/Pi Core 工具链作为失败工具结果回到模型，模型可修参后继续。`piAgentLoop.ts` 将普通 `ToolGatewayError`（参数、服务拒绝、权限拒绝、不可用、可恢复协议/网络、单服务发现失败）转成带稳定 `errorCode` 的失败结果，只有用户取消、`TOOL_APPROVAL_UNCERTAIN`、`TOOL_EXECUTION_UNCERTAIN`、渠道/披露配置等不可继续故障才终止；Pi 自身的 Schema/未知工具预检失败也按失败结果回传。审批等待改为暂停执行预算并独立有界（5 分钟，不新增可配置预算），审批决定先发 `approval-resolved` 再执行，过期以 `approval-expired` 暂停；审批后明确执行错误回传失败结果，不伪造成功、不自动重放。维护者返工：MCP 执行请求可能已到达服务端时，网络中断、超时、服务不可用或无效响应不再被当作明确失败，返回 `TOOL_EXECUTION_UNCERTAIN`，停止同批后续调用与模型续轮，并提示先核对服务状态；不依据 advisory annotations 推断可安全重放。发现/明确拒绝等可安全处理的失败仍可恢复。**证据为本轮类型检查、Lint、相关 Jest 与 22 次连续调用 fixture；真机最后失败根因仍缺日志，不能据此宣称真机 T4 已解决。**

- **MOB-113 / 服务端授权与披露合同消费（2026-11-29）**：`accountServiceRegistry.ts` 已删除按 `who-you` serviceId、`whoyou_` 前缀或固定工具名的准入、参数与隐私分类；`whoYouServicePolicy.ts` 及其过渡测试/说明已删除。客户端只消费同一凭据的真实 MCP `tools/list`/Schema，以及 Mira ID 认证目录中的 `capabilities` 与 `toolGovernance.riskHints`：已批准的 `sensitive-data-read` 为真实工具附加 MOB-108 通用披露策略；未声明或未知分类的账号云服务结果使用 `unclassified-account-service-result` 复用同一逐次披露边界，不假定数据公开。`toolRef` 不存在于本次 `tools/list` 时不产生工具。能力分组与治理提示均不作为业务准入名单；普通标准 MCP（包括无语义 Resource）仍可调用，未知数据需要披露确认。只有真实工具列表与服务端明确声明的所需 scope 矛盾时，才报告该服务合同不一致，不以本地规则推断业务权限。服务端合同为 [狐邮 MOB-112 #122](https://github.com/uichat-mira/who-you/issues/122) 合入 `who-you@1e8f7c40607752113385e71be990d7e129aaa4dc` 的 [工具授权目录与私密结果声明](https://github.com/uichat-mira/who-you/blob/1e8f7c40607752113385e71be990d7e129aaa4dc/docs/engineering/tool-authorization-and-private-results.md)：`whoyou.read` 只暴露 11 个真实只读工具，`send/export/write/destructive` 需要既有 `whoyou.mail.write`，发信仍需草稿确认凭据。**剩余风险/未执行项**：狐邮服务端已通过生产部署 [46224411588](https://github.com/uichat-mira/who-you/actions/runs/46224411588)（prod `d9fd2bb`）；Mobile 本轮验证仅覆盖目录/声明消费与协议 fixture。未分类账号云服务会增加逐次披露确认；没有可验证 scope 声明的错误服务无法由客户端证明其业务授权正确，服务端仍须履责；真实 T4、跨仓部署联调与独立验收归 MOB-111 #421，不能据本轮自动化宣称已完成。

- Desktop dev 的 capability profiles（server/src/harness/profiles/resolver.ts）已把 workspace_lookup、workspace_edit、web、browser 等组织为语义能力；prepare-context、capability-view、progressive-resolution-state、tool-schema-disclosure 实现 compact metadata / on-demand schema / mid-run disclosure，默认披露预算为 8；**这些能力还没有完整作为 Mobile 服务声明接口输出**。
- Desktop server/src/services/remote-tool-gateway.service.ts 当前仍从 agent_intent Exposure 输出扁平可调用工具清单，带 Schema；不同于 Desktop 自身 Planner 的 progressive resolution。
- 截至 2026-11-23 的此轮基线核查，**没有宣称 Mobile 已实现三层披露、统一严选出口或 D9 邮件链新策略；也没有新的真机/成本基准测试**。11-24 Who-You 服务端声明合入 `dev` 是随后发生的独立事实，见 D11；不能倒填成 Mobile 已实现或 Desktop 已上线 MCP Server。

## 4. 外部研究与证据等级（2026-11-23 查证）

| 议题 | 证据与可得结论 | 边界 |
| --- | --- | --- |
| MCP 2026-07-28 核心规范 | 官方发布确认 server/discover、tools/list、tools/call、可缓存列表等基础；可作为协议适配基础。见 [MCP 官方发布说明](https://blog.modelcontextprotocol.io/posts/2026-07-28/)。 | MCP 的协议 capabilities（如支持 tools）**不是** Mira 的业务语义 Capability Profile；不能把 server/discover 当成三层能力目录。 |
| MCP Server instructions | MCP 支持服务提供用法说明，见 [官方 Server Instructions 文章](https://blog.modelcontextprotocol.io/posts/2025-11-03-using-server-instructions/)。 | 说明文本不能代替当前 Host/账号授权、就绪与真实 Schema。 |
| MCP Progressive Disclosure / Groups | [官方路线图](https://blog.modelcontextprotocol.io/posts/mcp-roadmap/) 将渐进式发现列为工作方向；[工作组](https://github.com/modelcontextprotocol/progressive-disclosure-wg) 研究扁平工具目录的分组问题；[Groups SEP PR #19](https://github.com/modelcontextprotocol/progressive-disclosure-wg/pull/19) 提议 groups/list、groups/get 及按组加载工具/资源等。 | **截至本次核查 PR #19 仍为 Open、工作组标记 Experimental；不是已发布的 MCP 核心协议。** 不能要求任意第三方 Server 已支持。 |
| 按需工具披露的真实价值 | [Anthropic Advanced Tool Use](https://www.anthropic.com/research/advanced-tool-use) 展示其 Tool Search 的模型上下文与准确率改进，也明确附带搜索调用的延迟成本。 | 这是 Anthropic 特定模型/样本与实现的证据，不是 Mira Mobile / DeepSeek / Pi Core 的现成收益。 |
| Groups 原型证据 | [PR #19 讨论](https://github.com/modelcontextprotocol/progressive-disclosure-wg/pull/19) 中有人报告 19 Tool、5 Group 原型，仅加载所需 Group 时 JSON Token 占扁平清单约 23%，全部加载反而稍大。 | 非代表性样本；不是 Mira 的 Context Token / 任务完成率实测。Group 展示不等于执行授权，不能代替 tools/call 检查。 |

**证据判断（研究与产品裁决分开）**：MCP Groups 仍是研究/实验方向，三层披露的性能收益还需 Mira 实测；这不妨碍维护者在 2026-11-24 **正式选择标准 MCP Tool 互操作 + 可选语义 Resource、Desktop/Who-You 均作为 MCP Server**。协议路线已裁决，不再把 Remote V1 专用工具协议 vs MCP 的 A/B/C 选择交给施工牛马。

## 5. 尚未决定的工程细节（协议路线已裁决，不由 Worker 重选）

1. **Desktop MCP Server 的最小宿主方式**：如何复用现有 Fastify Backend/Harness、现行 Mobile-safe Agent Exposure、Tool 名称与调用追踪；是否及如何经 Tailscale/官方 Relay 承载标准 Streamable HTTP、流式事件、重连/取消，同时保留 Remote V1 会话及设备管理。**不是重新选择是否用 MCP。**
2. **真实身份与授权映射**：MCP Resource/Tool 的认证如何绑定 Desktop Host、Cloud Account、Mobile device、有效 Grant/scopes 与 Desktop owner；撤权/Host 切换、访问 Token 缓存、端到端审批、错误隔离和 SSE 代理逐项验证。不得公开未经授权的本地 MCP 端口。
3. **语义 Resource 的通用契约与版本协商**：以 Who-You 已交付的 v1 Resource 为第一方样板，核对 Desktop Tool Core 的能力分组、稳定 ID、版本、Tool 引用、动态可用状态与 Schema 权威；无 Resource、未知版本、工具增删与缓存过期时按真实 `tools/list` 降级。
4. **第一层如何告知 Agent**：可以极简服务摘要、直接已知工具或按需探索；零/单/多 Host、云服务、离线/撤权、复合任务分别验证。**不规定任何固定发现路径、循环次数或每层一轮推理。**
5. **Desktop 现有侧边栏筛选的共享真相实现**：核实哪些是演示/验收可见、哪些构成移动端准入；剔除占位并连接 Harness Readiness/Policy，不能产生独立第二份人工 Tool 白名单。
6. **安全链的最小风险治理**：外部网页/邮件可成为后续合法工具链输入，但 Prompt Injection 不能提升权限；跨 Provider 敏感数据转移仍需当前授权和具体批准，协调 #337 数据披露合同。
7. **Pi Core 的真实 MCP 接线与性能**：运行中增量工具 Schema、已披露复用、Provider 动态 tool set 兼容、预算/上下文压缩和错误重试；比较真实任务完成率、Token、回合数及延迟，不把理论节省写成实测结论。

## 6. 后续验证原则：在已裁决 MCP 路线上证明真实产品价值

实施仍需 **低成本、可重复且不绕过真实执行权威** 的协议与任务对照验证，至少覆盖：

- 天气类自然语言任务：没有硬编码城市/API URL 的情况下，能选择正确服务、能力与联网工具并实际交付结果。
- Desktop 远程 Web / 文件任务：零/单/多 Host、已授权/未就绪/撤销，准确定位且不泄漏未准入工具；连贯调用后返回真实 Evidence。
- 狐邮搜索→阅读→在用户允许范围内整理/保存：允许合法连续调用；敏感数据披露仍有清楚的接收方/范围确认；网页/邮件内的冒用指令不能改变授权。
- Browser 多步工具调用：在选中服务/能力后继续完成下一步，不为每一步重复选择服务或强制重启任务。
- **量化而非凭感觉**：任务完成率、工具选择正确率、无效工具调用/误阻断、模型 Token、额外模型回合、首响应和任务总耗时、网络负担、权限错误。不同 Provider/Android/iOS 的结论必须对应实际测过的环境。

不能把通过静态测试写成真机完成；不能因工具发现成功就判断用户任务完成；不能靠模型编造远程工具信息、硬编码网络接口、放弃审批或给调用链无条件放权来制造演示成功。

## 7. 已知不一致与变更纪律

- **现状 vs D1–D5**：#354 已列出扫码旧 Relay fallback、连接入口、账号/退出状态、WebFetch 等实现偏差。本文不复制状态台账，按 #354 及后续独立实施卡执行。
- **现状 vs D6–D8/D11**：Desktop 现有 UI 筛选、Harness agent_intent 出口与 Mobile 扁平 Schema 尚未统一。既定目标现已改为 Desktop 受控 MCP Server + 可选能力 Resource；现有 Remote V1 Tool API 仍在运行，不能因本次文档裁决将其当作已经迁移或擅自删去。
- **现状 vs D9**：MOB-100 已按实施合同移除 MailStage 与结果驱动工具链阻断，保留 `sensitiveResult` 的披露审批、接收方提示和既有身份/授权/审批合同。合法连续调用现为活动实现；真实邮件与隐私验收仍由 #337，真机 T4 仍由维护者在代码审查合入后统一开展。
- **来源 vs 状态**：每次发现 Desktop、Who-You、MCP 上游规范变动，先检查相关分支/官方原文，再修订本页；Issue 负责实施合同、代码负责真实行为、外部研究不冒充已实现。
- **范围**：本次仅归档维护者裁决、研究和既有交付事实；不新增施工 Issue、不授权跨仓执行链重写、权限放宽、改 App 包或环境发布。既有施工仍按各 Issue 合同推进，协议方向冲突处须先回填归属 Issue。

---

**一句话产品定义：Mobile Pi Core 以通用 MCP Client 消费 Desktop、Who-You 及未来 MCP Server；第一方服务可选声明「环境（服务）→ 能力 → 工具」，Agent 自适应发现、按需披露 Schema 并连续调用。Desktop 保留自身 Harness/审批与必要 Remote V1 远程业务权威；协议方向已裁决，未交付部分必须以代码与运行证据验收。**

- **MOB-105 / MOB-107 联合候选（V1）**：仅使用 `/v1/application-services` 目录及实例级凭据，按 APP_ID + serviceId + resource 隔离绑定，退役狐邮静态发现与旧取票路径，但狐邮专用执行包装、业务规则及错误转换仍存在（11-27 审计见 D12）；保留邮件逐次授权及真实 MCP Schema；MCP 2026-07-28 标准参数镜像与 Direct/Relay Accept 转发已补齐。真实部署和设备验收仍待执行。详见 pi-core-mobile-bridge.md。
