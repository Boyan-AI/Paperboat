# macOS 正式签名与公证准备

用户已于2026-12-01明确决定暂缓Developer ID签名与公证；本文件及 `release:check` 仅保留为将来的正式发行核查，不作为当前个人使用和功能交付的阻塞条件。未关闭或绕过系统安全保护，不宣称Gatekeeper已通过。

核查日期：2026-12-01。仅核查本机可见的默认钥匙串及现有0.5.13产物，不使用私钥、不导入身份、不上传公证或修改系统安全设置。

## 当前结果

| 项目 | 结果 |
|---|---|
| 默认钥匙串中的有效Developer ID Application身份 | 0 |
| notarytool | 可用，1.1.2 (41) |
| 构建签名配置 | mac.identity为null，明确禁用签名 |
| 当前应用严格签名验证 | 失败 |
| Developer ID签名、Hardened Runtime、安全时间戳 | 未通过 |
| 装订公证票据、Gatekeeper检查 | 未通过 |
| 公证认证凭据 | 未读取，状态未知 |

公开升级的功能链路已验收，详见[连续升级验收](14-continuous-update-acceptance.md)，与正式发行认证分开判断。不能因为本机可启动而认定其他Mac可直接放行。

## 可复用检查

```sh
npm run release:check
# 或明确选择应用包
npm run release:check -- /path/to/Paperboat.app
```

检查只输出身份数量和验证状态，不输出证书姓名、邮箱、Team ID或任何私钥。退出码：0表示所有已实现的本机检查通过，2表示尚未就绪，1表示平台、参数或应用路径错误。公证凭据是否可用不在这个只读检查的判定范围内；本机检查通过也不替代真实公证提交和另一台Mac的首次安装验收。

## 下一步所需条件

1. 本机具备包含对应私钥的有效Developer ID Application身份。没有身份时不启用假签名配置；不把证书私钥、密码或API私钥交给对话或源码仓库。
2. 确定本机可用的公证认证方式：已有钥匙串profile，或Apple支持的其他认证方式。当前未猜测profile名，也未读取或创建认证配置。
3. 条件齐备并获实际签名、公证上传授权后，为候选构建启用正确身份、Hardened Runtime和安全时间戳，检查权限声明；完成Apple公证及票据装订，再验证签名、Gatekeeper、首次启动、数据保留和升级回滚。
4. 已公开0.5.13包不静默覆盖。正式签名会改变字节与哈希，应作为新的候选发行重新生成清单、校验值和验收结果，对外发布另行确认。

本轮只增加开发检查工具及更新文档，未修改应用运行时功能、版本号或公开发行资产，未替换桌面应用。

## 依据

- [Apple：Notarizing macOS software before distribution](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)：Developer ID签名、Hardened Runtime、安全时间戳及公证票据要求。
- 项目已安装electron-builder的 `node_modules/app-builder-lib/out/options/macOptions.d.ts`：identity设为null将禁用签名，notarize控制公证集成。没有安装新依赖或修改CI。
