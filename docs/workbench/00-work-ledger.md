# Mira Mobile Work Ledger（历史台账，不再作为当前任务状态）

更新时间：2026-09-12（Asia/Shanghai）

> 历史台账：此文件头部仍标注 2026-09-12，后续行也曾追加其他日期的记录；这些状态不再反映当下进度。当前任务合同和验收结论以 [mira-mobile GitHub Issues](https://github.com/uichat-mira/mira-mobile/issues) 为准。

状态语义统一为：

`TODO`：尚未开始；`DOING`：正在施工；`REVIEW`：代码或文档已落地，仍有评审、联调或人工验收；`PASS`：已有完整验收证据。

| ID | Task | Status | Evidence / Next action |
| --- | --- | --- | --- |
| MOB-001 | 线程与项目数据契约确认 | PASS | Repository contract and tests |
| MOB-002 | 项目列表页 | REVIEW | Code complete; real MOB-010 integration |
| MOB-003 | 项目详情页 | REVIEW | Code complete; real MOB-010 integration |
| MOB-004 | 项目线程层级导航 | REVIEW | Device regression |
| MOB-005 | 线程类型视觉区分 | PASS | Automated coverage |
| MOB-006 | 真实线程状态与验收 | REVIEW | Platform/device acceptance |
| MOB-007 | 本机线程置顶 | PASS | Device-local pin tests |
| MOB-008 | 本机未读状态 | PASS | Device-local unread tests |
| MOB-009 | 简化桌面配对页 | PASS | PR #27 squash-merged as `7fae641`; 真机五路径于 2026-09-04 在真实 Mira Desktop + 真实 Android/iOS 设备上全部通过（路径 1/3/5 由 MOB-036 同批次真机 smoke 顺验覆盖，路径 2/4 由本次独立真机跑验证）；从「有条件完成」升级为「完全完成」 |
| MOB-010 | Desktop Remote 合同收口 | REVIEW | Desktop pairing integration |
| MOB-011 | 0.2.0 会话交互回归修复 | REVIEW | 0.2.1 device regression |
| MOB-012 | Agent 手机审批闭环 | REVIEW | PR #57; Desktop + Android/iOS integration |
| MOB-013 | 会话媒体与附件读取 | REVIEW | PR #58; device/Host media smoke |
| MOB-014 | 会话手机工具 | REVIEW | PR #62; Share Sheet and long-session smoke |
| MOB-015 | 设备设置与连接收口 | REVIEW | PR #54; device settings/re-pairing |
| MOB-016 | 拾言插件入口与任务壳 | REVIEW | PR #55; unified Shiyan smoke |
| MOB-017 | 拾言录音与本地恢复 | REVIEW | PR #56; 40-minute recording/restart recovery |
| MOB-018 | 拾言 Cloud 基础与上传闭环 | REVIEW | Cloud foundation; real resources/secrets |
| MOB-019 | 拾言 STT / Transcript | REVIEW | Cloud PR #3; real Provider smoke |
| MOB-020 | 拾言 LLM 整理与 AI 调整 | REVIEW | Cloud PR #6; CI/review/merge pending |
| MOB-021 | 拾言 Mobile 结果 / Final Draft / 历史 | REVIEW | Mobile PR #63; real Cloud/device smoke |
| MOB-022 | 拾言 GitHub Destination | REVIEW | Core merged; public route wiring pending |
| MOB-023 | 拾言 E2E 验收与加固 | REVIEW | **验收中**；上游 MOB-016～022 的主要实现已落地，2026-09-07 启动三仓 E2E / Android+iOS 真机长录音 / 真实 Provider / 失败恢复 / GitHub Destination 验收；本卡不再承担新增产品功能，未通过项回流对应实现卡 |
| MOB-024 | Mobile 新建会话与动态 Remote Capability | REVIEW | Desktop #88 / Mobile #65; cross-device smoke |
| MOB-025 | 线程右滑操作与 Drawer 置顶分组修复 | PASS | PR #83 merged as `01fd9575`; PanResponder replaced by native horizontal ScrollView; final CI + OpenCode Review green; product owner completed Android real-device dogfood on 2026-09-05: all 8 acceptance items (左滑呼出置顶/删除 / 已置顶左滑取消置顶 / 收起不阻塞滚动与点击 / 删除确认取消成功失败 / Drawer 置顶独立分组在 Recent 上方 / 较旧置顶不被上限裁掉 / 取消置顶回 Recent / 重启 pin 持久化) passed |
| MOB-026 | 全局搜索命中消息正文 | REVIEW | Code `e628d5a`; long-session/degraded smoke |
| MOB-027 | 设置页插件入口恢复可用 | PASS | Code `327b2e4`; device entry regression accepted by product owner on 2026-09-01 |
| MOB-028 | 关于页版本更新检查与确认下载 | PASS | Original About UI/interaction work completed; MOB-028A/B replaced release-source semantics with branch-isolated R2 truth + same-channel versioned signed APK runtime update path; both subcards PASS |
| MOB-028A | R2 分支发行真相与 Manifest | PASS | PR #82 merged as `34b7eee`; dev `0.2.11-dev` manifest generated; signed APK checksum verified; R2 publish log confirmed `Published R2 release truth: dev/0.2.11` |
| MOB-028B | R2 分支隔离更新客户端 | PASS | PR #84 squash-merged as `d8134ba`; Typecheck/Lint/Jest green; latest OpenCode review found no P0-P2; same-channel R2 manifest/versioned APK validation covered; product owner accepted PASS on 2026-09-02 |
| MOB-029 | 拾言确认页播放器 / 场景 Action Sheet / Cloud 配置入口 | PASS | Product owner conditionally accepted on 2026-09-01; code `24513fb`; product owner confirmed all 9 card validation smoke items passed on 2026-09-03; Audio Player visual/component debt moved to MOB-031 |
| MOB-030 | 拾言首页与统一记录入口 | PASS | PR #86 squash-merged as `6065260`; product owner completed real-device acceptance on 2026-09-04: all 8 acceptance items (唯一主 CTA / 场景 Sheet / 全部记录聚合 / 去重 / 生命周期导航 / Stage 失败非整体失败 / 无网保留本地 / 单一 Design Token) passed |
| MOB-031 | 拾言确认页主次交互收口 | PASS | PR #87 squash-merged as `f4fdde4`; reusable AudioPlayer + full-track seek + single primary CTA landed; CI and OpenCode review green; product owner completed visual/real-device acceptance on 2026-09-03: acceptance items 1-10 all passed and item 11 MOB-029 playback/scene regression guard confirmed |
| MOB-032 | 拾言结果优先 Review / Final Draft | PASS | PR #88 squash-merged as `2741181`; product owner completed real-device acceptance on 2026-09-04: all 9 acceptance items (result-first 层级 / 展示优先级 / AI candidate 语义 / 人工稿保护 / Final Draft dirty-state 与保存 / Transcript 只读与失败保护 / processing 不伪造 / 文案用户化) passed; 验收中发现列表与详情状态不一致的独立 bug 另立 issue #95 跟踪（Cloud 修复 PR mira-shiyan-cloud#8 待合并），不影响本卡验收要点 |
| MOB-033 | 拾言处理详情与单阶段失败恢复 | REVIEW | **待真机验证**；PR #89 squash-merged as `680de12`; Typecheck/Lint/Jest, Android debug, iOS simulator/unsigned device builds all green; two latest OpenCode review attempts timed out without verdict; real Android/iOS + real dev Cloud retry/upload-recovery smoke required before PASS |
| MOB-034 | 拾言低频入口 / Share / Delivery / Token 收口 | REVIEW | **待真机/真实服务验证**；PR #91 squash-merged as `eb5f90a`; current-head Typecheck/Lint/Jest, Android debug, iOS simulator/unsigned iPhone/IPA build all green; OpenCode review was cancelled without verdict; verify Android/iOS More Sheet + system Share Sheet, real GitHub Delivery/canonical URL, retention changes, and light/dark UI before PASS |
| MOB-035 | 远程连接状态诊断与会话错误分层 | REVIEW | **待真机验证**；PR #92 squash-merged as `0d5f2c6e`; final-head Mobile CI fully green; OpenCode review cancelled without verdict after prior Codex P2 was fixed and resolved; Android state matrix + iOS equivalent smoke required before PASS |
| MOB-036 | 桌面配对入口与授权 Bottom Sheet 收口 | PASS | PR #90 squash-merged as `40a57227`; product owner completed real-device acceptance on 2026-09-04: all 5 acceptance paths (扫码→Sheet→关闭 / 扫码→提交→批准→Toast→首页 / 粘贴→Sheet→提交 / Desktop 拒绝 / 请求过期) passed; 与 MOB-009 同批次升 PASS，两卡真机 5 路径互为佐证 |
| MOB-037 | Mobile 双入口与 Local Provider Agent Runtime | DOING | 阶段 A + 阶段 1 + 阶段 B 基础、MOB-041 Tool Gateway、MOB-042 Local Agent Loop UI 与 MOB-043 Host / Pi 持久运行时均已完成；仅剩 MOB-044 真机/真实服务总验收 |
| MOB-038 | Local Provider 多配置与选定 Provider 新建对话 | REVIEW | 2026-09-06 代码完成；多 Provider upsert/remove、独立 Key、选定 Provider 创建会话、聊天头部来源展示与删除保护已自动化验证；Android arm64-v8a debug 构建通过；待 Android / iOS 功能验收 |
| MOB-039 | 双入口来源选择与统一新建会话 | REVIEW | 2026-09-06 代码与自动化验证完成；主列表来源菜单、Drawer 双来源展示与统一新建入口待 Android / iOS 功能验收 |
| MOB-040 | 本地对话可靠发送与重试 | REVIEW | 2026-09-06 代码与自动化验证完成；本地消息幂等写入、取消/超时语义与失败重试待 Android / iOS 功能验收 |
| MOB-041 | Tool Gateway / MCP 协议与凭据合同确认 | PASS | Host PR #117 squash-merged as `576f9cb2`；Mobile PR #103 squash-merged as `c7288610`；paired Mira Host Remote Gateway -> Harness / External MCP 合同、独立 `tools:*` scope、Agent exposure、owner + exact inputHash 审批、真实 cancel、旧设备不静默扩权、Provider Key 隔离与真实 `RemoteToolGatewayClient` Adapter 已落地；Host review/Branch Policy 通过，Mobile final-head Typecheck/Lint/Jest 400/400 通过；真实设备/服务矩阵归 MOB-044 |
| MOB-042 | 本地 Agent Loop UI 与运行状态呈现 | PASS | PR #104 squash-merged as `2af3099a`；同一 ChatScreen 已完成本地会话 Agent 开关持久化、tool requested/running/result、approval-required/resolved、手机 approve/reject、取消/App 挂起/离开前台/超时/结果截断与错误状态；补齐 local/remote 路由区分、run-token 审批隔离、旧 Provider client 取消及 approval uncertain 语义；final-head Typecheck/Lint + Jest 67/67 suites、416/416 tests 全绿，维护者自审无 P0-P2；Android/iOS 真机与真实 Host/Provider/Gateway 矩阵集中归 MOB-044 |
| MOB-043 | Host / Pi 持久运行时适配 | PASS | 2026-09-07 维护者自审收口；Host durable Run/cancel/approval-resume 与 Mobile canonical replay/observer 生命周期已闭环，真机矩阵归 MOB-044 |
| MOB-044 | 双入口真机验收与发布加固 | DOING | 2026-09-12 Android 真机 1-a/1-b/2/3/4/9/10/11 PASS；5 FAIL（Provider HTTP 错误映射：`openAiCompatibleClient.ts:368` 统一 `PROVIDER_REQUEST_FAILED` 不区分 401/403/404/429/5xx，UI 层收不到正确 status 做可执行下一步）；6/7/8 需 Mira Host + Tool Gateway；iOS 全 11 条待真机；iPad AppIcon 缺口 OPEN DECISION；R2 Release Truth 待总验收后 bump version |
| MOB-045 | Local Provider 会话生命周期闭环 | REVIEW | PR #99 squash-merged as `1062e0c2`；单会话本地删除、RuntimeRegistry Local/Remote 路由、设备本地 pin/read 清理及 Provider 删除解锁已落地；CodeRabbit 两项数据完整性/路由问题已修复并确认；Typecheck/Lint/Jest + Android debug build 通过；Android/iOS 真机删除与 Provider 解锁验收挂 MOB-044 |
| MOB-046 | OpenAI-compatible URL / SSE / Tool Call 兼容性修复 | PASS | PR #100 squash-merged as `3ad288da`；Base URL root/`/v1`/`/api/v1` 统一落到单一 Chat Completions endpoint，不再重复 `/v1`；`[DONE]` 不再覆盖已有 `finish_reason`；多 tool-call 按协议 index 聚合并兼容缺 index fallback、交错分片及 id-only→function-only 分片；CodeRabbit 唯一协议问题已修复并确认；final-head Typecheck/Lint/Jest + Android debug build 通过；卡内验收已收口，真实 Provider / 真机矩阵独立归 MOB-044 |
| MOB-047 | Provider API Key 配置 UX 与凭据状态安全修复 | PASS | PR #101 squash-merged as `75dc3fe5`；移除可编辑 `********` sentinel，分离 `hasStoredKey` 与新 Key draft；普通保存保留旧 Key，仅非空新 Key 才替换；显式确认清除；Provider 切换/保存/清除均有异步状态守卫并锁定并发编辑；CodeRabbit 两项 functional finding 已修复；维护者最终自审无新增 P0-P2；final-head Typecheck/Lint/Jest 通过，Android debug APK 已完成构建并进入 artifact upload；原生 secure-store 真机读写继续归 MOB-044。**Follow-up 2026-09-12**：MOB-044 Android 第 5 条真机验收发现 Provider HTTP 错误映射 bug（`openAiCompatibleClient.ts:368` 非 2xx 统一 `PROVIDER_REQUEST_FAILED`，status 未正确传到 UI 层做可执行下一步）。本卡原范围不含 Provider→UI 错误映射；是否扩展 MOB-047 或新建窄修复卡由 owner 决策 |
| MOB-048 | 双链路提交窄范围代码卫生收尾 | PASS | PR #102 squash-merged as `1f3b7938`；删除 Shiyan 死 JSX、`#ddd` 改 semantic border token；`ConversationRuntime.deleteSession` 补齐已有能力并让 Registry 直接委派；新增 Local/Remote filter 行为测试；final-head Typecheck/Lint/Jest + Android debug build/APK upload 通过，iOS simulator 亦通过；最终自审无 P0-P2；broad Conversation/Host/App refactor 继续 deferred |
| MOB-050 | 设置 → 存储 真实功能与真机验收 | PASS | PR #164 已合入；2026-10-03 Huawei P30 / EMUI 12 作者侧真机覆盖入口、占用/刷新、已提交录音清理、草稿保留、清空 UI 后 Provider/Key/Host 配对保留、深色模式与杀进程重开持久化核心路径；2026-10-04 维护者按当前 Android-primary 验收合同接受该证据并收口。读取失败注入与 iOS 真机未执行，作为已记录非阻塞 validation gap，不冒充 PASS 证据。 |
| MOB-052 | 设置 → 电子邮件 真实功能与真机验收 | REVIEW | 设置页「电子邮件」行历史上是无 actionId 的占位（PR #151 同 MOB-050 / MOB-051 一并记录，本卡为本批最后一例占位升级）。`SettingsRow` 检测到无 actionId 时整行 disabled 并隐藏 chevron，按下无任何响应。本卡升级为真实功能：通过 `Linking.openURL('mailto:...')` 唤起系统邮件客户端；2026-10-04 MOB-064 删除原个人反馈地址并改由共享 `PUBLIC_FEEDBACK_EMAIL` 驱动，当前目标邮箱 `hello@tomz.io`；无 handler 时弹 Alert 提示用户手动发件，避免「按了按钮没反应」；无新增原生依赖，不动协议 / 凭据 / Host / Provider 边界。`docs/task-cards/MOB-052-email-contact-mailto.md` 列 Android 真机 + iOS 真机验收用例（入口可达、唤起、主题/正文留空、卸载邮件客户端后的兜底、多次连按、外观联动、飞行模式、字段恒定 10 项）。Typecheck/Lint/Jest + 双平台 CI 在 PR #151 跑通；最终真机交互验收挂 MOB-052 任务卡。**路由说明**：用户原始指令目标仓库为 `uichat-mira/uichat-mira-mobile`，本次实际推送仓库为 `uichat-mira/mira-mobile`（当前 token 仅在此仓有 push 权限；两仓 dev 头 SHA 相同），合入 dev 后按 Mira 同步流程把同一 commit SHA 带回 `uichat-mira-mobile` 的 dev；2026-10-03 Android 真机（P30 / EMUI 12）补验收：入口与真实邮件客户端唤起已确认；当前关键缺口仅为收件人预填尚未核对。no-handler / iOS 真机不再作为当前 0.3.x 人工硬门槛，相关缺口以自动化 / validation gap 记录；维持 REVIEW 待补 Android 核心确认；完整记录见 PR #159（2026-10-03 评论） |
| MOB-055 | 设置 → 报告错误 mailto 反馈通道 | PASS | PR #167 已合入；Huawei P30 / EMUI 12 作者侧真机已确认入口、按钮状态、真实邮件客户端唤起、草稿持久化、假摇一摇移除与深色模式。2026-10-04 维护者显式接受收件人/主题/正文三要素未逐项人工核对、no-handler / developer-only / iOS 真机未执行等 validation gap，并判定本卡 PASS。公共反馈地址已由 MOB-064 / PR #193 统一为 `hello@tomz.io`；MOB-064 仍独立跟踪单一真相源。 |
| MOB-057 | 设置 → 通知基础能力与真机验收 | PASS | 2026-10-04 维护者正式验收关闭。Redmi K70 / HyperOS 真人验收先发现原“只跳系统页”实现为空壳并触发产品修正；PR #194 已补 Android POST_NOTIFICATIONS + mira_messages channel + runtime permission + 测试通知 + 点击回 Mira，iOS UserNotifications 权限 / 本地测试通知与独立通知设置页，并 squash 合入 dev（c516c4d）。final PR head 14be935：Typecheck/Lint/Jest、Android debug、iOS Simulator、iOS unsigned device/IPA、Mira Gate 全绿。当前尚未形成供维护者安装的正式打包候选，因此不声称新实现已完成 Redmi K70 最终安装包复验；维护者接受为非阻塞 release-smoke gap，下一次正式打包只做回归，不重新打开本卡。AI / Agent 回复完成通知、FCM/APNs、后台 Agent / Host push 均不在本卡 |
| MOB-064 | 统一 Mobile 公共反馈邮箱 | DOING | 删除旧个人邮箱内容；设置「电子邮件」与「报告错误」统一使用共享 `PUBLIC_FEEDBACK_EMAIL = hello@tomz.io`；报告 mailto 单测直接固定收件人；真人验收仅要求 Android 两个入口各核对一次收件人，不重复 MOB-052/MOB-055 全量矩阵 |

| MOB-056 | 设置 → 常规偏好页与真机验收 | REVIEW | feat/general-settings PR 进入 review；默认会话来源、启动恢复上次会话、文本大小（重启完全生效）、触感反馈、启动自动检查更新五项设备本地偏好；新增 KV mira.mobile.general.v1 / mira.mobile.last-opened-session.v1；本地 Typecheck/Lint/Jest 全绿；真机验收以 Android 核心体验为主，重点含启动恢复 / 文本缩放 / 触感反馈；iOS 普通共性路径不设真机硬门槛，详见 docs/task-cards/MOB-056-general-settings-device-acceptance.md |
| MOB-126 | 设置 → 存储 会话图片与文件缓存统计与清理 | REVIEW | 会话媒体不由 App 主动落盘（图片走平台图片缓存、附件查看时临时读取、composer 附件仅在内存），因此新增 `src/media/conversationMediaCache.ts` 封装「平台缓存层」的真实占用与清理，并在 `src/storage/deviceStorageUsage.ts` 增加 `conversationMediaBytes` 与 `conversation-media` 分类；`StorageScreen` 增加分类行与「清理会话图片与文件缓存」维护行，原生模块缺失或读失败时明确禁用而不报 0。Android 新增 `MiraMediaCacheModule` 统计并删除 `cacheDir/image_cache`（Fresco 默认磁盘缓存，不含 http-cache、不触碰 filesDir）；iOS 新增 `MiraMediaCache` pod 统计 `NSURLCache.sharedURLCache.currentDiskUsage` 并 `removeAllCachedResponses`。自动化：Typecheck 通过、改动文件 ESLint 0 error、`conversationMediaCache` + `deviceStorageUsage` 35/35、全量 Jest 2037 passed（1 例 `SessionListScreen` 既有超时抖动，单独复跑 16/16 通过）。真机交互验收矩阵见 `docs/task-cards/MOB-126-storage-conversation-media-cache.md`；未完成 Android / iOS 真机验证前不得标 PASS。**Follow-up 2026-12-09**：真机反馈「上传图片后按钮仍为灰色」。核实为统计口径缺陷——`react-native-image-picker` 把选中的图片写在 `cacheDir` 根目录（`rn_image_picker_lib_temp_<uuid>.<ext>`，见该库 `Utils.createFile`），iOS 写在 `NSTemporaryDirectory` 的 `UUID.<ext>`，而原实现只统计 `cacheDir/image_cache` 与 `NSURLCache`，因此本地选图 / 拍照产生的文件完全漏计。已扩展：Android 按 `rn_image_picker_lib_temp_` 前缀精确匹配统计与删除（不整目录删除、不含 http-cache）；iOS 按标准 UUID + 图片扩展名匹配临时目录文件。文案同步改为说明「含看过的会话图片与本地选图的临时图片」 |
| MOB-082 | Who You 邮箱客户端接线（读信 + 草稿确认发送） | TODO | 服务端契约由 `uichat-mira/who-you` S1–S4 拥有；Mobile 只新增 `src/whoYou/` 适配层、邮箱/线程/正文/附件页面、草稿确认与发送编排、错误码用户态；确认凭证仅内存持有，不落盘不进日志；首版不做离线缓存；与既有 cloud / security / Host 行为并存不改；真人验收需真实 Cloud 账号 + 已部署 Who You，详见 docs/task-cards/MOB-082-who-you-mail-client.md |

## Deferred Engineering Governance

> 口径更新（2026-09-05）：原先的 Draft 设计议题已正式升级为 `MOB-037`。下方如仍保留“暂不分配新的 `MOB-*` 编号”的历史说明，以本更新和 `MOB-037` 正式任务卡为准；后续实现、协议确认和验收证据统一回写 `MOB-037` 与本台账。

### MOB-037 设计登记

- [MOB-037：Mobile 双入口与 Local Provider Agent Runtime](../task-cards/MOB-037-mobile-dual-entry-local-provider-agent-runtime.md)：**DOING**（阶段 A + 阶段 1 最小 UI 接线）。
- 设计附件：[Mobile Dual-Entry and Local Provider Agent Runtime Design](../remote-access/local-provider-agent-runtime-design.md)。
- 阶段 A、阶段 1 最小 UI 接线和阶段 B 基础 Loop 已落地；MOB-041 已补齐真实 Tool Gateway / MCP 合同与 Mobile Adapter，MOB-042 已补齐 Local Agent Loop UI、手机审批和前台运行状态闭环，MOB-043 已补齐 Host / Pi 持久运行时与 canonical replay。当前剩余缺口仅为 MOB-044 跨端真实验收证据。

后续正式任务卡中，MOB-041、MOB-042、MOB-043 已 PASS；MOB-044 负责 Android / iOS 真机验收与发布加固。后续仍不得在移动端猜测未确认的 Host / Pi Runtime 字段。

2026-09-06 维护者在双链路基础提交 `7bc3556` 代码审查后，明确授权立即派出一张**窄范围**卫生卡 MOB-048，用于清理本次提交及直接相邻代码中的死代码、token 违例与明显边界残留。该决定不等于启动此前候选的 Conversation orchestration / Host gateway / App composition broad refactor；后者继续 deferred。

当前治理真相：

- [Mobile Code Health — Initial Assessment](../engineering/mobile-code-health-initial-assessment.md)：记录当前代码卫生初步判断、主要边界问题与候选整治顺序；结论是聚焦高变更边界，不做仓库级重写。
- [Mobile E2E Acceptance Plan](../testing/mobile-e2e-acceptance-plan.md)：记录 `test` 分支触发的 GitHub Actions + Maestro 黑盒 E2E 方向、构建物复用、测试证据、邮件通知和 regression attribution 原则。

MOB-048 必须等待 MOB-045/046/047 合入后重新读取最新 `dev` 与本台账再施工。未来若启动更大的治理批次，仍必须重新读取当时事实，不机械照搬 2026-09-02 初判。

`PASS` 只表示仓库验收证据和必要的产品/机器观察均已完成。`REVIEW` 不得被解释为真实设备、Host、Cloud、Provider 或跨仓端到端已通过。

详细范围、历史证据和跨仓依赖保留在 [`../task-cards/`](../task-cards/) 与对应产品 / 技术设计文档中；这些资料不得与本台账产生相反状态。
