# MOB-128 云 Pi 专属入口：抽屉入口、绑定引导与多轮会话/记忆界面

## 合同

- GitHub Issue：`uichat-mira/mira-mobile#480`（`[MOB-128]`）。
- 服务端契约：`uichat-mira/cloud-pi` `docs/architecture/conversation-and-memory-v1.md`（`dev`，PR #76 / `8394ffd`）。
- 入口只针对 Pi；绑定采用方案 A：系统浏览器打开 `https://pi.6260381.xyz/oauth/start`，回到前台后重新读取 Mira ID 目录，不新增原生 OAuth 回调。

## 实现位置

- `src/cloud/cloudPiCredentials.ts`：Mira ID 登录态校验、`conversation` 服务目录匹配、每次 run 重新申请实例短票。复用 `accountServiceRegistry`，页面不直接取票。
- `src/cloud/cloudPiRuntime.ts`：`cloud-pi` ConversationRuntime。会话列表 / 历史 / 删除、追加消息、Ask SSE 复用、`seq` 去重、断线重连重取短票、`EVENTS_EXPIRED` 终态补偿、取消、记忆列表 / 删除。
- `src/runtime/runtimeRegistry.ts`：正式注册 `CloudPiRuntime`；`cloud-pi` 与会话筛选、删除路由分离。
- `src/types/index.ts`、`src/runtime/conversationRuntime.ts`：`SessionSource` / `RuntimeKind` 增加 `cloud-pi`。
- `src/session/CustomDrawer.tsx`：抽屉新增「云 Pi」专项入口；抽屉最近列表可读取 `cloud-pi` 来源。
- `src/screens/CloudPiScreen.tsx`：未登录 / 未绑定 / 目录不可确认 / 已绑定四种状态；方案 A 授权引导与回前台复查；会话列表、新建对话、跨会话记忆列表与删除。
- `src/screens/ChatScreen.tsx`、`src/screens/AgentChatScreen.tsx`：`cloud-pi` 走普通 Chat 生命周期，不进入 Remote Agent overlay；删除入口与历史错误提示按 Pi 语义显示。
- `src/mcp/accountServiceRegistry.ts`：目录解析接受 `mcp` / `http` / `agent` 声明；MCP 绑定仍只消费 `type=mcp` + `protocol.name=mcp` 的条目。

## 验证

已执行：

- `npx tsc --noEmit`：通过。
- 全量 `npx jest --runInBand`：231 suites / 2100 tests 通过。
- `npm run lint`：0 errors（仓库既有 warnings）。
- `JAVA_HOME=/usr/lib/jvm/temurin-17-jdk-amd64 ./gradlew :app:assembleDebug -x lint --no-daemon`：`BUILD SUCCESSFUL`，生成 `android/app/build/outputs/apk/debug/app-debug.apk`（JDK 25 的首次尝试在 CMake configure 处受工具链限制失败，非代码错误）。
- 版本位点：`package.json`、`package-lock.json`、iOS `Info.plist`、`project.pbxproj` 更新为 `0.5.8`；Android `versionName` 仍由 `package.json.version` 驱动。

未完成：

- Android 华为 P30 真机绑定、两轮上下文、飞行模式恢复、取消与记忆删除证据。
- iOS 无可用设备，未验证。
- 服务端 `OPS-059` 目录透传与 owner-gateway 短票路由依赖外部环境；若目录暂不可见，客户端停留在明确的未绑定 / 不可确认引导态，不伪造连通。
