# 纸舟 0.1.0｜本地交付记录

后续功能与三档窗口回归、DeepSeek 真接口结果及 UI 调整见 [补充验收记录](08-qa-2026-1122.md)。本页保留初版测试包和 Grsai 单笔联调的原始记录。

验证日期 2026-11-22。构建及烟测主机为 Apple Silicon，macOS 26.6.2（25G83）；Node 26.11.1，Electron 45.4.1，electron-builder 26.18.0。产品目标仍为 Windows 11 x64 和 macOS 14+ arm64/x64；目标系统实测不是交叉打包的替代品。

## 证据

| 项目 | 结果 |
|---|---|
| `npm test` | 8 项通过。文稿重启、修订冲突、中文多行对白、结构化建议、目录与报价、丢失 ID 不重发、已知任务仅重下、账本去重、供应商响应回放。 |
| `npm run test:e2e` | 通过。真实 Electron 验证导航、写作文稿创建与自动保存、Mock 建议不覆盖原稿、Mock 图像落盘、原图上旋转并另存带编辑参数的项目、短片落盘及媒体元数据读取、两个 Mock 用量事件。默认未触碰系统剪贴板。 |
| UI 截图检查 | 已打开并核查真实 Electron 首页截图，中文导航与交付插画正常。不是全页面视觉回归。 |
| macOS 产物 | 双架构打包成功。`file` 检查分别为 arm64/x86_64；arm64 应用声明的最低系统为 14.0；两份 DMG 均通过 `hdiutil verify`。未执行安装、升级、Gatekeeper、公证或 Intel 真机检查。 |
| Windows 产物 | Apple Silicon 宿主交叉构建 x64 NSIS 成功；`file` 检查内含 PE32+ x86-64 应用。未在 Windows 11 安装、首启、升级或卸载。 |
| 发行签名 | 没有配置 Developer ID 或 Windows 证书；未公证、未发布。 |
| 真实供应商 | Grsai 全球节点已完成一笔授权的 Nano Banana 2 文生图联调，详见下方；桌面生成仍为 Mock。DeepSeek 接口有可控回放，尚未用真实账号联调。Keychain、余额和官方扣费对账待验。 |

## 最终测试包及 SHA-256

```text
b6f5b659302e2738733b5ec5cf96e85c52c6d30073b88bc2cc1d5ab3016de78c  out/release-mac/Zhizhou-0.1.0-mac-arm64.dmg
f4be2f8879360955ba0131756536b739079b8c04a437425b9502232375d95810  out/release-mac/Zhizhou-0.1.0-mac-x64.dmg
d10ab79d9691a32112d19c817a2fcb19c54d308dda99209176f15c89c3c388f5  out/release-win/Zhizhou-Setup-0.1.0-win-x64.exe
```

这些是本机测试产物，不建议直接分发给用户。

2026-11-22 续跑验证：当前源码新增两项 Grsai 传输回放，`npm test` 共 10 项通过，`npm run test:e2e` 通过。新增代码未接入生产队列，未重新打包；上表哈希仍对应原测试包。

## Grsai 实测：全球通用接口

2026-11-22，Nano Banana 2 文生图，`1K`、`1:1`、`replyType: async`。仅提交一次；首次响应为 `running`，随后按同一上游 ID 查询到 `succeeded`，`usage.credits` 明确返回 `1200`。首次下载因未认识实测 CDN `file5.aitohumanize.com` 而被本机拒绝；加入精确主机白名单后，仅查询并下载同一任务，未重新生成。`sips` 确认结果为 1024×1024 PNG。未额外核对官方账单，未验证其他节点、模型、图生图、AI 修图或视频。

本机结果 `.paperboat-probe/result.png` 的 SHA-256：`3a9145c699e986e1bf988f0950ebd8cc933e68ec70cf7b88b482f01e00baf335`。本次修改后 `npm test` 10 项通过，`npm run test:e2e` 通过；未重新打包。

## 仍未满足的定稿验收项

- **M1/M2 补验**：剪贴板、中文 IME、文件对话框、键盘焦点和不同 DPI 尚未做完整人工回归。修图区支持居中裁剪、变换、色调和单独笔迹层/擦除蒙版，不是任意多层编辑器。缺少文稿与历史资产的完整清理交互及大库性能测试。
- **M3**：DeepSeek 用非流式文本和 JSON 路径，已独立记录可识别 token；流式中断采集和动态费率估价尚未完成。Grsai 文生图候选传输已通过本地回放及一笔全球节点真实联调，但尚未接入桌面生产队列；视频及 AI 修图的真实适配器未完成。目录支持校验、条件请求和缓存，缺少正式 HTTPS 地址及变更验证。没有把 Mock 响应或余额差当作实际计费凭证。
- **M4**：需要 Windows 11 x64 和 macOS 14+ arm64/x64 实机或对应 runner，验收安装、首启、升级、卸载、本机凭据和系统交互；正式分发还需要签名、公证及对应授权。

下一步先用明确预算与专用测试 Key 验证 DeepSeek 模型/JSON/用量，以及一个最低成本 Grsai 文生图模型的提交、查询、下载与积分证据。使用应用设置或受控秘密管理提供 Key，不通过聊天或版本库传递。
