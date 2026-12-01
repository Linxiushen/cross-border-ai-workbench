# 百炼模型目录与接入配置

核对日期：2026-11-11。模型目录仅提供服务商的能力声明；目录发现成功不代表该模型已开通、余额充足、推理成功或 Agent 工具闭环已验证。

## 密钥与端点

- 官方新版按量计费 API Key 以 `sk-ws` 开头，与旧 `sk-` 的调用能力相同。前缀不能用于推断地区或业务空间，也不能据此切换到 Coding Plan。
- 创建 Key 时保存成功弹窗提供的 API Host；推荐使用其对应业务空间的专属域名，例如 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`。Workspace ID 从对应地域百炼控制台的业务空间弹窗或管理列表复制，不从密钥解码或猜测。
- 旧 `https://dashscope.aliyuncs.com/compatible-mode/v1` 仍可使用同地区业务空间的 Key。跨地区混用会鉴权失败；专属域名要求 Key 属于该业务空间。
- Coding Plan 使用单独的 `sk-sp-` 凭证与 `https://coding.dashscope.aliyuncs.com/v1`，国际站也有独立端点。不要与按量计费配置互换。

## 原生目录适配

`dashscope-catalog.ts` 只对显式来源 `dashscope`、`aliyun`、`bailian`，且配置为已知官方端点的连接提供同域 `GET /api/v1/models`。它不尝试其他地区或域名，不跟随服务商返回的分页 URL，也不会调用付费推理接口。自建代理和订阅入口保留原有发现方式，不能假定其支持百炼原生路径。

读取原生 `output.models[]` 中的 `model`、`features`、`capabilities`、`inference_metadata` 和 `model_info`，分别保留总窗口、最大输入、最大输出和思考模式限制。自动能力配置采用已知模式中较小的输入/输出限制，防止模型默认思考模式造成超限。窗口与最大输入不能混为同一字段；运行时应同时限制窗口总预算与 `maxInputTokens`。

目录读取最多 4 页，每页 100 条；总时间预算 20 秒，每页最大 2 MiB。超出范围时 `complete: false`，不将截断目录宣称为全量。目录更新异常应保留现有已保存配置，由连接发现调用方决定是否保留兼容接口的简略结果。

输出的 `providerCapabilities` 可以按精确模型 ID 合并到已有记录；人工覆盖和当前有效的工具测试证据由调用方保留。`declaredMetadata.evidence` 固定为 `provider-declared`，不能写成 `toolProbe: passed`。显示“工具已验证”仍须经过实际模型请求、无副作用工具执行和工具结果续答三步验证。

## 官方资料

- [API Key 新格式、API Host 与业务空间权限](https://www.alibabacloud.com/help/en/model-studio/get-api-key)
- [各地域与业务空间端点](https://help.aliyun.com/zh/model-studio/base-url)
- [获取业务空间 ID](https://help.aliyun.com/zh/model-studio/obtain-the-app-id-and-workspace-id)
- [原生模型列表 API](https://help.aliyun.com/zh/model-studio/list-models)
- [DashScope 官方 SDK 模型目录实现](https://github.com/dashscope/dashscope-sdk-python/blob/main/dashscope/resources/models.py)
