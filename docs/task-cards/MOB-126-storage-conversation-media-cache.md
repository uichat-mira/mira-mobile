# MOB-126：设置 → 存储 会话图片与文件缓存统计与清理

状态：**REVIEW**（代码与自动化证据已就绪，待 Android 真机 + iOS 真机交互验证；不新增协议、不改 Host / Provider 边界）

执行仓库：`uichat-mira/mira-mobile`

基线：`dev @ 460db27`（MOB-050 存储页已 PASS）

## 背景

MOB-050 把「设置 → 通用 → 存储」从占位升级成真实页面，但统计口径只有「客户端键值存储 + 拾言录音文件」。用户在会话中查看图片与附件产生的本地缓存没有任何可见入口，也无法清理。

本卡补上这一层：

- 在分类占用中展示「会话图片与文件缓存」的真实字节数；
- 在维护操作中提供「清理会话图片与文件缓存」。

## 数据面事实（先读，避免把远端数据算成本地）

移动端**不主动把会话媒体落盘**：

- 会话图片由 RN `<Image>` 交给平台图片栈下载并缓存（Android → Fresco 磁盘缓存；iOS → NSURLCache 磁盘缓存）。
- 本地选图 / 拍照会产生临时图片文件：Android 由 `react-native-image-picker` 写在 `cacheDir` 根目录（`rn_image_picker_lib_temp_<uuid>.<ext>`），iOS 写在 `NSTemporaryDirectory`（`<uuid>.<ext>`）。
- 会话附件在查看时临时 fetch 后直接渲染（`readThreadMediaText` / `getThreadMediaRequest`），不写文件。
- composer 里选择的待发送附件保存在内存中（`ChatAttachment.dataUrl` / `text`），发送完成或清空后释放。

因此本卡统计与清理的是**平台缓存 + 选图临时文件**这两层可重建数据，不是「App 自己的会话媒体目录」。

> Follow-up 2026-12-09：首版只统计了 `cacheDir/image_cache` 与 `NSURLCache`，漏掉本地选图临时文件，导致真机上传图片后按钮仍为灰色。已补齐，见下方「实现」与「边界」。

## 实现

- `src/media/conversationMediaCache.ts`：可注入的缓存能力封装。`normalizeMediaCacheUsage` 校验原生返回，缺失 / 负数 / 非数字一律按 0；`isAvailable()` 为 false 时抛错而不是返回 0。
- `src/storage/deviceStorageUsage.ts`：新增 `conversationMediaBytes`（`null` 表示当前构建读不到）与 `conversation-media` 分类，字节数计入 `totalBytes`。
- `src/screens/StorageScreen.tsx`：新增分类行与「清理会话图片与文件缓存」维护行；原生模块缺失或读取失败时明确禁用清理并给出原因，不假装成功。
- Android `MiraMediaCacheModule` / `MiraMediaCachePackage`：统计并删除 `cacheDir/image_cache`（Fresco 默认磁盘缓存），以及 `cacheDir` 根目录下 `rn_image_picker_lib_temp_` 前缀的选图临时文件。两处都可能被重建。
- iOS `MiraMediaCache` pod：统计 `NSURLCache.sharedURLCache.currentDiskUsage` 并 `removeAllCachedResponses`，并对 `NSTemporaryDirectory` 中「标准 UUID + 图片扩展名」的选图临时文件做统计与删除。

## 边界

1. 只统计与清理本机可重建数据，不触碰 Mira Host 上的会话与附件，不删除本地对话消息记录。
2. Android 不清 `http-cache`（不专属会话媒体，计入会让占用虚高），不触碰 `filesDir`；选图临时文件按前缀精确匹配，不整目录删除，避免误删其它库的临时文件。
3. iOS 的 `NSURLCache` 无法按 URL 过滤，汇报的是 App 磁盘网络缓存总量；选图临时文件按标准 UUID 命名精确匹配，其它临时文件不动。
4. 原生模块缺失（旧构建 / Jest 环境）时不展示该类目、禁用清理入口，绝不报 0 字节。
5. 不改协议、不改 Host / Provider 边界、不改本地存储键格式。

## 自动化证据

- `npx tsc --noEmit`：通过。
- `npx eslint`（改动文件）：0 error。
- `npx jest src/media/conversationMediaCache.test.ts src/storage/deviceStorageUsage.test.ts`：35/35 通过。
- 全量 `npm test -- --runInBand`：2037 passed / 1 flaky timeout（`SessionListScreen.test.tsx`，单独复跑 16/16 通过，与本卡改动无关）。

## 真机验收用例

| # | 用例 | 步骤 | 预期 |
|---|---|---|---|
| 1 | 入口与分类行 | 设置 → 通用 → 存储 | 出现「会话图片与文件缓存」行（缓存 > 0 时），副标题带字节数 |
| 2 | 空缓存 | 新装或刚清理后进存储 | 该分类行不出现；维护行显示「暂无可清理的缓存」且清理按钮禁用 |
| 3 | 统计准确性 | 打开含图片的会话并逐张查看 → 返回存储页 → 刷新 | 字节数增加 |
| 4 | 清理 | 点「清理会话图片与文件缓存」→ 确认 | Alert 显示已清理；刷新后该类目消失 / 归零 |
| 5 | 会话不受影响 | 清理后杀进程重开 → 进同一会话 | 会话与消息仍在，图片重新加载成功 |
| 6 | 只清缓存 | 清理后检查「已提交拾言原始录音」计数 | 拾言录音文件未被删除 |
| 7 | 外观联动 | 深色 / 浅色切换后查看本页 | 分类行、按钮、说明卡可读，禁用态清晰 |
| 8 | 刷新并发 | 连续点两次刷新 | 不出现旧结果覆盖新结果（generation guard） |
| 9 | **本地上传图片计入** | 进会话 → 用相册选 1 张图片并发送 → 返回存储页 → 刷新 | 字节数**增加**；「清理」按钮**可点**（不再灰色） |
| 10 | **拍照计入** | 进会话 → 拍照并发送 → 返回存储页 → 刷新 | 字节数增加；清理按钮可点 |
| 11 | **清理后可再次选图** | 执行清理 → 回到会话 → 再次相册选图并发送 | 选图与发送正常，无报错 |
| 12 | **不误删其它临时文件** | 清理后检查其它功能（如拾言录音、分享卡片） | 录音文件与其它临时数据未被删除 |

## Hard Constraints

- 没有真机证据不得标 PASS。
- 用例 4/5 必须以**杀进程重开**为准，仅退出页面不算。
- 用例 9/10 是 2026-12-09 真机反馈的直接回归项（上传图片后按钮曾为灰色），必须验证。
- 不得用「模拟器看起来没问题」替代 Android 真机结论。
- 失败时记录设备型号、系统版本、包来源 commit、复现步骤与截图。

## 结果记录（验收人填写）

设备：＿＿＿＿＿＿

| 用例 | Android | iOS |
|---|---|---|
| 1 入口与分类行 | | |
| 2 空缓存 | | |
| 3 统计准确性 | | |
| 4 清理 | | |
| 5 会话不受影响 | | |
| 6 只清缓存 | | |
| 7 外观联动 | | |
| 8 刷新并发 | | |
