# MOB-130 云端应用入口改由 Mira ID 授权元数据驱动

## 合同

- GitHub Issue：`uichat-mira/mira-mobile#484`（`[MOB-130]`）。
- 手机端云端应用（Cloud Pi）授权入口统一收敛到 Mira ID（Mira Cloud 账号）现有界面；
  Mobile 不再写死云 Pi 名称、图标、抽屉类别或独立授权 URL。
- Mira ID 已授权后，抽屉入口使用服务目录返回的 `appName` / `appIconUrl` 展示应用名称与
  独立小头像；目录缺失元数据时使用中性文案与通用图标。

## 实现位置

- `src/session/CustomDrawer.tsx`：移除写死的 `cloud-pi` /「云 Pi」类别；仅在 Mira ID
  授权后展示由目录元数据驱动的云端应用入口，品牌头像复用 `loadPluginBrandIcon`。
- `src/cloud/cloudAppEntry.ts`：单一入口投影，目录有名称/图标时原样呈现，缺失时中性回退，
  未授权返回空入口。
- `src/cloud/useCloudAppEntry.ts`：根据 Mira Cloud 登录状态读取授权绑定，并在挂载与回到
  前台时强制刷新目录，授权后入口自动出现；账号切换或退出时立即隐藏。
- `src/screens/CloudPiScreen.tsx`：标题与应用文案改用同一份目录元数据或中性回退；移除独立
  「去授权云 Pi」按钮、硬编码授权 URL 与 `Linking.openURL`，未授权时引导前往 Mira Cloud。
- `src/cloud/cloudPiCredentials.ts`：移除不再使用的 `CLOUD_PI_BINDING_URL`，将用户可见
  错误文案改为中性的「云端应用」；OAuth/ticket 解析与会话运行时逻辑保持不变。

## 验证

已执行：

- `npx tsc --noEmit`：通过。
- `npm run lint -- --quiet`：通过（0 errors）。
- `npx jest --runInBand`：233 suites / 2118 tests 通过。
- `src/cloud/cloudAppEntry.test.ts`：覆盖目录名称/头像投影、缺失元数据中性回退与未授权隐藏。
- `src/session/CustomDrawer.test.tsx`：覆盖未授权不显示入口、退出登录不请求目录、目录元数据
  名称与头像渲染、中性回退、前台返回刷新及点击进入现有云端会话界面；确认抽屉无硬编码
  「云 Pi」类别。
- `src/screens/CloudPiScreen.test.tsx`、`src/cloud/cloudPiCredentials.test.ts`：覆盖未授权仅
  引导 Mira Cloud、无独立授权入口/URL、回前台复查与目录元数据标题展示。

未完成：

- 未运行模拟器 / 真机，未提供未授权态与已授权态截图或录屏；Android / iOS UI 实机验证留待
  设备环境确认。
- 真实 Mira ID 已授权目录值与品牌图标资源属于上游注册数据，本卡不在手机端写死补偿。
