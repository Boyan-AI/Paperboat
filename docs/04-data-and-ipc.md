# 04｜本机数据、后台状态与 IPC

此文定义客户端内部契约。对原型界面调稀疏样例不需要变更这些模型。可复用仓库已有字段和模块。行为、数据迁移和验收保持可追踪。

## 数据位置

- 使用 Electron 的应用数据目录。固定应用 ID 和数据目录命名后，后续升级沿用。SQLite、任务日志和媒体均在主进程管理区域内。操作系统取到的绝对路径不作为跨平台对象 ID。
- 文件建议按 `media/<assetId>/original.ext`、`preview.ext` 命名。临时下载走同一卷的 staging 目录。持久索引使用相对路径、校验和、MIME、大小、尺寸及远端失效时间等元数据。
- 记录 UTC 时间戳，界面用系统时区。DeepSeek 价格时段换算用价格表指定时区。人民币与 USD 分开。积分整型和十进制货币应避免浮点汇总。
- 文稿与媒体按本机用户保存。可以通过系统复制粘贴转交文本。Windows 与 macOS 的内部路径、凭据和密钥密文不随文本传输。除非旧客户端已有可复用导入层，HTML 原型的浏览器存储不做自动迁移。

## 最小实体

| 实体 | 建议字段与约束 |
|---|---|
| `documents` | `id`、`kind=article`、`title`、`body`（文章正文）、`revision`、`createdAt`、`updatedAt`、`lastOpenedAt`。标题允许同名。按类型与更新时间索引，按稳定 ID 恢复。 |
| `draft_versions` | `id`、`documentId`、基础修订、保存时刻、快照或变更，支持应用 AI 前的撤销点。日志与文档内容分开。 |
| `media_drafts` | `id`、`kind=image/video`、`mode`、描述、参数、参考文件 ID、最近使用时间。保存各入口自己的上下文。 |
| `assets` | `id`、`origin=local/generated/edit`、本地相对路径、预览路径、格式、尺寸、文件大小、校验和、创建时间。编辑资产可关联源图与编辑参数。 |
| `provider_profiles` | `id`、服务类型、主机节点编码、账户/Key 的显示标识、连接状态、验证时间。秘密值放系统加密层，数据库仅保留密文引用。 |
| `catalog_snapshots` | 目录来源、schemaVersion、目录 revision、目标环境、ETag/更新时间、费率时效、最近已验证的 JSON。不可用快照保留验证错误摘要。 |
| `jobs` | 本地 `id`、`intentId`、服务配置、协议版本、远端任务 ID、时刻、输入参数快照、报价引用、输出资源 ID、状态、错误摘要、下次安全查询时间。 |
| `usage_events` | `id`、`jobId` 或文本请求 ID、去重键、来源、服务配置、模型、记录及结算时刻、用量和币种、金额/积分、方向、证据类型、计费状态及费率快照。 |
| `app_settings` | 界面背景、最后打开位置、恢复偏好、可用目录配置及缓存时间。清除服务凭据与清除文稿分开。 |

同一 `intentId` 的重复提交在 SQLite 唯一约束和应用内队列两层锁定。上游任务 ID 以 `profileId + remoteJobId` 唯一。用量事件以 `profileId + localRequestId + evidenceKey` 唯一。删除本地文稿不会随之抹掉已发生的服务消耗记录。

## 媒体任务状态

`draft` → `quoted` → `submitted` → `pending/running` → `download_pending` → `ready`。同步结果可直达待下载。

- 需要人工确认时使用 `submission_unknown`。其后可能通过可信的官方任务证据补录关联，也可能由用户明确发起新的提交意图。
- 对应的其他终态为 `provider_failed`、`expired`、`provider_cancelled`，本地可重试获取阶段使用 `download_failed`。只有远端确认取消才写入 `provider_cancelled`，软件内停止等待可作为本地属性记录。
- 任务状态与用量结算状态独立。已出图仍可能费用待核对。失败仍可能有扣费、返还或退款待核对。每次状态更新保存服务器证据以及本地检测时间。过期窗口实现见 [接口说明](./03-provider-apis.md)。

### 崩溃和迁移

- 文稿保存使用 `id + expectedRevision` 防止两个窗口互相覆盖。保存反馈和磁盘持久化结果保持一致。删除前确认并更新最近历史关联。
- 下载先写临时文件，校验 MIME、大小与内容，原子重命名到最终路径，最后通过事务标记可用。启动时检查有磁盘文件但数据库仍待下载的场景。用校验和安全恢复。失败任务保留本地信息。
- 分版本迁移，先备份再应用兼容的迁移。覆盖升级失败时保留备份和原业务数据。媒体原文件有引用计数或可安全核对的来源。清理缓存不能误删图像原件或仍在使用的引用。

## 主进程与调用边界

renderer 使用类型化的 `window.zhizhou`。preload 使用 `contextBridge`，主进程核验发送窗口以及每条消息的 Schema。响应统一为 `{ok:true,data}` 或 `{ok:false,error:{code,message,retriable}}`。只回传 UI 所需的数据，凭据和临时签名 URL 由主进程处理。下列函数名为内部接口建议。

| 分组 | 调用与典型响应 |
|---|---|
| 文稿 | `documents.list({kind,query})`。`documents.create({kind,title})`。`documents.get({id})`。`documents.save({id,expectedRevision,changes})` 返回新 revision。`documents.remove({id,expectedRevision})` |
| 助手 | `assistant.request({profileId,operation,source,preferences})` 返回建议 ID 或流 ID，(operation) 为允许值。预览中附基线 revision。采纳通过文稿更新接口执行。 |
| 服务 | `providers.configure({provider,node,key})`。`providers.test({profileId})`。`providers.removeCredential({profileId,scope})`。`providers.balance({profileId,force})`。`providers.openOfficial({provider,destination})` 只接受 allowlist 中的已知目的类型。 |
| 目录 | `models.list({provider,kind,filters})` 返回来源、快照版本、时间及兼容原因。`models.refresh({provider})`。`models.status({profileId,modelId})` |
| 文件 | `assets.pickLocal({purpose})` 返回受控 asset ID。`assets.saveRendered({draftId,operation})`。`assets.exportToFile({assetId})` 用保存对话框。`assets.reveal({assetId})` |
| 生成 | `jobs.quote({draftId,profileId,modelId,params})` 返回版本与金额。`jobs.submit({draftId,quoteId,intentId,confirmed})`。`jobs.list({kind,cursor})`。`jobs.resume({jobId})`。`jobs.recoverDownload({jobId})` |
| 系统与用量 | `clipboard.writeText({text})`。`usage.list({provider,dateRange,status,cursor})`。`usage.exportCsv({filters})`。`settings.get()`。`settings.set({patch})` |

事件可提供 `jobs.changed`、`assistant.updated` 与 `usage.changed`。订阅返回取消函数。更新按 ID 和 revision 合并。后台任务并发限制并集中处理轮询预算。避免用同一个通用 IPC 接口转发任意网络地址、文件路径或 API 请求。

## 历史兼容

文稿接口只接受 `article`。旧剧本记录不做迁移或清理，列表、最近创作、读取、保存、改名和删除接口均不再开放它们。旧文章附带的结构字段在保存时原样保留，但不进入渲染层或新接口参数。旧 `script`、`models` 导航读取时回退 `home` 并清空返回的 `lastId`，不改写数据库原设置。图像和短片继续使用独立媒体草稿；已生成媒体和任务记录保留。

## 安全与日志

- Electron 配置 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`，应用 UI 从打包资源通过受控的本地协议加载。播放用只读媒体协议按资产 ID 返回数据并支持 Range。设置 CSP，输出渲染使用纯文本或经过安全处理的富文本。阻止非预期导航和新窗。
- 用户手动输入 Key 后由 main 立即交给 `safeStorage` 异步接口加密。以后 renderer 只取连接状态和掩码。平台加密不可用时允许仅本次会话使用。避免在 localStorage、环境文件模板、前端常量、历史或异常消息写入密钥。
- API 主机在程序中验证，目录字段不能改写请求目标或注入任意头。下载供应商结果时校验协议与目标，限制重定向、类型和大小，禁止内网和本机目的地。文件访问以应用持有的资产 ID 或系统对话框实际授权的路径为准。
- 模型输出、网页内容、粘贴数据、目录数据与媒体都是外来数据，从不当作脚本执行。日志只存必要的服务类型、状态、经过掩码的标识和错误摘要。上报诊断需用户主动操作。测试默认 Mock，避免意外扣费。

官方安全与加密资料见 [06](./06-sources.md)。
