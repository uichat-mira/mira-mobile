# 手机端云端应用接入

[MOB-137](https://github.com/uichat-mira/mira-mobile/issues/502) 对接 [Mira ID 服务目录](https://github.com/uichat-mira/cloud-auth/issues/274)。Mira ID 决定可见实例、授权范围和服务票据。手机提供一个入口、线程列表和可选的原生聊天组件。应用自己决定 Web、IM、工具和业务形态。无需在手机上注册 MCP。

## 接入条件

由 `src/cloud/mobileAgentAdapter.ts` 随包定义会话协议。目录只提供数据。手机不会加载远程代码，也不会将任意能力描述当作请求地址。

| 目录声明 | 手机处理 |
| --- | --- |
| `type=agent`，`protocol=conversation/1` | 需要 `mobile` 目标、唯一的 `conversation` 权限、HTTPS 的 `/v1` 资源与其下的 `/conversations` 端点。默认只提供对话。模型、记忆和附件按已支持的方法及路径分别开启。 |
| 旧 `type=http`，`protocol=http/1` | 同样校验目标、权限、资源和端点，额外限定 `serviceId=conversation`。保留旧会话接口的模型、记忆、附件能力。 |
| 其他声明 | 包括 Mira ID 示例中的 `dialog/1`、错误版本、地址不匹配及有冲突的实例服务。手机不向这些服务取票或发起业务请求。 |

当前图片适配上限为每条 4 张、合计 16 MiB。限制和能力由适配器提供。目录名称、图标、项目名及域名不参与协议选择。

## 绑定与生命周期

本机按账号保存 `appId + serviceId + resource`。仅从未选择且只有一个兼容服务时自动选中。已选服务丢失、重复或收到撤权时，关闭旧运行时并要求用户重选。旧线程标识若缺少账号和服务信息，必须重新从已选择应用打开。改名换图保留原绑定及云端历史。

Cloud Session 只用于访问 Mira ID。服务调用使用核对过账号、设备、实例、服务、资源、权限、有效期和修订的短票。签票返回 409 时刷新复核，原操作不自动重放。签票返回 404 时停用对应绑定。普通线程不存在与服务撤权分别处理。

## 旧合同退出条件

完成 [cloud-pi 迁移](https://github.com/uichat-mira/cloud-pi/issues/164) 和 [跨仓联验](https://github.com/uichat-mira/mira-mobile/issues/503) 后，核对所有在用旧实例均已迁移，支持中的客户端已覆盖新协议，确认存量账号授权、撤销和历史线程可用。届时单独移除旧匹配及其默认能力，保留旧声明拒绝取票的回归用例。
