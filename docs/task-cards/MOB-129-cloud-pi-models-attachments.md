# MOB-129 云 Pi 对话页：模型切换与附件插入

## 合同

- GitHub Issue：`uichat-mira/mira-mobile#482`（`[MOB-129]`）。
- 服务端契约：`uichat-mira/cloud-pi` `docs/architecture/conversation-and-memory-v1.md` 与
  `docs/architecture/model-registry-v1.md`（`dev`，AGT-126 / AGT-127）。
- Mobile 只消费 `GET /v1/models`、`PATCH /v1/conversations/:id`（`modelId`）、
  `POST /v1/conversations/:id/attachments`（multipart）与消息提交中的 `attachmentIds`；
  不新增接口，不提交 Provider Key、base URL 或客户端历史。

## 实现位置

- `src/cloud/cloudPiRuntime.ts`：模型列表 / 会话 `modelId` 选择、附件 multipart 预上传、
  上传进度与取消、`attachmentIds` 提交、`truncatedAttachmentIds` 标记、上传错误文案。
  上传前按服务端 allowlist 校验 PNG/JPEG/WebP 与 TXT/Markdown/CSV/JSON，单文件 8 MB、
  文本 2 MB。文本与图片内容只保留在当前进程内，不写入本地持久存储。
- `src/runtime/conversationRuntime.ts`、`src/runtime/conversationModelSelection.ts`：
  通用会话模型选项与 attachment upload 扩展点。
- `src/chat/useComposerControls.ts`：cloud-pi 复用 composer 模型选择器；选择写入会话并刷新
  当前选中项，失败保留原选择并暴露错误。
- `src/chat/ChatComposer.tsx`：模型菜单、切换提示、上传进度 / 失败重试、无视觉模型禁用
  图片与拍照入口。
- `src/screens/ChatScreen.tsx`：附件预上传、上传取消、发送门禁、失败气泡保留、云 Pi 图片
  入口能力判断；重试复用已上传附件 id。
- `src/chat/MessageAttachments.tsx`、`src/chat/ChatMessagePresentation.tsx`：当前进程内的
  图片缩略图 / 全屏预览、文件名与大小、文本附件截断提示。历史接口不返回附件元数据，
  重启后仅保留消息文本。

## 验证

已执行：

- `npx tsc --noEmit`：通过。
- `npx jest --runInBand`：231 suites / 2108 tests 通过（实现阶段）。
- `npx eslint`（改动文件）：0 errors（仓库既有 warnings）。
- `cloudPiRuntime.test.ts` 覆盖 `GET /v1/models`、会话模型切换、i18n 错误映射、multipart
  上传进度、已上传 id 复用、`attachmentIds` 与截断标记。
- `useComposerControls.cloudPi.test.tsx` 覆盖模型列表选择成功与失败回退。
- `ChatComposer.test.tsx` 覆盖无视觉模型禁用图片、上传进度 / 失败重试与发送门禁。

未完成：

- Android 华为 P30 真机截图 / 录屏：模型切换、图片问答、文件问答、失败态。
- 脱敏网络记录：`GET /v1/models`、`PATCH` 会话、附件上传、消息发送。
- iOS 无可用设备，未验证。
- 依赖服务端 `agt-126` / `agt-127` 在真实 Cloud Auth 短票与 owner-gateway 路由下闭环；
  客户端不在目录不可确认时伪造模型或附件成功。
