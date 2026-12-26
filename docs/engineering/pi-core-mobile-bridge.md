# Mobile Local Agent — current implementation reference

> **Scope:** implementation map verified against dev `6ab3427`, not a new architecture decision or an acceptance claim. Product direction and its constraints live in [D1–D12](../mobile-0.4.0-product-decisions-and-research.md). Names, files, hook choices and concrete examples here describe the current realization, not compulsory patterns for future services. The code and owning contracts decide current behavior.

## Current implementation

Pi Core is the sole orchestration loop for the Mobile **Local Provider** path.
The Mobile entry point src/runtime/piAgentLoop.ts adapts the real
@earendil-works/pi-agent-core@1.6.0 Agent, routing model requests through Mira's
existing LocalProviderExecutor. src/runtime/localAgentRunController.ts retains
run tokens, cancellation and approval UI lifecycle. The conversation runtime and local repository own message persistence.

There is no parallel self-developed loop or engine selector.
Remote Host sessions continue to use their own Host-authoritative runtime:
Pi Core is not a Mobile copy of the Desktop Harness. Pi does not receive
Host tool credentials, Cloud Auth secrets or Local Provider keys.

### Pi adapter responsibility boundaries (MOB-114)

The table is a navigation map of the current implementation, not a required
file layout or a template for other runtimes.

The entry point assembles one real Pi Agent, its hooks and the Mobile-specific
run outcome. Current modules under src/runtime/:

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

MOB-133 keeps one local stream consumer per active thread. Screen focus
attaches an observer to the current attempt, including its latest text and any
pending approval. Blur detaches that observer only. Neither navigation nor
AppState sends a remote thread-end request. Inactive and background events
leave the current transport open. The next discovery, model request or tool
dispatch waits for the foreground within the same cancellable Pi budget.
Resuming never submits a second turn or approves a tool. Slow preparation of
an older Pi send cannot replace a newer run that has already started. An
explicit stop targets the observed attempt and a confirmed suspension retains its original
cause across a fast resume. A disconnected stream keeps displayable partial
text and requires a user decision. A turn settled in the background is saved
without scheduling a Memory model call. No background service or process-death
recovery of a live run is provided.

Chat Completions accepts a recognized finish_reason or an explicit [DONE]
sentinel for text-only compatibility. EOF alone is not a successful finish,
and [DONE] without tool_calls confirmation never authorizes a pending call.
Responses requires its explicit terminal response event. Incomplete/filtered
output remains non-successful (Pi length); invalid or unknown Chat finish
reasons and missing terminals are protocol errors. Pi buffers tool calls
until confirmed completion, and does not dispatch partial calls. Already
received text is delivered before transport errors. Each local user message
identifies its latest attempt by the reserved assistant ID. The repository
commits its outcome and any displayable reply together, including a reply to
an older message retried after a later turn. Missing terminal evidence on
reopen is unknown. Legacy messages without these fields remain unclassified.
Incomplete answers are marked for display only and excluded from later model
context. Only a non-empty reply with explicit stop, no error or pause, a
matching committed attempt and no private-result marker is eligible for
successful-turn Memory consolidation. No tool payload or error body is stored
as a turn outcome.

MOB-135 records the selected provider ID, standard endpoint and model on
the original user message. Retry slices the canonical history through that
message, limited to the eligible history IDs recorded on the original send.
The IDs are released when its outcome is no longer retryable. Origins without
recorded IDs retain only the positional history boundary. A later Memory
revision, other drafts, subsequent replies and earlier attachments do not
enter that request. Original images stay in the
existing per-session directory. Ordered references include names, MIME
types, sizes and checksums. At most five recent document bodies are held in
process for retries and released on success, deletion or eviction. Missing
originals require explicit reselection. No document body, inline image,
credential or credential derivative enters the session index.

A changed service, protocol or model blocks submission. Attachment retries
ask for confirmation of the recipient and current credential before the first
request. The runtime rechecks the selected target and credential after that
decision. A previous tool action or unknown outcome requires an explicit
decision, and an uncertain tool execution has no retry action. Possible tool effects
from an earlier attempt or unknown outcome remain associated with the same
original message, without claiming that a tool executed.
A new attempt does not replay stored tool calls or decisions.

MOB-115 catalog refresh validates ownership, sensitive-result policies and
disclosure availability before atomically replacing manifests, service
descriptors, revision and derived service context. Pi's next round uses the
same committed snapshot for tool declarations and its model-facing service
context (never an accumulated historical system message). Late disclosure
from a replaced snapshot is rejected. Result privacy identity comes from
the executing round, not a replacement catalog. Gateway authority and
existing approval policy remain unchanged.

## Execution strength

The product exposes five strengths and a thread override/inheritance model.
The sole numeric calibration table and migration mapping are
[src/settings/agentExecutionStrength.ts](../../src/settings/agentExecutionStrength.ts);
default is standard. Plain chat has no tools and uses the ordinary Provider
request timeout. All other strengths use the same Pi Agent; no hidden second
budget or free-form numeric setting. The effective strength is snapshotted at
Run start. One model turn with multiple tools consumes one tool round. At the
round cap, a final tool-less model request may summarize completed and remaining
work if time remains. Requests for tools in the final summary, timeout and
incomplete output do not count as completed turns. The bounded human approval
wait is excluded from execution time; its separate existing limit is defined
in [piAgentBudget.ts](../../src/runtime/piAgentBudget.ts).
The strength is neither model reasoning effort, token limit nor cost guarantee.
Legacy agentBudget/agentEnabled fields remain read-only migration inputs;
new writes use agentExecutionStrength/agentStrength.


### Local conversation model selection

The current session stores its selected providerId; the next ordinary chat
or Pi Run resolves that configuration, model and credential at send time.
An active/prepared run is not re-identified. Missing/invalid configuration
or credential is reported rather than silently selecting another Provider.
See [localProviderModelSelection.ts](../../src/runtime/localProviderModelSelection.ts)
and [localProviderRuntime.ts](../../src/runtime/localProviderRuntime.ts).
Local execution strength and model selection remain local conversation state,
not preferences copied to Host-owned threads.

## Tool and Provider boundaries

- The service owns the real schema, business authorization, argument semantics,
  execution, results and pagination. Mobile owns generic protocol adaptation,
  authenticated binding, deterministic alias/routing, gradual disclosure,
  existing recipient-bound approval and local tool execution. The model
  chooses tools; Pi validates and schedules them. No Mobile mail-specific
  admission, parameter rewrite or result projection.
- A trusted service catalog can add optional capability groups; a flat standard
  MCP catalog remains usable. Information hierarchy does not prescribe three
  calls or a fixed discovery path. A known valid tool can execute directly.
  Schema disclosure is not a grant; the gateway and service recheck authority.
  Only trusted catalog metadata changes the executable snapshot, never result text.
- Ordinary tool failures (including MCP isError) return to the model; actual
  Run termination prevents further dispatch. If execution or approval resolution
  may have happened but its outcome is unknown, stop and surface uncertainty
  rather than blindly retry. Unavailable tool channels may degrade only under
  the existing explicit policy and with a visible notice.
- Complete service content and structured results reach the model-facing budget
  boundary; oversized results become an explicit valid JSON incomplete preview,
  not a complete response or usable pagination cursor.
- Sensitive and unclassified account-service results use the same generic
  trusted service/tool identity and per-call recipient disclosure gate.
  Approval is not tool selection. Existing private-result history/context/memory
  isolation and read-only migration of legacy private markers remain.
  A read grant is not authorization to transfer data to arbitrary recipients.
- Local Provider API keys remain in its executor; external service credentials
  and Host routing stay in their owning bindings. Pi receives no secret
  material for tool discovery. Mobile does not own Host-side durable Runs.

Implementation entry points (not a second protocol definition):
[src/tools/localAgentToolGateway.ts](../../src/tools/localAgentToolGateway.ts),
[src/tools/localToolGatewayClient.ts](../../src/tools/localToolGatewayClient.ts),
[src/tools/dataDisclosure.ts](../../src/tools/dataDisclosure.ts),
[src/tools/toolPolicy.ts](../../src/tools/toolPolicy.ts),
[src/runtime/piAgentErrors.ts](../../src/runtime/piAgentErrors.ts).


### MCP protocol client — current supported revision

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
MOB-122 preserves the four standard risk booleans from tools/list through
manifests and offers a binding-scoped, on-demand assessment (see
[MCP tool risk](mcp-tool-risk.md)); it does not make an approval decision.
Who-You and Desktop production services must also speak `2026-07-28`; a
service that only offers the legacy handshake is rejected rather than
downgraded. Cross-repository runtime acceptance remains with OPS-053 and the
maintainer's real-device check.

### Mira ID V1 service directory (current implementation)

- [accountServiceRegistry.ts](../../src/mcp/accountServiceRegistry.ts) consumes
  only GET /v1/application-services and POST
  /v1/application-services/{appId}/{serviceId}/credential (resource and
  expectedRevision). APP_ID + serviceId + resource identify an independent
  binding; the account, device, session, endpoint, revision and expiry are
  checked. Cloud Session stays at Cloud Auth; the service bearer is sent only
  to its declared resource. Cached authority is invalidated when its identity
  or revision changes or authorization fails. Offline bearer expiry is not
  instantaneous server-side revocation.
- Real tools/list is the schema authority. Optional capability Resource groups
  only actual tools. Absent, unknown, malformed or unavailable optional metadata
  falls back to the real flat catalog; authorization failure, cancellation and
  invalid response target are not optional metadata failures.
- Trusted directory toolGovernance.riskHints may classify actual tools as
  sensitive-data-read. Missing or unknown classification uses
  unclassified-account-service-result. It is not an admission list. An explicit
  contradiction between a service's actual tool list/declared required scopes
  and its credential is a service binding error, not client business policy.
- The generic [MCP binding](../../src/mcp/mcpServiceBinding.ts) and
  [execution gateway](../../src/tools/mcpServiceToolGateway.ts) preserve
  independent service failures and map aliases back to canonical names.
  Desktop uses its own Host Grant/Direct/Relay identity and standard MCP
  adapter; it is not a second application-directory registration.
- The settings plugin list groups authorized compatible apps by APP_ID using
  verified appName, without signing service tickets or opening MCP connections.
  No dedicated Who You settings entry, compiled service fallback, V0 directory
  or fixed mail tool whitelist remains.

**Example, not a Mobile contract:** Who You is one registered service; its
read/write exposure, mail schema, pagination and confirmation requirements
belong to its [own contract](https://github.com/uichat-mira/who-you/blob/1e8f7c40607752113385e71be990d7e129aaa4dc/docs/engineering/tool-authorization-and-private-results.md).
Other services need not copy the mail domain, tool count, names, limits or
optional Resource grouping. Mobile interoperability is defined by the generic
protocol, identity and disclosure boundaries.


### Local web(url): current built-in implementation

- The compiled-in Local Agent catalog registers two read-only general web
  tools: `web({url})` and `web_search({query})`. The previous
  `local_weather_current` tool and its Open-Meteo path are removed.
  [MOB-101 #388](https://github.com/uichat-mira/mira-mobile/issues/388) chose a
  single `web(url)` tool for D5; [MOB-132 #494](https://github.com/uichat-mira/mira-mobile/issues/494)
  extends that decision with a separate local search tool. `web({url})` is
  unchanged: it accepts only a required URL (no query/provider/mode argument),
  reads a public page, and the model can still follow public links from
  ordinary search-engine result pages when using it directly.
- HTML parsing for `web({url})` uses linkedom 0.16.11 (ISC), Mozilla Readability
  0.6.0 (Apache-2.0) and Turndown 7.2.5 (MIT). Readability is preferred for
  articles; a generic DOM path keeps search results, directory pages and link
  lists usable when Readability does not apply. Links are resolved against the
  actual final URL and filtered through the same public-URL policy. No
  site-specific selectors, search provider, second model or content
  summarization service is involved in `web(url)`.
- `web_search({query})` is a read-only local tool with `requiresApproval: false`
  and no side effects. It requires one non-empty query (trimmed, at most 200
  characters), requests
  `https://so.toutiao.com/search?keyword=<encoded query>` through the same
  `WebTransport` / `nativeWebTransport`, and uses `maxBytes: 2_800_000` (below
  the native 4 MiB hard cap) with a 30-second timeout and caller `AbortSignal`
  cancellation. This does not change the `web(url)` 1 MiB download / 16 KiB
  result / 30-second contract or native modules, and adds no runtime
  dependency, provider setting, API key, Cookie, login state or server proxy.
- The `web_search` parser reads the provider's result blocks and embedded
  `script[data-for="ala-data"]` JSON without executing page scripts. It returns
  compact JSON with the `UNTRUSTED_WEB_CONTENT` marker and rule, query, provider
  (`toutiao`), up to 5 results (`title`/`url`/`snippet`/`siteName`) and notes,
  with the total result capped at 16 KiB. Result URLs prefer the publicly
  reachable HTTP(S) direct URL decoded from the wrapper's `h5_url` parameter;
  `sslocal://`, non-HTTP(S), invalid and non-public URLs are filtered through
  the existing public-URL policy. HTML tags such as `em` are stripped and
  whitespace is normalized. Non-200 responses, timeouts, cancellation,
  verification/CAPTCHA pages, empty results, parse failures and oversized
  responses produce structured recoverable tool errors (`WEB_*` /
  `TOOL_CANCELLED`) in the same run, so the model can report the failure or fall
  back to `web(url)`. Provider markup and anti-bot behavior may change; offline
  fixtures verify parsing, not live provider availability.
- React Native `fetch` cannot inspect every redirect, enforce a byte budget
  while reading a decoded body, or cancel the underlying transfer. Both tools
  therefore use the `MiraWebFetcher` native module on Android (OkHttp) and iOS
  (NSURLSession). It performs GET only, sends no cookies, credentials or Mira
  identity, loads no images/videos/fonts, enforces each caller's decoded-body
  cap during reads, applies the model-result cap (16 KiB), the 30-second
  overall deadline across redirects and reading, one concurrent request, and
  explicit cancellation.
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
- Response parsing is synchronous and bounded by the transport cap (1 MiB for
  `web(url)`, 2.8 MB for `web_search`). The 30-second network timeout cannot
  interrupt that parsing phase; the limitation is explicit rather than
  presented as cancellation.
- Because the compiled-in local catalog now includes `web_search`, the existing
  `CompositeToolGatewayClient` local-first name-collision rule shadows a paired
  Desktop/Host `web_search` manifest while exposing the local tool. This is the
  current contract behavior; MOB-132 does not change the Remote Host/Desktop
  `web_search` link or the collision strategy, and the local tool remains
  available if a Host tool of the same name is present.
- Regression coverage lives in `src/web/*.test.ts`,
  `src/tools/localTools/webTool*.test.ts`,
  `src/tools/localTools/webSearchTool*.test.ts` and
  `android/app/src/test/.../MiraPublicAddressTest.kt`. The Pi Core tests
  execute the real loop and Local Tool Gateway with a fake transport, proving
  search URL → source URL → third URL navigation and
  `web_search({query})` → returned direct result URL → `web({url})` reading.
  Android Kotlin compilation + unit tests and an Android Metro bundle + Hermes
  bytecode compile were executed for the original web tool; real device
  network/memory/cancel acceptance remains T4, and MOB-132 does not claim live
  provider or device acceptance.

### Local Provider image requests and refusals

The picker adds one item per selection to the existing composer. The entire
selection is sent in order in one user turn. Chat Completions uses one
`image_url.url` per image and Responses uses one `input_image` with a string
`image_url` per image. Pi preserves the same list through its user message.
A failed request is never split, silently reduced, or automatically retried.

Only the HTTP status and a recognized machine-readable error category reach
the transcript. A generic 400 or 422 establishes rejection without a specific
cause. A 413 establishes a payload limit. Transport and timeout failures remain
separate. The Jest loopback HTTP matrix in
`openAiStandardClient.multimodal.test.ts` checks decoded PNG bytes at the
receiver and simulates independent count and size limits. It does not exercise
a native radio, a production gateway, or model vision.

### Host discovery and Provider compatibility

- `mira_desktop_hosts` is a discovery entry, not an unconditional grant to
  every Desktop tool. Its results can refresh the current run's tool manifests;
  a new Local Agent run resolves its current Cloud / Host authority again.
- The model-facing conversion in `src/runtime/piAgentProviderBridge.ts`
  (`toProviderParameters()`, [Mobile PR #358](https://github.com/uichat-mira/mira-mobile/pull/358))
  adds root `type: "object"` only to root-untyped `oneOf` schemas whose
  every branch is explicitly an object. The original Host manifest, branches,
  invocation checks and approvals are preserved. This avoids a reproduced
  OpenAI-compatible Provider HTTP 400 after Desktop discovery.
- **Historical compatibility example:** the four observed affected Desktop tools are `github_repository`,
  `github_issue`, `github_pull_request` and `github_actions`.
  Their exported Schema ownership remains Desktop-side; follow
  [Desktop AGT-070](https://github.com/uichat-mira/mira-desktop/issues/491).
  Do not remove the Mobile compatibility layer without independent evidence.
- **Desktop tool example (service-owned meaning):** `news_search` queries Desktop's News Hub cache, **not live internet news**.
  `web_search` is a separate Desktop capability gated by configured search
  provider readiness and current Host authority. A registered Desktop tool
  is not necessarily exposed to a given Mobile session.

### Desktop remote thread workspace and end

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

Tests exercise real Pi, MCP client, binding and gateway with external protocol
fixtures. The implementation evidence is in
[MOB-111](https://github.com/uichat-mira/mira-mobile/issues/421),
[MOB-114](https://github.com/uichat-mira/mira-mobile/issues/428) and
[MOB-115](https://github.com/uichat-mira/mira-mobile/issues/430), including
the latter's three merged PRs and exact integrated verification. Fixtures,
source checks and builds are not real provider/account/device acceptance.

The old simulator check with the retired local weather tool does not prove
web(url) or current releases. Current T4 must establish real Android/iOS,
Provider, Desktop Direct/Relay and authorized account-service behavior,
including cancellation, continuous legitimate tool calls, disclosure and
private history/memory isolation, uncertain execution, connection revocation,
workspace termination and real web reads/memory/network security. The exact
acceptance matrix and outcome belong to the owning Issues. Promotion and
release are separate decisions.

## Historical evidence

[Pre-cleanup engineering record](https://github.com/uichat-mira/mira-mobile/blob/6ab3427abf7238853cd84cfc75aecf4c2f512147/docs/engineering/pi-core-mobile-bridge.md)
preserves earlier slices, V0 migration notes, simulator evidence and all
historical implementation examples. Those sections are not current
instructions. Current constraints remain in the product decisions and owning
contracts; actual behavior is verified against code and runtime.
