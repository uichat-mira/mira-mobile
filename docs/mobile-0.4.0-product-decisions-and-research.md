# Mira Mobile 0.4.0 · 产品决策与能力架构研究唯一真相

> 状态：**产品决策基线（已确认项）+ 研究证据（非实施授权）**  
> 适用：Mira Mobile Local Provider / Pi Core 的工具发现、跨服务能力消费，以及与 Desktop / Who-You / MCP 的边界  
> 决策记录始于 2026-11-23；2026-11-29 整理方向与实现边界（不新增产品裁决）。
> **重要：0.4.0 是本轮讨论的版本基线，不表示本页目标架构已随 0.4.0-dev 发布。** 具体版本和执行现状仍以对应分支、源码、构建及真机证据为准。

## 1. 真相源与文档边界

本页是 **Mobile 0.4.0 相关跨服务能力消费的产品决策、研究结论、待决问题** 的唯一汇总入口；后续相同主题只在这里维护结论，不在多份随手文档重复定义协议或复制任务状态。

- **已运行事实**：以各仓库当前代码、配置和真实运行证据为准；Mobile 现状详见 [Pi Core 工程真相](engineering/pi-core-mobile-bridge.md)，Desktop 现状详见 [Desktop Tool 当前真相](https://github.com/uichat-mira/mira-desktop/blob/dev/docs/TOOL_CURRENT_TRUTH.md)。
- **具体施工范围、验收与结论**：以 GitHub Issue 为准，PR/CI 是证据。尤其 [MOB-090 #354](https://github.com/uichat-mira/mira-mobile/issues/354) 持有 D1–D4 及 D5 历史背景的完整原始决策合同；D5 最初由 [MOB-101 #388](https://github.com/uichat-mira/mira-mobile/issues/388) 裁决为唯一 `web(url)` 并取代旧 query 接口；2026-12-20 [MOB-132 #494](https://github.com/uichat-mira/mira-mobile/issues/494) 在该裁决上扩展出独立的只读本机 `web_search({query})`，`web(url)` 本身保持不变。[MOB-087 #342](https://github.com/uichat-mira/mira-mobile/issues/342)、[MOB-088 #343](https://github.com/uichat-mira/mira-mobile/issues/343) 持有既有 Host Gateway/选机合同。
- **本页的决策** 表示维护者已表明产品方向，**不代表代码已实现、批准新的跨仓协议、授权开卡/施工/合并/发布**。
- **本页的研究** 只说明已有证据能证明什么；外部协议提案、内部静态代码检查、工程推断、已验收功能必须分开。
- **示例实现不构成方向或额外合同。** Desktop、狐邮、本机工具、具体 Schema/Resource、Hook、文件结构及 fixture 是说明或验证机制的样例；不能要求其他服务复制其业务结构或实现路径。只有明确裁决的边界和所属协议/Issue 合同具有约束力。
- Mira Mobile 两条既有路径——Remote Host 与 Local Provider——继续独立；此处讨论的三层披露主要针对 **Local Provider 下的 Pi Core Agent 发现与消费工具**，不擅自改变 Remote Host 自有 Agent Run 的执行权威。

## 2. 已确认的 0.4.0 产品决策（2026-11-23 起；11-24 补充架构裁决）

### D1–D5：连接、身份、交互与本机 WebFetch

这五项由 [MOB-090 #354](https://github.com/uichat-mira/mira-mobile/issues/354) 持有完整用户行为、边界、回归与验收合同；本页只做可检索摘要，**不另立重复的施工合同**。

1. **D1：扫码/粘贴/配对深链只面向 Tailscale Direct。** Cloud Relay 经 Mira Cloud 身份与 Host 授权进入，不依赖扫码；2026-11-24 维护者进一步裁决：旧配对 Relay 自动回退及静态 token 路径全部退役，已保存的混合凭据仅保留 Direct，Relay-only 凭据需重新配对；官方 Cloud Relay 独立保留。
2. **D2：Tailscale Direct 与 Cloud Relay 的「活动 Desktop 远程连接」互斥**，另一入口可见但置灰，执行路由不得偷偷回退；**Cloud 账号登录与 Tailscale 直连不互斥**。左下角新建远程会话跟随当前活动连接：Direct 使用 paired Host，Cloud 使用 Cloud Host，无活动连接时先呈现连接选择，不隐式选源。#354 的消歧点已由 [MOB-095 #374](https://github.com/uichat-mira/mira-mobile/issues/374) 落定，活动模式/断开的权威行为见 [远程连接唯一真相源](remote-access/remote-connection-canonical-v1.md) 1.1。
3. **D3：侧边栏右下角为云账号身份入口**；登录后有可信头像时才显示头像，否则合适的账号占位；未登录明确提示，不能用传输连接状态冒充账号身份。
4. **D4：设置页底部是唯一的情境化退出操作位。** 活动 Tailscale 连接优先显示「退出登录（Tailscale）」：确认后只释放当前 Direct 连接并回到扫码入口，Mira ID 与云功能保持登录。无活动 Tailscale 但存在可信 Mira ID（含离线保留身份或活动 Cloud Relay）时显示「退出登录（Mira ID）」：确认后执行真实云账号退出并回到 Mira Cloud 账户页，Cloud Relay、狐邮、云工具/云设备和在途云请求立即失效。两种身份都不存在时不显示。云退出不抹除独立 Tailscale 配对、Local Provider 密钥或本地聊天历史，云账号详情仍保留独立退出能力。
5. **D5：手机本地 `web(url)` 替代专用天气工具，并由 MOB-132 扩展出只读 `web_search({query})`（2026-11-24 维护者裁决，见 [MOB-101 #388](https://github.com/uichat-mira/mira-mobile/issues/388)；2026-12-20 扩展见 [MOB-132 #494](https://github.com/uichat-mira/mira-mobile/issues/494)）。** `web(url)` 仍只接收必填 URL：可读取已知公开网页，也由模型自行构造普通搜索引擎结果页、目录页或站内搜索 URL，再沿返回链接继续读取；`web` 本身没有 query/search 模式、站点白名单或专用天气后门。独立的 `web_search({query})` 接收必填非空查询词，使用本机只读请求获取头条搜索结果并返回最多 5 条带不可信标记的结构化结果（标题、公开 HTTP(S) 直达链接、摘要、站点名），过滤 `sslocal://` 与非公开/非法 URL，失败以可恢复工具错误返回并可回退到 `web(url)`。两者都不依赖 Mira ID / 云登录 / 桌面在线 / 付费搜索 Key，不新增搜索 provider 设置页、Cookie 或服务端代理，只做公开 HTTP(S) 只读 GET，不登录、不提交表单、不执行页面脚本。网络安全、结果预算、取消与解析由本机实现承担；具体限制和平台实现见 [当前 web 实现](engineering/pi-core-mobile-bridge.md#local-weburl-current-built-in-implementation) 及所属代码/实施卡，不复制为其他工具的通用限制。由于本地新增同名 `web_search`，既有 Composite 本地优先合同会让它覆盖已配对 Desktop 的 `web_search`；本裁决不修改 Remote Host / Desktop 搜索链路或工具名冲突策略。

### D6：Desktop 远程能力的准入来源

- Mobile 只消费 **Desktop 现有「侧边栏 → 能力注册」所体现的筛选/严选范围**；Desktop 未纳入该范围的能力，不得仅因注册了 Tool 就进入 Mobile。
- 维护者明确：**不要新造第二套人工严选制度或 Mobile 侧白名单**。应尽可能复用 Desktop 辛苦形成的既有能力筛选与组织逻辑。
- 侧边栏展示不是实际注册全集，也不自动证明运行就绪或质量验收；Desktop 应复用其权威准入投影，排除占位并叠加真实注册、运行就绪、Agent Access、Host Grant/scopes 和实际审批。具体抽取方式属于 Desktop 实现，不由 Mobile 重建。

### D7：三层渐进式披露

维护者最终纠正并明确为 **环境（服务）→ 能力（Capability）→ 工具（Tool）**。**三级仅是机器可读的信息组织关系，不规定三次发现、固定轮数、固定探索顺序或每层一次模型调用。**

- **环境/服务**：例如手机本机、某个已授权 Desktop Host、狐邮云服务、后续第三方 MCP Server。说明环境身份、适用任务和能提供的能力概览；具体如何自动提示/按需发现是实现选择，不由层级定义固定流程。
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
- **2026-12-01 评级方向（MOB-122 / 123 / 124）**：Server 只声明标准 MCP ToolAnnotations，Mobile 按确定性规则评估基础副作用风险；信任与身份授权分别判断。MOB-122 仅交付注解消费与评级，设置及真实审批接线由后续卡负责，不改变 D12 现有披露许可或 Server/Host 审批权威。规则与样本见 [MCP 风险评级](engineering/mcp-tool-risk.md)。
- **残余风险（记录，不虚报解决）**：狐邮披露同意只覆盖将数据交给当前模型；后续调用若把该内容发往其他服务，仍须由目标服务现有 exact-call 审批/授权合同覆盖。Mobile 不新增载荷语义分类器；若某服务缺少参数级审批，该缺口由 #337 与该服务权威解决。
- 早期产品决策**不等于**无合同地删除邮件防护；MOB-100 通过删除语义阻断、保留明确审批/隐私合同并更新测试来落地，没有靠删测试或一键放开权限制造绿灯。

### D10：保留已有 Host 发现价值，不把其当成全部能力发现

- Host 发现用于确定真实授权的 Desktop 身份和执行路由，不能以全部服务发现取代它，也不能把它当成全部能力发现。不得猜选 Host、跨 Host 复用凭据或重放调用。
- 标准 MCP 工具消费复用既有身份、传输与执行链；不重建 Relay、Host 执行、审批或 Pi Runtime，不在没有真实替代证据时删除必要路径。
- 例如 `mira_desktop_hosts` 是已有实现入口，不是所有服务必备的发现工具。

### D11：统一 MCP Server 暴露模式（2026-11-24 维护者正式裁决）

**架构路线明确：Hybrid C 的统一 MCP 版本。Desktop 与 Who-You 都作为标准 MCP Server 暴露 Tool；Mobile 的 Pi Core 使用一套通用 MCP Client/可信 Tool Gateway 消费。** 不再以「Desktop 仅暴露 Remote V1 专有 Tool 目录，再由 Mobile 编写 Desktop 专用三级协议 Adapter」作为目标方案。这里的 Hybrid 是**MCP 工具互操作 + 可选语义能力声明 + 保留必要的 Remote V1 远程业务基础设施**，不是 Desktop 工具继续独占自定义 Remote V1 协议。

- **标准工具面**：第一方服务通过 MCP `tools/list`、`tools/call` 暴露真实 Tool 和 Schema，可选以只读 `resources/list`、`resources/read` 发布服务 → 业务能力 → Tool 的稳定关系与说明。协议层 MCP `capabilities` 不等于业务 Capability；**不依赖实验性的 MCP Groups**。没有语义 Resource 的标准第三方服务仍可被通用消费，但不能伪造分组。
- **Desktop MCP Server 是受控协议出口，不是第二套执行引擎**：从 Desktop 已有 Tool Core/Harness、Runtime Readiness、Capability View 和既定对 Mobile 的准入筛选投影真实可用 Tool；MCP `tools/call` 必须回到现有 Gateway → Normalize/Policy/Approval/Harness（或等价的既有受控执行链），不得新建影子 Registry、独立 allowlist 或绕过 Host Grant/账号归属/具体操作审批。Desktop 自己的 Agent 内部使用现有机制，不强迫所有本地调用绕远端 MCP。
- **Remote V1 保留非工具职责**：Cloud 设备发现、登录阶段 Host Grant、设备身份和权限、官方 Relay/Tailscale 传输、Thread/Message/Agent Run、审批恢复与 Artifact 仍由既有权威承载；**MCP 统一的是 Tool 协议面，不代表 Remote V1 的这些业务 API 已经可删除或已被 MCP 替代**。Desktop MCP 经 Direct/Relay 到 Mobile 的真实认证、路由、Streamable HTTP/SSE 转发和撤销时效需单独验证，不能把 Relay 票据当成 Tool 执行授权，也不能假定现有 Relay 已透明支持 MCP 流式传输。
- **Mobile 职责**：保留 Local Provider 和 Host-owned Run 两种不同执行所有权；Mobile 的 Pi Core 适配与 MCP 客户端只承担通用标准 MCP 消费及可选能力 Resource 的解析、可信路由、渐进式模型 Schema 披露和缓存失效，不按 Desktop/狐邮名字硬编码工具组。**服务层级不构成三轮状态机**；对已知有效 Tool 可以直接执行，但每次真实执行仍需服务端重新判断权限、当前就绪与必要审批。
- **实现与证据**：以 [当前工程说明](engineering/pi-core-mobile-bridge.md)、Desktop/服务端代码及各自 Issue 为准。Who-You OPS-046 是可选语义 Resource 的样例，不是其他 MCP Server 必须复制的业务分组；Desktop AGT-071 是受控 MCP 出口样例，不新增第二套工具标准。
- **应用品牌展示（MOB-116）**：Mira ID 授权目录的 `appName` / 可选 `appIconUrl` 是应用级展示元信息。Mobile 按 APP_ID 聚合，不以 serviceId 或品牌名猜应用身份；远程图标仅经匿名、限时、限大小、禁止重定向的 HTTPS 读取后作为本地 data URI 交给 UI，失败使用通用首字符占位。品牌图标缓存不参与 service/grant/manifestRevision binding，图标变化不能改变工具权限或执行路径。

### D12：工具治理归服务提供者，Mobile 运行时去业务化（2026-11-27 维护者裁决）

**决策状态：已确认产品与架构方向。** 实现与验收证据见 [当前工程说明](engineering/pi-core-mobile-bridge.md) 及 [MOB-111](https://github.com/uichat-mira/mira-mobile/issues/421)、[MOB-114](https://github.com/uichat-mira/mira-mobile/issues/428)、[MOB-115](https://github.com/uichat-mira/mira-mobile/issues/430)。 本轮真机联调触发的是基础机制审计，不是狐邮专项 UX 优化。D12 是 D8/D9/D11 的收敛与纠偏；早期为首个邮件只读切片引入的客户端专用规则是历史实现，不再作为通用 Agent 架构目标。

#### 职责边界与决定

- **工具提供者治理工具。** Who-You、Desktop 及未来 MCP Server 拥有工具注册、可用/开放范围、真实 Schema、业务参数与默认值、业务权限、执行限制、分页、截断、结果和业务错误的权威。服务端必须执行实际授权及账号隔离；客户端不能伪造授权或替它实现业务逻辑。
- **Model 拥有语义决策权；Pi Core 拥有工具循环。** 合法工具由模型按任务选择、构造参数、消费结果、修正错误、换工具或总结部分结果。普通工具失败不等于 Agent Run 失败。MCP 的 `isError: true` 以及可安全处理的协议/网络/参数/权限拒绝须以带调用身份的真实失败结果反馈模型，保留可披露的具体错误及原始语义，不吞掉、伪造成成功或一律提升为 fatal。内部异常可以存在，但必须在正确执行边界转换。用户取消、预算耗尽、不可继续的 Runtime/会话故障可终止或暂停；副作用结果不确定不得盲目重试，撤权/失效绑定必须拒绝执行，其他合法工具仍可继续。
- **Mobile 是通用消费者，而非业务代理。** 保留标准 MCP 传输、协议结构校验、Mira ID/Host 认证、服务实例绑定、凭据及目录生命周期、同名工具的确定性路由/别名、三层渐进披露、本机工具接入、取消与运行状态呈现。不得按服务名、工具前缀或业务类别维护远程工具白名单、参数约束、结果字段、分页或专用执行器。协议适配与服务端治理必须区分；不为新服务增加 Mobile 业务代码，不魔改 MCP。
- **Pi Core 适配层保持单一职责。** Mobile 保留既有 Provider、Gateway、预算/审批与会话事件适配；Pi 原生工具声明、Schema 校验、调度和完成事件作为运行依据。真正终止后不得再 dispatch 同批后续工具，普通失败仍可恢复。模块职责与实现见 [Pi Core 工程说明](engineering/pi-core-mobile-bridge.md#pi-adapter-responsibility-boundaries-mob-114)，不设行数 KPI、不改变审批策略。
- **Gateway 做减法。** 审计并收敛其实际必要职责，优先归还给 MCP Client、服务绑定、Pi Core 或独立通用安全边界；删除重复层、无消费者的旧实现及测试合同。不以换名、迁目录、新代理或新增 Planner/toolGuardNode/toolSelectNode 代替删除。是否能彻底去掉某一层由真实依赖和替代路径证据决定，不能为追求行数盲删。保留必要的 Remote Host 非工具权威以及本机真实工具所有权。
- **客户端数据安全与服务端工具治理是不同问题。** 用户授权读取不自动等于授权把敏感结果发给某个模型、其他服务或持久记忆。将已有邮件专用披露、接收方、历史及记忆保护迁移为通用、与可信服务/调用身份绑定的数据披露机制；不能以隐私为理由重写远程业务参数、静默丢字段或接管工具准入。服务声明/评级只能提供决策输入，不自行授予权限。既有 #337 的逐页/正文披露合同在明确批准替代方案之前仍然有效；不擅自放宽写/发/删除、外传、持久化或其他权限。任务级有界授权是否替换逐次授权、采用何种可信元数据和缺省策略仍须另行设计及裁决，本轮优先基础稳定性。

#### 2026-11-27 历史问题与证据

旧代码的邮件专用规则、重复校验和失败语义审计见 [固定版本审计记录](https://github.com/uichat-mira/mira-mobile/blob/6ab3427abf7238853cd84cfc75aecf4c2f512147/docs/mobile-0.4.0-product-decisions-and-research.md)。原始源码路径及当时的行数、工具上限仅是历史证据，不再作为当前实现要求。

**真机证据（维护者 11-27 联调）**：普通邮件请求遇到“Mobile Agent 每次搜索仅允许返回最多 10 封邮件”；模型展示 limit=50 的计划，显式要求 10 封后可返回邮件摘要、识别分页，并至少部分读取正文。维护者报告为这 10 封信点击审批至少 10 次后 run 失败，界面出现通用发送失败文案。已证明真实邮件能力至少部分可达，但不能认定连续任务已通过。尚未捕获失败调用原始参数、确切错误码、计时、生产服务实时 Schema 或真机日志；最后一次中断原因未定位。不能把审批次数推定为具体超时或 ID bug。没有真实邮件内容进入本记录。

#### 整改顺序与验收方向（后续 Issue 持有具体施工合同）

1. **架构减法**：对以上已证实业务耦合和同类代码逐项删除或收敛，核实历史入口可达性；不要把专用代理搬到新 Adapter。先确定通用披露授权的等价安全边界，未获批准的权限扩张不做。
2. **机制修复**：保留原始 MCP 成功/失败语义、稳定 call ID 及可供模型修正的错误；验证错误经过发现/调用/审批后仍可回到 Pi Core，服务局部失效不能拖垮其他服务。预算、人工等待、部分成功、取消、失效与不确定副作用分开处理。诊断可定位真实失败，禁止隐式自动重试副作用。
3. **独立验收**：使用至少两个未知且独立授权的 MCP 服务（含同名工具、无语义 Resource 的标准服务）、真实 Pi Core 与 MCP 客户端/绑定路径，mock 仅外部模型/网络等必要边界。新增工具/修改 Schema 无需修改 Mobile；合法参数与结果保持服务端语义；非法参数返回模型后能修正；服务拒绝、网络故障、审批失败后合法工作可继续；分页不漏项，部分结果不假报成功。用足够预算的测试 run 验证至少 20 次连续工具调用、连续人工批准模拟及取消/撤权/账号切换，明确审批耗时与执行预算语义。安全负例需覆盖未授权外传、历史/记忆、旧凭据、跨实例路由及副作用不确定。真实 Android/iOS 与授权服务联调另记脱敏版本、计数、错误码和结果，不以 fixture 冒充真机。验收对象是通用 Runtime 的稳定性，不仅是狐邮能读信。

本节不新建工作项，不批准施工/合并/发布，不改变 #337 当前授权范围；与 #337、#386、#392 及后续实施合同冲突之处须按本次最新产品方向在授权施工时明确收口。

### D13：首屏去阻塞与按需初始化（2026-12-01 维护者裁决）

**目标**：本地体验不依赖外部网络可用性。冷启动首屏可操作，不用 Loading 动画代替消除阻塞。施工及验收合同见 [MOB-118](https://github.com/uichat-mira/mira-mobile/issues/447)、[MOB-119](https://github.com/uichat-mira/mira-mobile/issues/448)，同一候选真实体验以 [MOB-117](https://github.com/uichat-mira/mira-mobile/issues/446) 为准。

- **首屏必要**：UI 壳、导航、安全默认主题及本地设置/会话意图。保留应用模块加载前的本地文字缩放读取（静态 StyleSheet 依赖它），不新增网络门槛。主题可在首屏后恢复，迟到设置不能覆盖用户新操作。
- **首屏后异步**：Mira ID 身份恢复、现有连接恢复生命周期和版本检查各自独立完成，不作为导航挂载条件；更新检查有明确超时（当前选择 10 秒，包含响应体读取），失败可重试，不报告虚假的「已是最新」。首次导航 ready 后给 UI 一次渲染机会再启动背景任务；不把调度机会当作实际像素耗时证据。
- **能力触达按需**：保存的 Desktop 连接意图不等于实际连接。Cloud Relay、Tailscale 及其远程列表，MCP 服务发现、插件物料、Pi Core 资源与拾言等按触达初始化；明确选择恢复远程会话也是触达。保留既有身份验证、代际防护、取消、并发去重及已使用连接的必要恢复。MOB-118 只拆除首屏等待。MOB-119 将已保存连接意图恢复与本轮远程需求分开：仅恢复意图不发起 Relay/Tailscale 探测；显式连接、远程列表、远程会话及 Desktop MCP 发现标记当前代际的需求，前后台/网络恢复只处理已经触达的连接。默认「全部任务」先读本地，保留加载远程的明确入口；触达后独立发布本地和选定远端结果，权限探测不挡列表。连接代际切换立即失效远程行与删除能力；旧结果不得覆盖新视图。账号身份恢复与独立已绑定 Push 注册维持原合同。
- **导航意图**：SessionList 始终为根，本地有效上次会话可独立恢复；现有 Direct 远程会话验证独立于首屏，确认删除才丢弃，暂不可达保留恢复意图；迟到结果不得抢占用户已触达的页面或深链接，也不得跨连接代际恢复。此处不扩展旧版仅支持 Direct 的远程自动恢复范围。
- **证据**：同一设备、相同构建类型和会话/网络条件，分别记录进程启动→JS 模块加载→导航 ready→首屏可操作，以及连接/更新/远程列表请求时序；正常网络、可控弱网、离线均覆盖，记录实际 SHA、版本、设备、重复样本及原始录屏/日志（脱敏）。静态导入代价先测量再决定是否改模块装载；未测不得声称缩短多少秒。Jest 可证明挂起请求不阻断导航提交，但不能证明真实首屏耗时或原生渲染。


## 3. 历史实现与样例（非当前约束）

早期 0.4.0 静态基线、按 MOB 卡追加的施工过程、V0 目录、邮件专用适配及后续纠偏完整保存在 [本页整理前固定版本](https://github.com/uichat-mira/mira-mobile/blob/6ab3427abf7238853cd84cfc75aecf4c2f512147/docs/mobile-0.4.0-product-decisions-and-research.md)。不再维护第二份实现流水账。当前实现见 [Pi Core 工程说明](engineering/pi-core-mobile-bridge.md)；旧记录不能反向要求恢复已退役的接口、工具限制、文件或调用顺序。

## 4. 外部研究与证据等级（2026-11-23 查证）

| 议题 | 证据与可得结论 | 边界 |
| --- | --- | --- |
| MCP 2026-07-28 核心规范 | 官方发布确认 server/discover、tools/list、tools/call、可缓存列表等基础；可作为协议适配基础。见 [MCP 官方发布说明](https://blog.modelcontextprotocol.io/posts/2026-07-28/)。 | MCP 的协议 capabilities（如支持 tools）**不是** Mira 的业务语义 Capability Profile；不能把 server/discover 当成三层能力目录。 |
| MCP Server instructions | MCP 支持服务提供用法说明，见 [官方 Server Instructions 文章](https://blog.modelcontextprotocol.io/posts/2025-11-03-using-server-instructions/)。 | 说明文本不能代替当前 Host/账号授权、就绪与真实 Schema。 |
| MCP Progressive Disclosure / Groups | [官方路线图](https://blog.modelcontextprotocol.io/posts/mcp-roadmap/) 将渐进式发现列为工作方向；[工作组](https://github.com/modelcontextprotocol/progressive-disclosure-wg) 研究扁平工具目录的分组问题；[Groups SEP PR #19](https://github.com/modelcontextprotocol/progressive-disclosure-wg/pull/19) 提议 groups/list、groups/get 及按组加载工具/资源等。 | **截至本次核查 PR #19 仍为 Open、工作组标记 Experimental；不是已发布的 MCP 核心协议。** 不能要求任意第三方 Server 已支持。 |
| 按需工具披露的真实价值 | [Anthropic Advanced Tool Use](https://www.anthropic.com/research/advanced-tool-use) 展示其 Tool Search 的模型上下文与准确率改进，也明确附带搜索调用的延迟成本。 | 这是 Anthropic 特定模型/样本与实现的证据，不是 Mira Mobile / DeepSeek / Pi Core 的现成收益。 |
| Groups 原型证据 | [PR #19 讨论](https://github.com/modelcontextprotocol/progressive-disclosure-wg/pull/19) 中有人报告 19 Tool、5 Group 原型，仅加载所需 Group 时 JSON Token 占扁平清单约 23%，全部加载反而稍大。 | 非代表性样本；不是 Mira 的 Context Token / 任务完成率实测。Group 展示不等于执行授权，不能代替 tools/call 检查。 |

**证据判断（研究与产品裁决分开）**：MCP Groups 仍是研究/实验方向，三层披露的性能收益还需 Mira 实测；这不妨碍维护者在 2026-11-24 **正式选择标准 MCP Tool 互操作 + 可选语义 Resource、Desktop/Who-You 均作为 MCP Server**。协议路线已裁决，不再把 Remote V1 专用工具协议 vs MCP 的 A/B/C 选择交给施工牛马。

## 5. 开放的实现选择与验证问题

不重新选择已裁决的 MCP 路线。服务如何复用自己的执行基础设施、如何组织可选语义 Resource、客户端如何以最少上下文披露服务、如何在真实 Provider/设备上平衡延迟、Token 与任务完成率，属于实施与实测问题。已存在的实现可作为样例；更小的等价实现应按任务合同和证据评估。

数据披露的未来评级与审批粒度仍是独立产品决策，本文不批准修改当前审批策略。真实跨端授权/撤销、连续调用、隐私、Provider 与性能验证仍由对应 Issue 持有；本页不维护其状态镜像。

## 6. 后续验证原则：在已裁决 MCP 路线上证明真实产品价值

实施仍需 **低成本、可重复且不绕过真实执行权威** 的协议与任务对照验证。以下是产品价值的验证样例；具体必测集合由对应 Issue 决定，不是所有新服务都须提供这些工具：

- 天气类自然语言任务：没有硬编码城市/API URL 的情况下，能选择正确服务、能力与联网工具并实际交付结果。
- Desktop 远程 Web / 文件任务：零/单/多 Host、已授权/未就绪/撤销，准确定位且不泄漏未准入工具；连贯调用后返回真实 Evidence。
- 狐邮搜索→阅读→在用户允许范围内整理/保存：允许合法连续调用；敏感数据披露仍有清楚的接收方/范围确认；网页/邮件内的冒用指令不能改变授权。
- Browser 多步工具调用：在选中服务/能力后继续完成下一步，不为每一步重复选择服务或强制重启任务。
- **量化而非凭感觉**：任务完成率、工具选择正确率、无效工具调用/误阻断、模型 Token、额外模型回合、首响应和任务总耗时、网络负担、权限错误。不同 Provider/Android/iOS 的结论必须对应实际测过的环境。

不能把通过静态测试写成真机完成；不能因工具发现成功就判断用户任务完成；不能靠模型编造远程工具信息、硬编码网络接口、放弃审批或给调用链无条件放权来制造演示成功。

## 7. 变更纪律

产品方向、真实实现、示例和验收证据各自有归属；发现不一致先查代码、所属协议及当前 Issue，不以早期示例定义新限制，也不以未验收实现倒推产品方向。修改方向需要维护者裁决；当前实现和示例可以按授权演进。本文不授权开卡、改权限、合并、验收或发布。历史决策与研究证据保留在固定版本，不复制为第二任务台账。
