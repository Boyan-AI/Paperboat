# 仓库整理与更新验证记录

后续状态：v0.5.13已公开发布；原生权限授权后清理260项过期产物，out分配空间减少42.28GiB。公开源、旧版界面触发的连续升级已复测，原始历史基线首次失败及回补真实修复后的成功边界详见[连续升级验收](14-continuous-update-acceptance.md)。下文早期“待确认/未执行”记录保留为历史过程。

记录日期：2026-12-01。工作范围仅 Paperboat。

## 已核查

- cwd 为目标 Paperboat 项目；读取 AGENTS.md、README、活动父计划、package.json、锁文件及构建入口。
- 项目原本没有 Git，因此没有可保留的 Git 提交历史或远端；所有原有源码保留，现仅初始化本地 main 分支，没有暂存、提交或推送。
- GitHub CLI 当前账号为 Boyan-AI；查询 Boyan-AI/Paperboat 未找到仓库。尚未创建公开远端。
- 原版本 0.5.11，当前机器 arm64，最低 macOS 14；无既有软件升级实现。
- electron-builder 配置仅包含 dist 与 package.json，构建和打包均禁用发布。
- 空间快照：out 约41GB，node_modules 434MB，dist 3MB，源码612KB，public716KB，本机探针15MB。依赖、探针、用户数据均保留。
- 使用不带凭据的 curl 并明确 `--noproxy *` 访问 github.com 返回 HTTP 200；只能证明本机此次连接成功，不能证明国内各网络免 VPN 或安装包 CDN 可用。
- 当前桌面程序 codesign 显示 adhoc、无 TeamIdentifier、无资源封印；spctl 失败。不能宣称正式签名、公证或 Gatekeeper 验收通过。

## 待确认的最小清理清单

以下目录已获用户明确确认，但删除命令被PreToolUse危险命令钩子拦截，尚未删除，均在项目内；按实际 du -sk 分配空间计算，APFS 克隆可能导致实际释放量小于统计值。

| 精确路径 | 用途 | 分配空间 |
|---|---|---|
| `out/mac-0.2.0/` | 早期 macOS 构建与安装产物 | 376.1 MiB |
| `out/mac-0.3.0/` | 早期 macOS 构建与安装产物 | 376.2 MiB |
| `out/mac-0.4.0/` | 早期 macOS 构建与安装产物 | 376.2 MiB |
| `out/mac-0.4.1/` | 早期 macOS 构建与安装产物 | 376.8 MiB |
| `out/mac-0.4.2/` | 早期 macOS 构建与安装产物 | 376.8 MiB |
| `out/mac-0.4.3/` | 早期 macOS 构建与安装产物 | 376.8 MiB |
| `out/mac-0.4.4/` | 早期 macOS 构建与安装产物 | 376.8 MiB |
| `out/mac-0.4.5/` | 早期 macOS 构建与安装产物 | 376.8 MiB |
| `out/mac-0.4.6/` | 早期 macOS 构建与安装产物 | 376.8 MiB |
| `out/mac-0.4.7/` | 早期 macOS 构建与安装产物 | 376.8 MiB |
| `out/mac-0.4.8/` | 早期 macOS 构建与安装产物 | 376.8 MiB |
| `out/mac-0.4.9/` | 早期 macOS 构建与安装产物 | 376.8 MiB |

合计：4.41 GiB。仅建议删除上表目录，不使用通配符扩大范围。

恢复方式与限制：这些是早期未入 Git 的二进制构建，删除后无法保证逐字节复原；当前源码可重新构建当前版，但不能代替历史版本。若还需要这些历史版，应先另行备份而非删除。当前桌面应用、out/mac-arm64、out/release-mac、近期验收证据和所有桌面回退包均不在清单内。

## 公开前审查

- .gitignore 已排除 node_modules、dist、out、数据库、环境文件、日志、私钥证书、安装压缩包、探针及内部任务记录。
- 对106个待选文件执行私钥头、GitHub token 和常见 sk 前缀模式扫描，未检出；这是启发式扫描，不代表所有敏感格式都已审查。
- 内部计划包含本机路径及联调记录，因此明确不公开 .agent。截图、安装包、原交接 ZIP 和探针目录也不进入源码提交。
- public/media/train.webp、train-example.mp4、rain.webp、kite.webp 已由用户于2026-12-01明确确认可公开分发。主题插画在父计划中记为按用户授权生成；尚需整理来源记录。
- 仓库暂无 LICENSE；不擅自替用户决定开源许可证。公开可见与授予开源使用许可是不同决定。

## 更新实现与证据

新增 src/main/update-release.ts：公开 GitHub Release 无 Token 查询、三段正式版比较、清单 schema、版本/平台/架构/名称/字节数/SHA-256绑定；下载流大小限制、每次跳转固定主机白名单、超时、排他创建文件。

新增 tests/update-release.test.ts：四项协议测试；修正流读取类型后，最终总52项单测通过；类型检查及生产构建通过，保留既有第三方注解与大包警告。测试中的合成字节仅验证协议拒绝路径，绝不作为真实安装、升级或数据保留证据。

随后已接入每日调度、设置页手动检查、确认下载安装、阶段提示、启动健康回执及回滚。当前源码和桌面版本均为0.5.13。尚未发布 Release。

## 最终本地验收（0.5.13）

- 52项单测、TypeScript与生产构建通过。更新专项真实Electron交互、1440/800无横向溢出检查与截图通过；截图已目检。全量旧烟测在既有控件click处失败，本次未扩大修改该业务，不宣称全应用回归通过。
- 0.5.12基线与0.5.13均为完整可安装应用。0.5.13增加真实下载/校验/重启阶段、上次检查时间及显式数据目录迁移支持，非仅修改版本号。
- `scripts/update-acceptance.ts` 使用生产查询、下载校验及安装模块：发行元数据与传输离线回放，流内容为122075135字节真实DMG。迁移到中文重命名安装目录后，0.5.12→0.5.13完成替换、打开数据库、加载UI并返回启动回执；隔离数据实体和媒体内容一致。
- 将暂存新版可执行权限置为不可启动来注入失败，事务恢复完整0.5.12应用，数据仍保留；未用合成字节或仅替换启动器作为安装证据。
- 首次真实安装发现ASAR句柄缓存导致镜像忙，已改为只在暂存副本读取ASAR版本，修正后重新构建及验收通过。
- 桌面0.5.13已正常退出旧进程后安装并启动。安装归档与已验收构建逐字节相同；安装前后用户实体内容哈希一致（排除updates内部检查时间）。初始0.5.11及再次核验前0.5.13回退均保留在桌面隐藏事务目录，具体路径记录在忽略的本地安装证据中。
- 安装证据：`out/update-20261201/desktop-installation.json`；隔离升级与回滚证据：`out/update-20261201/qa/acceptance.json`；界面截图：`out/update-20261201/qa/screenshots-final/`。
- 新增依赖：无。Windows/Linux未实现更新，不创建后台系统任务，不修改系统安全设置，不调用付费服务。

## 分发限制与待确认

- 公开源码仓库已创建并推送：[Boyan-AI/Paperboat](https://github.com/Boyan-AI/Paperboat)。初始中文提交为 `8fd0008`，远端main哈希已核对；无原始Git历史可清理，初始提交包含现有源码快照。114个暂存文件敏感模式检查未命中，构建、探针及内部计划未上传。
- 当前DMG SHA-256：`f8239eedf91fb26b60ebf476bb53e220455b1572a18d789b09bfec98791e54bd`，大小122075135字节；更新清单为 `out/update-20261201/paperboat-update.json`。
- 当前包仅临时签名、无TeamIdentifier；spctl失败，stapler显示无公证票据。未完成Developer ID签名、公证或其他Mac的Gatekeeper验收。
- 本机github.com首页曾直连200；Release资产直连两次TLS失败，没有取得CDN数据。不能宣称国内免VPN下载通过，也尚未进行公开Release后的线上端到端升级。
- 已查阅[GitCode发行版](https://docs.gitcode.com/docs/help/home/org_project/project_manage/release_management/release_overview/)及[附件下载接口](https://docs.gitcode.com/docs/apis/get-api-v-5-repos-owner-repo-releases-attach-files-file-name-download/)。可作为备用源候选，但当前没有已验证的公开镜像仓库与稳定匿名资产下载地址；未在客户端加入未经验证的源或任何Token。没有引入付费服务。
- 删除已获用户确认，但宿主危险命令钩子拦截，12目录仍保留；不绕过拦截，也不声称已释放空间。此次构建和真实升级验收新增约3.4GB产物，保留在out/update-20261201，不擅自扩大删除范围。
- 对外Release尚未授权；安装包、清单、哈希、发行说明及验证结果已准备。发布前应审阅上述签名与网络限制。

## 官方依据

- [GitHub Releases REST](https://docs.github.com/en/rest/releases/releases)：公开发行版可匿名读取，资产提供大小与下载地址。
- [Electron autoUpdater](https://www.electronjs.org/docs/latest/api/auto-updater)：macOS 内置 Squirrel 更新要求应用签名，当前临时签名状态需要单独处理，不能直接假设可用。
