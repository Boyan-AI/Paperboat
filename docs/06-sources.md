# 06｜官方资料与联调证据

2026-11-22 已核对公开文档。真实测试以供应商当时的账号权限、接口版本、模型状态、地区和设置为准。当前材料没有使用真实 Key 发送请求，也未验证真实扣费、退款或对账。

## DeepSeek

| 资料 | 对应开发结论 |
|---|---|
| [model list](https://api-docs.deepseek.com/zh-cn/api/list-models/) | 用 `/models` 获取可用模型 ID 和能力元数据 |
| [账户余额](https://api-docs.deepseek.com/zh-cn/api/get-user-balance/) | 用 `/user/balance` 取余额及币种，注意赠金与充值余额 |
| [Chat Completions](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/) | 写作、提示词助手及响应 token 用量 |
| [JSON Output](https://api-docs.deepseek.com/zh-cn/guides/json_mode/) | 设置 JSON 模式仍需给模型 JSON 示例，客户端应处理空内容和截断 |
| [计费与模型](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) | 模型、缓存类型、峰谷时段及可能的计费口径变化 |
| [首次调用 API](https://api-docs.deepseek.com/zh-cn/) · [官方控制台](https://platform.deepseek.com/) | 用户开通和 Key 创建的官方入口 |

## Grsai

| 资料 | 对应开发结论 |
|---|---|
| [用户提供的新版 Apifox 索引](https://qmy27nhsd9.apifox.cn/llms.txt) | 同一家族发布不同模型的生成入参、协议与示例 |
| [新版生图示例](https://qmy27nhsd9.apifox.cn/452392911e0) | `POST /v1/api/generate`、官方主机与某些响应的积分字段 |
| [GPT Image 系列](https://qmy27nhsd9.apifox.cn/452409160e0) · [图片编辑](https://qmy27nhsd9.apifox.cn/512807352e0) | 图像适配器及候选编辑协议 |
| [MiniMax H3](https://qmy27nhsd9.apifox.cn/514679297e0.md) · [Agnes](https://qmy27nhsd9.apifox.cn/523334530e0.md) · [Wan](https://qmy27nhsd9.apifox.cn/531060669e0.md) | 官方索引列出的短片系列入口。字段与额度按实际协议核对 |
| [异步结果查询](https://qmy27nhsd9.apifox.cn/452409577e0) | `GET /v1/api/result` 和最终结果两小时查询窗口 |
| [其他 API](https://grsai.com/zh/documents/other) | 展开可看旧版 Key/账户余额与凭据、状态查询及密钥管理接口 |
| [模型目录](https://grsai.com/zh/models) | 当前模型、定价、积分与分辨率/时长能力说明 |
| [官方充值](https://grsai.com/zh/dashboard/billing) · [API Key](https://grsai.com/zh/dashboard/api-keys) · [消耗查询](https://grsai.com/zh/dashboard/consumption-query) | 供应商界面入口及官方账单核对。首版不依赖网页内部接口 |

## 桌面开发

- Electron 的主进程/渲染进程安全、上下文隔离与系统加密。 [Security](https://www.electronjs.org/docs/latest/tutorial/security) · [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)
- Forge 产物与平台构建、代码签名与公证。 [Packaging](https://www.electronjs.org/docs/latest/tutorial/tutorial-packaging) · [Forge Configuration](https://www.electronforge.io/config/configuration) · [macOS 签名](https://www.electronforge.io/guides/code-signing/code-signing-macos) · [Windows 签名](https://www.electronforge.io/guides/code-signing/code-signing-windows)
- 交互思路借鉴专业创作工具的选区写作和画廊引用，纸舟的视觉基线见本包 HTML。 [ChatGPT Canvas](https://openai.com/index/introducing-canvas/) · [Adobe Firefly 创作流程](https://helpx.adobe.com/firefly/web/unified-generation-and-editing-experience/generate-and-edit-content.html)

## 真接口联调清单

| 项目 | 开发前后应留下的证据 |
|---|---|
| DeepSeek 连接与模型 | 测试账户跑通模型列表、余额，验证可用或空余额、并记录该账号当前可见模型 |
| DeepSeek 文本与 JSON | 同一模型跑通一次普通文本、一次流式用量、一次结构化提示词，用脱敏夹具覆盖空内容、结构校验和截断 |
| Grsai 余额与状态 | 普通 Key 能查询的范围、不限额 Key 的表现、可选主账户 Token 与节点差异，维护状态接口和返回原因 |
| Grsai 图像 | 一次最低成本文生图与一次参考图或编辑，核对图片字段、文件形式、结果和实际积分是否存在 |
| Grsai 短片 | 各启用协议至少一次最短可用视频，确认模式、清晰度、时长、ID、结果轮询、下载与积分。有首尾帧或参考图功能时单独测试 |
| 计费与退款 | 对照官方控制台确认至少一条成功任务、失败/退款形式。未提供官方字段时保留待核对而不是伪填“实际费用” |
| 目录发布 | 确认稳定 HTTPS 地址、维护和更新责任、版本与有效期。更换示例目录可以真实演示免发客户端版本的更新 |
| 发行证书与设备 | Windows 签名凭据、Apple Developer ID 与公证参数、各目标平台测试设备或 runner 准备情况 |
