# MOB-130 云端应用入口改由 Mira ID 授权元数据驱动

## 合同

- GitHub Issue：`uichat-mira/mira-mobile#484`（`[MOB-130]`）。
- 手机端云端应用（Cloud Pi）授权入口统一收敛到 Mira ID（Mira Cloud 账号）现有界面；
  Mobile 不再写死云 Pi 名称、图标、抽屉类别或独立授权 URL。
- Mira ID 已授权后，抽屉入口使用服务目录返回的 `appName` / `appIconUrl` 展示应用名称与
  独立小头像；目录缺失元数据时回退为产品名「烤派」与通用图标。
- 手机端用户可见的「云 Pi」/「云端应用」字样全部改名为「烤派」（含标题、按钮、确认框、
  错误与空状态提示、无障碍标签、会话来源标签及测试断言）；历史 MOB-128/129 任务卡不改。

## 实现位置

- `src/session/CustomDrawer.tsx`：移除写死的 `cloud-pi` /「云 Pi」类别；仅在 Mira ID
  授权后展示由目录元数据驱动的烤派入口，品牌头像复用 `loadPluginBrandIcon`。
- `src/cloud/cloudAppEntry.ts`：单一入口投影，目录有名称/图标时原样呈现，缺失时回退为
  「烤派」，未授权返回空入口。
- `src/cloud/useCloudAppEntry.ts`：根据 Mira Cloud 登录状态读取授权绑定，并在挂载与回到
  前台时强制刷新目录，授权后入口自动出现；账号切换或退出时立即隐藏。
- `src/screens/CloudPiScreen.tsx`：标题与应用文案改用同一份目录元数据或回退为「烤派」；
  移除独立「去授权云 Pi」按钮、硬编码授权 URL 与 `Linking.openURL`，未授权时引导前往
  Mira Cloud。
- `src/cloud/cloudPiCredentials.ts`：移除不再使用的 `CLOUD_PI_BINDING_URL`，用户可见错误
  文案统一为「烤派」；OAuth/ticket 解析与会话运行时逻辑保持不变。
- `src/cloud/cloudPiRuntime.ts`、`src/chat/chatSessionState.ts`、`src/screens/ChatScreen.tsx`、
  `src/screens/SessionListScreen.tsx`、`src/screens/SessionSwipeRow.tsx`、
  `src/session/SessionKindIcon.tsx`：用户可见「云 Pi」/「Mira Cloud Pi」文案改为「烤派」。

## 验证

已执行：

- `npx tsc --noEmit`：通过。
- `npm run lint -- --quiet`：通过（0 errors）。
- `npx jest --runInBand`：233 suites / 2118 tests 通过。
- `src/cloud/cloudAppEntry.test.ts`：覆盖目录名称/头像投影、缺失元数据回退「烤派」与未授权隐藏。
- `src/session/CustomDrawer.test.tsx`：覆盖未授权不显示入口、退出登录不请求目录、目录元数据
  名称与头像渲染、回退「烤派」、前台返回刷新及点击进入现有云端会话界面；确认抽屉无硬编码
  「云 Pi」类别。
- `src/screens/CloudPiScreen.test.tsx`、`src/cloud/cloudPiCredentials.test.ts`：覆盖未授权仅
  引导 Mira Cloud、无独立授权入口/URL、回前台复查、目录元数据标题展示与用户可见「云 Pi」
  文案清零。
- 源码全量检索确认：`src/` 内不再存在用户可见的「云 Pi」/「云端应用」/「Mira Cloud Pi」中文文案，
  仅保留测试中的负向断言与内部英文错误信息。

未完成：

- 未运行模拟器 / 真机，未提供未授权态与已授权态截图或录屏；Android / iOS UI 实机验证留待
  设备环境确认。
- 真实 Mira ID 已授权目录值与品牌图标资源属于上游注册数据，本卡不在手机端写死补偿。

## 维护者修复（v0.5.10-dev）

初版把抽屉入口改为"未授权即隐藏"并移除了浏览器授权按钮，导致已登录 Mira ID 但目录未返回
绑定（或授权失效）的用户既看不到入口、也找不到授权界面。修复如下：

- `src/cloud/useCloudAppEntry.ts`：抽屉入口始终可见；已授权时用目录 `appName` / `appIconUrl`
  覆盖名称与头像，未授权或未登录时回退显示产品名「烤派」与通用图标，点击进入烤派页面。
- `src/screens/CloudAccountScreen.tsx` 新增 `src/screens/CloudAppAuthorizationSection.tsx`：
  在 Mira Cloud 账号页（`我的 Mira`）的「云端应用」区块展示烤派授权状态，未授权时提供
  「去 Mira ID 授权烤派」按钮，打开 `CLOUD_PI_BINDING_URL`（`/oauth/start`）完成唯一授权入口；
  回到前台自动强制刷新目录，授权成功后显示「已授权」。
- `src/cloud/cloudPiCredentials.ts`：恢复导出 `CLOUD_PI_BINDING_URL`，仅由 Mira Cloud 账号页
  使用。
- `src/screens/CloudPiScreen.tsx`：页面重新获得焦点时强制重读目录，未授权时引导前往
  Mira Cloud 的「云端应用」完成授权。
- 测试：`CustomDrawer.test.tsx` 更新为入口常驻与目录元数据刷新；`CloudAccountScreen.test.tsx`
  新增授权入口、打开授权页与回前台复查断言；`CloudPiScreen.test.tsx` 保持未授权引导 Mira Cloud。
- 版本 bump 到 `0.5.10`（`package.json`、`package-lock.json`、iOS `project.pbxproj`、`Info.plist`）。

## 维护者修复（v0.5.11-dev）：授权页应用内闭环

`0.5.10` 通过系统浏览器打开 `CLOUD_PI_BINDING_URL`，Mira ID 授权成功后回调落在烤派网页版，
浏览器停留在 Web 端不会自动切回 Mira。修复：

- `src/screens/CloudAppAuthorizationSection.tsx`：授权改为应用内全屏 `Modal` + `WebView`
  （`react-native-webview`）加载 `CLOUD_PI_BINDING_URL`；Mira ID 授权回调完成跳回
  `CLOUD_PI_PUBLIC_ORIGIN` 根路径时自动关闭授权页并强制刷新目录，授权成功即留在 Mira；
  失败回调（`login_error` / callback `error`）关闭并给出“授权未完成，请重试”提示。
  授权弹层带“关闭授权页”按钮，可随时取消。
- `src/screens/CloudAccountScreen.test.tsx`：覆盖授权 WebView 打开、成功回调自动关闭并刷新
  为已授权；保留回前台复查断言。
- 版本 bump 到 `0.5.11`。

## 维护者修复（v0.5.12-dev）：修正目录匹配的 appId

线上 `https://pi.6260381.xyz/.well-known/mira-application` 的实际 `appId` 是
`app-cloud-pi-6260381`，`cloud-pi-6260381` 是 OAuth `clientId`。Mira ID 目录条目的
`definition.appId` 来自 manifest `appId`，而 `cloudPiCredentials.ts` 一直按
`CLOUD_PI_APP_ID = 'cloud-pi-6260381'` 过滤，导致即使账号已完成授权、目录已有
`conversation` grant，`resolveBinding()` 仍返回 `not_bound`，界面误报“授权未完成”。

- `src/cloud/cloudPiCredentials.ts`：`CLOUD_PI_APP_ID` 改为 `app-cloud-pi-6260381`，
  并注释区分 manifest `appId` 与 OAuth `clientId`；凭证请求继续使用目录条目返回的
  `entry.definition.appId`，无需其它改动。
- `src/cloud/cloudPiCredentials.test.ts`、`src/cloud/cloudAppEntry.test.ts`、
  `src/mcp/accountServiceRegistry.test.ts`：fixture 改为真实目录形状。
- 与下面的自动发现方案一并随 `0.6.0` 发布。

## 手机端改为 Mira ID 自动发现多台烤派（v0.6.0-dev）

产品口径变更：登录 Mira ID 后自动识别接入 Cloud Auth 的云智能体（cloud-pi 的 `conversation` 非 MCP
服务），无需任何独立授权；0 台接入不显示入口，N 台接入在左侧“远程连接”上方显示 N 个烤派，每个入口
指向对应服务器的会话与记忆。

- Cloud Auth：新增 `GET /v1/cloud-agents`（PR cloud-auth#260），对已登录账号幂等自动授予所有已登记启用
  实例的非 MCP mobile 云智能体服务，遵守显式 revoke，manifest 修订时递增 revision；`GET
  /v1/application-services` 与 MCP 插件 grant 模型不变。
- 手机端 `cloudPiCredentials.ts`：按 `cloud-agents` 目录解析全部会话型云智能体（不再硬编码单一 appId /
  origin），`resolveAgents()` 返回 0/1/N 台；`acquireForAgent(appId)` 为指定服务器申请新的 Mira ID 实例票。
- `useCloudAppEntry.ts` 改为 `useCloudAppEntries()`：登录后、回到前台时读取目录；`CustomDrawer` 按
  `appId` 在“远程连接”上方渲染每个烤派入口，0 台时整项隐藏；目录里的 `appName`（遗留 `Mira Cloud Pi`
  名称映射为“烤派”）与 `appIconUrl` 用作名称和头像。
- `CloudPiRuntime` 为多服务器会话 ID 增加 `cloud-pi::<appId>::<resource>::<conversationId>` 作用域；
  `runtimeRegistry` 维护每个 appId 的独立 runtime，按会话 ID 路由聊天/删除，`listSessions('cloud-pi')`
  聚合全部已接入服务器；聊天冷恢复也能从会话 ID 还原目标服务器。
- `CloudPiScreen` 接收 `appId` 参数，只展示对应服务器的会话与跨会话记忆；未接入/未找到/网络失败分别给出
  明确状态，不再出现“授权/重新授权”界面；`CloudAccountScreen` 移除“云端应用”授权区块。
- 测试：重写 `cloudPiCredentials.test.ts`、`cloudAppEntry.test.ts`、`CloudPiScreen.test.tsx`，更新
  `CustomDrawer.test.tsx`；保留 `not.toContain('云 Pi')` 负向断言。
- 版本 bump 到 `0.6.0`。
