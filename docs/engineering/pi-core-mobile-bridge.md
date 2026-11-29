# Mobile Local Agent: Pi Core 1.6

> **文档边界（2026-11-24）**：本文仅描述当前 Pi Core 和 Tool Gateway 的已实现行为及验收边界。0.4.0 以后确认的三层渐进式披露、Desktop 能力严选、跨工具合法调用等**目标产品决策与外部研究**统一见 [Mobile 0.4.0 产品决策与研究唯一真相](../mobile-0.4.0-product-decisions-and-research.md)。MOB-100 已移除邮件结果驱动的工具链阻断；模型拥有语义决策权，授权工具不会因前序结果被禁用。邮件披露同意、审批、身份/授权与协议校验仍按现有合同保留。

## Current implementation

Pi Core is the sole orchestration loop for the Mobile **Local Provider** path.
The Mobile entry point src/runtime/piAgentLoop.ts adapts the real
@earendil-works/pi-agent-core@1.6.0 Agent, routing model requests through Mira's
existing LocalProviderExecutor. src/runtime/localAgentRunController.ts retains
run tokens, cancellation and approval UI lifecycle. ConversationRuntime owns
message persistence.

The old MobileAgentLoop and development-only engine selection were removed.
Remote Host sessions continue to use their own Host-authoritative runtime:
Pi Core is not a Mobile copy of the Desktop Harness. Pi does not receive
Host tool credentials, Cloud Auth secrets or Local Provider keys.

### Pi adapter responsibility boundaries (MOB-114)

The existing entry point assembles one real Pi Agent, its hooks and the
Mobile-specific run outcome. Each module under src/runtime/ is separately
reviewable:

| Module | Responsibility |
| --- | --- |
| piAgentProviderBridge.ts | Existing Local Provider IO and OpenAI/Pi message and stream translation; tool declarations replay Pi's native transcript |
| piAgentToolCatalog.ts | Projection of Gateway-owned catalog, disclosure and trusted refresh; no execution authorization |
| piAgentApproval.ts | Existing exact-call and recipient-bound approval exchange |
| piAgentBudget.ts | Execution strength context and clocks; disposed clocks cannot rearm |
| piAgentErrors.ts | Generic failure classification at the Gateway/Pi boundary |
| piAgentEvents.ts | Native Pi EventStream and translation into Mira RuntimeEvent |
| piAgentLoop.ts | Tool execution adapter, Pi hooks and Mobile run termination; no competing scheduling loop |

Pi's native tool lookup and Schema validation replace the former local
validateToolCall policy. The sole global sequential setting controls execution.
prepareNextTurnWithContext projects the current catalog into Pi before native
tool declaration deltas are computed; the final summary has no executable tools
or advertised schemas. The Provider bridge consumes getCurrentTools from the
native transcript (including replay order), not a separate manifest closure.
Ordinary executed errors carry their stable code in Pi result details; only
beforeToolCall batch rejection codes need a small call-ID bridge because that
upstream hook accepts a reason, not result details. The Mobile event stream
closes on actual Agent.continue() settlement, not early agent_end.
The adapter checks terminal run state before subsequent dispatch because
finishTurn runs only after the batch. Skipped siblings are not shown as running,
and previously completed results remain. No new approval policy, authorization
or budget values were introduced.

MOB-115 extends the existing Run clock to initial tool discovery. The stream
owns discovery and cleanup; a consumer must iterate the returned stream to
start discovery and receive setup failures. A pre-cancelled/suspended run
does not discover or invoke a model. Discovery consumes the same execution
budget, and its cancellation is propagated through the gateway, independent
MCP bindings and Cloud Host directory requests. Late discovery results from a
cancelled run do not enter Pi. Existing service-level discovery timeouts and
independent degradation remain distinct from a caller-cancelled Run.

For each model round Pi's AbortSignal reaches LocalProviderExecutor and the
OpenAiStandardClient's existing request-scoped controller/XHR. Returning the
provider iterator cancels only its own still-active request. Late setup results
are closed and never enter Pi; stale request cleanup cannot cancel the next
request or overwrite its Responses continuation. The provider's own request
timeout remains distinct from the overall Agent deadline.

Chat Completions accepts a recognized finish_reason or an explicit [DONE]
sentinel for text-only compatibility. EOF alone is not a successful finish,
and [DONE] without tool_calls confirmation never authorizes a pending call.
Responses requires its explicit terminal response event. Incomplete/filtered
output remains non-successful (Pi length); invalid or unknown Chat finish
reasons and missing terminals are protocol errors. Pi buffers tool calls
until confirmed completion, and does not dispatch partial calls. Already
received text is delivered before transport errors; failed streams retain the
existing rule against persisting a partial assistant reply as normal history.
Only explicit stop is eligible for successful-turn Memory consolidation.

MOB-115 catalog refresh validates ownership, sensitive-result policies and
disclosure availability before atomically replacing manifests, service
descriptors, revision and derived service context. Pi's next round uses the
same committed snapshot for tool declarations and its model-facing service
context (never an accumulated historical system message). Late disclosure
from a replaced snapshot is rejected. Result privacy identity comes from
the executing round, not a replacement catalog. Gateway authority and
existing approval policy remain unchanged.

## Execution strength

The sole Local Provider execution-strength table lives in
`src/settings/agentExecutionStrength.ts`. General settings only select a
strength; numeric rounds/minutes stay internal and are not user-editable.

| Strength | Tool-round cap | Time cap | Role |
| --- | --- | --- | --- |
| 纯对话 (plain) | 0 | ordinary model request timeout | no tool schema |
| 轻量 (light) | 8 | 5 min | short tasks |
| 标准 (standard) | 24 | 15 min | default |
| 增强 (enhanced) | 64 | 40 min | more tool steps |
| 深度 (deep) | 192 | 120 min | long chains |

- A new thread inherits the global strength. A thread may persist an override
  or reset to inheritance through `LocalSessionRepository` /
  `LocalProviderRuntime` (`getAgentStrengthOverride`, `setAgentStrength`,
  `resetAgentStrength`, `getEffectiveAgentStrength`).
- The effective strength is snapshotted once at run start. A global change
  affects only inherited threads' later runs; a running turn is unchanged.
- Plain chat calls the ordinary model path without tools. Every other strength
  uses the same Pi Core loop; there is no second active switch and no hidden
  64-round ceiling.
- Pi receives trusted per-request facts: strength, remaining tool rounds and
  remaining time. These facts are separate from model reasoning effort; the
  model cannot raise the budget.
- A model turn with multiple tools consumes one tool round. Statistics must keep
  tool rounds and tool-call counts distinct and may reuse existing run events.
- When the round cap is reached with time remaining, Pi makes one final
  tool-less model request to summarize completed work and remaining items. A
  final request that still asks for tools, or a hard timeout, is not reported
  as a completed turn.
- This is **not** a cost, Token, or thinking budget. The overall timeout
  excludes bounded human approval waiting time; the existing approval wait has
  its own fixed five-minute limit.

### Migration from the removed free-form budget

- Existing thread records with `agentEnabled: false` migrate to `plain`;
  `agentEnabled: true` migrates to inheritance on the non-plain default.
- Legacy General `agentBudget` values are bounded by the old 1–64 / 1–120
  contract and mapped deterministically to the closest non-plain strength
  (relative round + time distance; ties prefer the lower strength). Missing,
  default or malformed history maps to `standard`.
- New writes persist `agentExecutionStrength` and thread `agentStrength`; the
  legacy `agentBudget` / `agentEnabled` fields are read only for migration.

These bounds are execution guards, not measurements of actual model spend, and
the numbers need calibration against real tasks. There is no independent or
hidden second budget in Pi.

## Tool and provider boundaries

- The Local Provider's wire protocol, API key, stream and cancellation remain
  owned by LocalProviderExecutor.
- Tool Gateway discovery, Host selection, approval and result authority remain
  with the existing gateway; Pi executes authorized calls only.
- Bad Provider streams and missing Tool Gateway scopes surface as failures.
  An unavailable channel can degrade to plain-model output with a visible
  notice; requested unavailable tools fail rather than claiming success.
- Pi validates tool existence and argument Schema. Mobile retains only the
  catalog-changing discovery/disclosure batch timing constraint, because these
  calls replace the run's tool set. This is not semantic intent inference.
- Sensitive and unclassified account-service results carry the generic trusted
  disclosure identity; existing exact-call recipient approval remains intact.
  The marker never narrows tools. Follow-up calls retain their service contract.
- Cloud Desktop discovery refreshes the validated manifest set dynamically.
  Multiple real Hosts produce a deterministic user choice based on directory
  data, never an invented or silently chosen Host.
- Discovery may include a trusted service catalog with optional capability
  descriptors. Pi can call `mira_tools_disclose` to load real schemas from that
  catalog in the same run, or call an already available tool directly. There is
  no fixed three-step discovery count. The gateway still owns every schema and
  rechecks authority/approval on actual calls; plain tool result text cannot add
  tools. This is the protocol-neutral Mobile foundation; the MOB-096 section
  below adds the first real OPS-046 consumer.
- An uncertain Host approval resolution is an error, not ordinary cancellation.
- Tool result size bounds, app suspension, run cancellation and execution
  deadlines are enforced by Pi just as before.

### Conversation model switching (MOB-103)

- The composer's selectable list is exactly the user's existing
  `ProviderConfigStore` entries. Each Local Provider configuration already binds
  one model; no model marketplace, discovery, or parallel model-selection store
  is introduced.
- Selecting another entry persists on the session's existing `providerId`.
  History, session id, title, Agent mode, execution strength and other threads
  are unchanged, and no credential is copied. Restarting re-reads the same
  selection.
- Ownership follows the selection because `providerId` remains the single
  authority: deleting the newly selected Provider cascades the conversation,
  while deleting the previously selected Provider no longer does.
- The next ordinary chat or Pi Core send re-resolves endpoint, model and
  credential from the selected configuration at send time. An active or prepared
  run is never re-identified; selection is refused until it finishes.
- Missing configuration, a review-required legacy configuration and a missing
  credential surface as `LocalProviderModelSelectionError` reasons. The runtime
  never silently falls back to another Provider.

### Conversation composer (MOB-104)

The ChatScreen composer keeps one text input while switching between compact
and focused layouts. Its strength slider and model menu consume the existing
thread Runtime APIs; they do not persist separate UI preferences. Inherited
strength can be restored, and the local model header reflects the selection.
Remote threads do not receive Local Provider selectors. The plus menu contains
only image, camera and file UI entries, with no native pickers, permissions,
attachment storage or upload integration. The existing run events, approval,
message rendering and stop path are retained. Device layout/keyboard checks
remain T4 acceptance, not implied by component tests.

### Historical trusted cloud MCP service slice (MOB-096, 2026-11-24)

Superseded by MOB-105 V1 below; the dedicated MCP service and static fallback described here are retired.

This is the first real OPS-046 consumer, still limited to the read-only mail
tools already covered by the existing MOB-086 mail disclosure approval.

- `src/mcp/mcpProtocolClient.ts` is a protocol-neutral Streamable HTTP MCP
  client. It performs `server/discover`, paginated `tools/list`, optional
  `resources/list` / `resources/read` and `tools/call` against one
  caller-authorized endpoint. Every request carries its protocol version,
  client identity and client capabilities in `_meta`, with `Mcp-Method` and
  the applicable `Mcp-Name` routing headers. It rejects target changes,
  unmatched JSON-RPC ids, duplicate tool/resource names, oversized schemas,
  non-`2026-07-28` servers and legacy `initialize` handshakes. The bearer only
  travels in the Authorization header; there is no MCP session.
- `src/mcp/accountServiceRegistry.ts` consumes the Mira ID instance catalog and
  each real service's `tools/list` directly. It no longer probes service
  identity with a dedicated tool, rewrites or defaults tool arguments, filters
  results through a service-specific result contract, or formats a custom mail
  projection. Raw model arguments go to the authenticated MCP `tools/call`, and
  the service's text, structured content, coverage and cursors are preserved
  (a single model-facing UTF-8 byte budget returns an explicitly incomplete,
  valid JSON preview when necessary; the preview is not a usable next page).
- `src/mcp/mcpServiceCapabilities.ts` keeps `tools/list` as the only schema and
  tool authority. The v1 resource may add semantic capability groups whose
  declared scopes were actually granted. Missing, unknown, malformed or
  cross-service declarations or optional Resource transport failures fall back to a flat real-tool catalog instead of
  invented groups. The catalog revision covers real schemas and capability
  mapping. Authorization failure and cancellation are not optional metadata failures.
- The authenticated Mira ID catalog's `toolGovernance.riskHints` is the only
  trusted private-result declaration consumed by `accountServiceRegistry.ts`.
  The approved `sensitive-data-read` hint attaches the shared MOB-108
  `sensitiveResult` policy to an actual `tools/list` entry; stale `toolRef` values
  cannot create tools. Unclassified account-service results use the same per-call
  disclosure boundary, without assuming missing hints mean public data.
  Optional governance and capability grouping do not decide tool admission.
  An explicit contradiction between the actual credential scopes and the service's
  own tool list and required scopes is a binding error, not a client allowlist.
- The `McpServiceToolGateway` exposes deferred authoritative `tools/list`
  schemas through `mira_tools_disclose`. Execution uses one generic MCP adapter
  behind the shared `LocalToolGatewayClient` per-call disclosure gate. A
  manifest carrying a trusted `sensitiveResult` policy is approved once per
  call without rewriting arguments or results; no unapproved protected result
  reaches Pi. The Cloud account, exact session-token identity and service
  credential are revalidated before and after approval or execution.
- A signed-in Local Agent run starts with the real `web` tool and the schema
  disclosure entry; cloud service schemas are disclosed on demand. If the
  network, Cloud session or MCP service is unavailable, the compiled-in static
  read tools remain visible. An account change, expired credential, catalog
  revision change or `401` prevents further use of the old binding.
- **MOB-113 current boundary:** the Who-You-specific `whoYouServicePolicy.ts`
  and its fixed two-tool admission are removed. The service now exposes every
  real tool returned to the same credential; the MOB-112 server contract
  (`who-you@1e8f7c40`, `whoyou.read` → eleven read tools; write/send/export
  require `whoyou.mail.write` with send confirmation) owns business
  authorization. The authenticated catalog supplies positive privacy hints;
  unclassified account-service results still require consent, but no optional
  declaration is required to discover or invoke standard MCP tools. See
  [`tool-authorization-and-private-results.md`](https://github.com/uichat-mira/who-you/blob/1e8f7c40607752113385e71be990d7e129aaa4dc/docs/engineering/tool-authorization-and-private-results.md).
- The MOB-112 server has deployed to production (`d9fd2bb`, workflow 46224411588).
  This does **not** prove a real mailbox/account passed T4 or that non-read tools
  are integrated. Verification below uses protocol fixtures with only the
  external network/credential boundary faked.
- Focused regression coverage lives in `src/mcp/mcpProtocolClient.test.ts`,
  `src/mcp/mcpServiceCapabilities.test.ts`,
  `src/mcp/accountServiceRegistry.test.ts`,
  `src/mcp/accountMcpServiceDiscovery.test.ts`,
  `src/runtime/piAgentLoop.multiMcpService.test.ts` and the trusted-MCP section
  of `src/tools/localAgentToolGateway.test.ts`. The last two execute the real Pi
  Agent, the real Mobile Tool Gateway and the MCP adapter; only the external
  model stream, Cloud credential issuer and MCP HTTP fixture are substituted.



### MCP 2026-07-28 protocol client (MOB-107, 2026-11-25)

`src/mcp/mcpProtocolClient.ts` speaks only the `2026-07-28` revision. The
client no longer keeps a version negotiation state machine or a fallback
switch:

- every request sends `params._meta` with
  `io.modelcontextprotocol/protocolVersion`, `clientInfo` and
  `clientCapabilities`;
- the Streamable HTTP binding sends `MCP-Protocol-Version` and `Mcp-Method` on
  every POST, plus `Mcp-Name` for `tools/call` and `resources/read` (using the
  specification's Base64 sentinel for values that are not header-safe);
- `discover()` calls `server/discover` and rejects servers whose
  `supportedVersions` do not include `2026-07-28`;
- list, read and call results accept `resultType: "complete"` (or its absence
  per the revision's forward-compatibility rule); unknown types and the
  unsupported `input_required` MRTR flow fail explicitly, and protocol errors
  such as `-32022` keep an observable client error code;
- `initialize`, `notifications/initialized`, `Mcp-Session-Id`, the
  2025-06-18 / 2025-11-25 constants and all legacy negotiation are removed.

`accountServiceRegistry.ts` and `desktopMcpService.ts` were updated at their
direct `McpProtocolClient` call sites to use `discover()`. The Desktop Direct/Relay fetches forward the MCP routing headers
(`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`, `Mcp-Param-*`) to
`POST /mcp` while continuing to own the transport credential; the client's
placeholder Authorization header is never forwarded. Both Direct and Relay forward
`Accept: application/json, text/event-stream`; the Desktop server chooses JSON. Service registry/catalog filtering, credentials, caches,
approval, Tool Gateway authority and Pi Core scheduling are unchanged.
Who-You and Desktop production services must also speak `2026-07-28`; a
service that only offers the legacy handshake is rejected rather than
downgraded. Cross-repository runtime acceptance remains with OPS-053 and the
maintainer's real-device check.



### Historical V0 service directory (MOB-105 A2, superseded)

The following V0 slice is historical; current code uses V1 exclusively.

MOB-105 consumes the frozen cloud-auth service registry V0 contract
(`cloud-auth` #198, `docs/service-registry-v0.md`). Registering a service for an
explicit Mira Account ID is the authorization; Mobile has no second enable
switch or per-service login.

- `src/mcp/accountServiceRegistry.ts` implements exactly `GET /v1/services` and
  `POST /v1/services/:serviceId/credential` with the existing device-bound Cloud
  Session. It validates definition/service ID/project ID/audience/endpoint,
  HTTPS without userinfo/query/fragment, namespaced scopes, revision, response
  service/audience/revision/expiry and the signed service-bearer claims. The
  Cloud Session is sent only to Cloud Auth; only the service bearer is sent to
  the declared service endpoint.
- Catalog entries are filtered by `protocol.name === "mcp"` and the exact MCP
  versions this client can negotiate. Non-MCP or unsupported versions are not
  rendered or interpreted as MCP. A malformed unrelated registration is skipped
  instead of removing every sibling service.
- A complete descriptor + revision + bearer + expiry is reused as one
  authorization binding. The shared catalog cache is bounded to five minutes;
  discovery/renewal rechecks the catalog revision, repairs one stale-revision
  `409 SERVICE_REGISTRATION_CHANGED` from fresh metadata, and invalidates the
  binding on account/session/device change, logout, expiry, removal or observed
  revision/endpoint change. Issued service credentials expire naturally offline
  (contract TTL at most 600 seconds plus bounded skew); Mobile does not claim
  instantaneous remote revocation of a bearer already issued.
- Each compatible registration becomes an independent generic MCP binding. Real
  `tools/list` remains the schema authority, the optional
  `mira://service/<id>/capabilities` v1 resource only groups permitted real
  tools, and a missing/unknown resource falls back to a flat standard MCP
  catalog. There is no per-service business tool list in Mobile and no
  registration-implied tool approval. Newly registered tools stay deferred
  behind `mira_tools_disclose` rather than being injected in the first turn.
- Same-named tools from independent services are deterministically aliased by
  service identity at the composition boundary; execution maps the alias back to
  the canonical MCP tool inside the owning binding. One service's failure,
  revocation or malformed catalog entry does not remove sibling services or
  local chat.
- Until A3 completes its real migration, the existing dedicated Who You entry is
  retained and `who-you` / `mira-desktop` registry IDs are excluded from this
  generic directory to avoid duplicate discovery or a second binding. Who You's
  mail disclosure/privacy policy remains scoped to that service and is not
  copied to every registration. Desktop Cloud Host still uses the existing Host
  Grant/Relay path; Direct remains independent of Mira ID, and Remote V1 keeps
  its non-tool responsibilities.
- **Evidence boundary:** automated coverage in
  `src/mcp/accountServiceRegistry.test.ts` uses two independent real JSON-RPC MCP
  fixtures plus one incompatible-protocol registration and a catalog/credential
  issuer fixture. It exercises the real Pi Core loop and `LocalAgentToolGateway`,
  counts catalog lookups and proves cache/revision/lifecycle/scope handling.
  Fixtures are not real production registrations. Real Mira ID accounts, deployed
  services, Android/iOS devices and A3/Direct/Relay interoperability remain T4
  validation gaps; no production registration is assumed to exist.

### Mira ID V1 service directory (MOB-105 / MOB-107 joint candidate)

- The account directory uses only `GET /v1/application-services` and
  `POST /v1/application-services/{appId}/{serviceId}/credential`, with
  `resource` and `expectedRevision` in the credential request.
- Binding identity derives from the exact APP_ID, serviceId and resource tuple;
  catalog and credential revisions, device/account/session, expiry and endpoint
  changes invalidate stale authority. The Cloud Session stays at Cloud Auth.
  The client checks the returned credential envelope and claims against the
  trusted HTTPS issuer response; the resource server verifies the signature.
- Discovery comes from the V1 catalog and real `tools/list`, not a compiled
  Who You binding. Optional capability groups can refer only to permitted real
  tools. Existing mail one-shot disclosure consent and inbox/text limits stay
  in force; unknown services with recognized mail readers receive the same
  conservative restrictions. The existing Who You settings screen requires a
  single authorized Who You instance; ambiguous instances fail closed.
- MCP 2026-07-28 mirrors schema-declared `x-mcp-header` primitive parameters
  using standard `Mcp-Param-*` headers; invalid annotated definitions are excluded.
- Desktop Host/Direct/Relay remain independent of the application directory.
  Real deployed Who You V1, Desktop/Relay interoperability and device testing
  are separate acceptance evidence, not implied by fixture tests.

### Semantic tool-chain blocking removal (MOB-100, 2026-11-24)

MOB-100 removes the MailStage/`MAIL_TOOL_CHAIN_RESTRICTED` mechanism from the
active Pi Core path. It does not replace it with another state machine,
allowlist or intent classifier.

- The model has the only semantic decision over which authorized service/tool
  is relevant and how a result is used. A previous result, including mail, URL,
  ID or path, can be used as reasoning input and as arguments for the next call.
- Authorized tools stay visible after sensitive results. Only a trusted
  catalog-changing discovery/disclosure call changes schemas, and those calls
  remain single-batch operations because they rewrite the run's tool set.
- The `sensitiveResult` marker still identifies the existing mail disclosure
  approval and recipient notice. It is not a tool-selection rule.
- Real identity, service binding, scopes, revocation, schema/catalog checks,
  explicit service approvals, rejected approvals, cancellation and the
  execution budget are unchanged.
- Future separate approval policy may use service-declared tool ratings plus
  user settings, but no rating model, setting or new prompt is implemented here.
- Residual risk: mail disclosure consent authorizes showing data to the current
  model, not an arbitrary external recipient. A later call that transmits that
  content is governed by the target service's existing exact-call approval.
  Mobile does not infer payload sensitivity or add a semantic classifier; a
  service without argument-level approval remains a service/approval-contract
  gap for #337 and the owning service to resolve.

### Local `web(url)` transport (MOB-101, 2026-11-24)

- The compiled-in Local Agent catalog registers exactly one general web tool,
  `web({url})`. The previous `local_weather_current` tool and its Open-Meteo
  path are removed. Search is ordinary web navigation: the model constructs a
  search-engine URL, reads the returned page, and follows public links.
- HTML parsing uses linkedom 0.16.11 (ISC), Mozilla Readability 0.6.0
  (Apache-2.0) and Turndown 7.2.5 (MIT). Readability is preferred for articles;
  a generic DOM path keeps search results, directory pages and link lists usable
  when Readability does not apply. Links are resolved against the actual final
  URL and filtered through the same public-URL policy. No site-specific
  selectors, search provider, second model or content summarization service is
  involved.
- React Native `fetch` cannot inspect every redirect, enforce a byte budget
  while reading a decoded body, or cancel the underlying transfer. The tool
  therefore uses the `MiraWebFetcher` native module on Android (OkHttp) and iOS
  (NSURLSession). It performs GET only, sends no cookies, credentials or Mira
  identity, loads no images/videos/fonts, has a 1 MiB decoded-body cap enforced
  during reads, a 16 KiB model-result cap, a 30-second overall deadline across
  redirects and reading, one concurrent request, and explicit cancellation.
- Android resolves every connection through a public-only OkHttp `Dns` and uses
  those returned addresses, which closes the validate-then-connect gap. iOS
  validates every resolved address before and during redirects, but
  NSURLSession re-resolves internally, so a DNS answer changing between
  validation and connect remains a residual TOCTOU/rebinding risk. This is
  an unresolved MOB-101 implementation blocker, not evidence of the required
  actual-connection boundary. iOS App
  Transport Security still blocks cleartext HTTP pages; the tool reports the
  platform failure rather than weakening ATS.
- Expected web-read failures are represented as failed tool results in the
  same Pi Core run; the model can try another URL without losing context.
  Approval, authorization, cancellation and unrelated fatal errors retain their
  existing behavior.
- Response parsing is synchronous and bounded by the 1 MiB transport cap. The
  30-second network timeout cannot interrupt that parsing phase; the limitation
  is explicit rather than presented as cancellation.
- Regression coverage lives in `src/web/*.test.ts`,
  `src/tools/localTools/webTool*.test.ts` and
  `android/app/src/test/.../MiraPublicAddressTest.kt`. The Pi Core test executes
  the real loop and Local Tool Gateway with a fake transport, proving search URL
  → source URL → third URL navigation. Android Kotlin compilation + unit tests
  and an Android Metro bundle + Hermes bytecode compile were executed; real
  device network/memory/cancel acceptance remains T4.

### Host discovery and Provider compatibility (2026-11-23)

- `mira_desktop_hosts` is a discovery entry, not an unconditional grant to
  every Desktop tool. Its results can refresh the current run's tool manifests;
  a new Local Agent run resolves its current Cloud / Host authority again.
- The model-facing conversion in `src/runtime/piAgentProviderBridge.ts`
  (`toProviderParameters()`, [Mobile PR #358](https://github.com/uichat-mira/mira-mobile/pull/358))
  adds root `type: "object"` only to root-untyped `oneOf` schemas whose
  every branch is explicitly an object. The original Host manifest, branches,
  invocation checks and approvals are preserved. This avoids a reproduced
  OpenAI-compatible Provider HTTP 400 after Desktop discovery.
- The four observed affected Desktop tools are `github_repository`,
  `github_issue`, `github_pull_request` and `github_actions`.
  Their exported Schema ownership remains Desktop-side; follow
  [Desktop AGT-070](https://github.com/uichat-mira/mira-desktop/issues/491).
  Do not remove the Mobile compatibility layer without independent evidence.
- `news_search` queries Desktop's News Hub cache, **not live internet news**.
  `web_search` is a separate Desktop capability gated by configured search
  provider readiness and current Host authority. A registered Desktop tool
  is not necessarily exposed to a given Mobile session.

### Desktop remote thread workspace and end (MOB-106, 2026-11-25)

- A Local Provider Agent run passes the existing session id to its per-run tool
  gateway. The Desktop Cloud MCP adapter sends it as `X-Mira-Thread-Id` only on
  official Cloud MCP `tools/call` and the matching Remote V1 approval/cancel
  request. Direct pairing, Who You and other MCP services never receive it.
- The thread adapter records only trusted routing identity (Cloud account,
  Desktop Host, Desktop device and connection generation). A thread is never
  silently rebound to another Host, and cached Desktop bindings are keyed by
  conversation id so one thread cannot reuse another thread's approval adapter.
- Workspace state comes from
  `GET /remote/v1/threads/:threadId/workspace`; Desktop returns an opaque ref or
  `not_started`. Mobile never derives a path from the thread id. Ordinary chat
  and non-workspace tools do not create a directory.
- Explicit end uses `POST /remote/v1/threads/:threadId/end` with
  `tools:control`. Persist routing identity before the first execution and serialize
  its assignment. Never evict a live binding. Persist end intent before the end
  request, blocking new remote execution. Keep the original Host binding after
  confirmed end to locate retained files; transport loss and
  `thread_cleanup_incomplete` keep it retryable. A discovery
  read of `ended` is not treated as proof of completed cleanup. Single-turn
  completion, backgrounding, disconnects and app close never call end.
- Regression coverage lives in `src/protocol/remoteThreadWorkspaceV1.test.ts`,
  `src/mcp/desktopThreadWorkspace.test.ts`, `src/mcp/desktopMcpService.test.ts`,
  `src/tools/cloudToolHostClient.test.ts`, `src/runtime/piAgentLoop.test.ts` and
  `src/runtime/runtimeRegistry.test.ts`. Real Desktop + Mobile persistent-task
  termination and result inspection remain #258 T4.

## Validation and rollout

Node 26 typecheck, lint and Jest are the source-level gates, including migrated
regressions from the former loop. Tests execute the real Pi Agent while faking
only Provider/Host external IO when appropriate; Cloud adapter fixture tests
exercise the actual client boundary.

The earlier isolated Metro/Hermes bridge was checked on 2026-11-23 with a
signed **0.3.36 Build 38 iPhone 17 Pro / iOS 26.5 simulator** and candidate
JavaScript. That check completed a real `local_weather_current` call
(Open-Meteo result → model reply) and `mira_desktop_hosts → news_search → model
reply` (real empty cache result). That weather tool has since been removed, so
the check is **not** evidence for the new `web(url)` tool or its native
transport. See [MOB-089](https://github.com/uichat-mira/mira-mobile/issues/349)
and [PR #358](https://github.com/uichat-mira/mira-mobile/pull/358).
These results do **not** prove a newly built post-merge installation, Android
device behavior, live `web_search`, real search-engine page access or full
Who-You consent/reading acceptance.

Remaining true-device and cross-service acceptance includes:
1. Local Provider plain text and conversation persistence.
2. One approved Desktop tool call with model continuation.
3. Multiple Desktop Hosts: visible choice without guessing.
4. Who-You separate consent for search and body; mail results may drive
   follow-up authorized calls without embedded instructions granting access.
5. Reject, timeout, approval uncertainty, app/background cancellation.
6. Change the default execution strength in General and verify the next turn of
   an inherited thread uses it, while an overridden thread keeps its strength.
7. `web(url)`: a model-constructed real search-engine URL and follow-up reads,
   a weather task without a supplied URL, 30 consecutive reads with Android/iOS
   memory trend and cancellation checks, and public-address/redirect rejection
   on both platforms. Automated results do not replace this device evidence.

Do not equate JS/Jest green with device execution. Promote to test/prod only
with explicit release authority. Recovery is by reverting the cutover commit,
not by retaining two active loop implementations indefinitely.


MOB-105 registry consumers validate the OPS-047 canonical service identity/audience/scope triples in addition to derived generic audiences. Compatibility is determined by declared protocol, not the audience spelling. Who You remains on its existing privacy-aware adapter until OPS-048 migration; registry credentials must match the declared scope set and JWT expiry.
