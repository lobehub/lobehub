# 二次开发功能清单与上游合并指南

这是本 Fork 所有二次开发的统一入口，后续不限于 TFS。每次增加、修改或移除定制功能，都在这里登记；复杂功能另有详细说明，并从本清单链接。合并上游前先读本文件，不能仅靠 Git 自动合并成功判断功能还在。

记录日期：2026-11-16；初始开发基线：`canary` / `871dce63b7`。历史项依据本地可见提交与当前代码核对；不把上游原有功能认作本 Fork 二开。TFS 及本轮部署补充随包含本文的代码提交交付；镜像发布状态以 Actions 为准，目标服务器部署及验收另行核实。

## 功能总表

| 编号     | 二开功能                            | 用户入口 / 行为                                                                                                                                                    | 维护位置                                                                                                                                                                                                                                                                                                  | 状态                                                                                                                                                                              |
| -------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CUST-001 | 自定义 Docker 镜像发布              | main /canary 推送及手动 Actions 发布本 Fork 的 GHCR 镜像；当前 Linux amd64                                                                                         | `.github/workflows/publish-custom-image.yml`                                                                                                                                                                                                                                                              | 历史已有；本轮增加 TFS curl 构建参数                                                                                                                                              |
| CUST-002 | 单文件安装 / 更新管理器             | `bash deploy-custom-image.sh`；新机安装、切换 main/canary/ 自定义镜像、更新应用或恢复完整栈                                                                        | `scripts/deploy-custom-image.sh`、[部署说明](scripts/deploy-custom-image.md)                                                                                                                                                                                                                              | 历史已有；本轮增加 TFS 缺省地址、更新后结算并自动重跑中断会话                                                                                                                     |
| CUST-003 | 部署脚本接入 Onlyboxes / Market     | 菜单切换、保留配置；从一次性应用容器真实探测 Onlyboxes JIT 与 terminalExec                                                                                         | 同上；`scripts/deploy-custom-image.test.py`                                                                                                                                                                                                                                                               | 历史已有；仅登记脚本接入，Onlyboxes provider 本身不算本项新增                                                                                                                     |
| CUST-004 | Fork 发布工作流隔离                 | 官方专用发布 / 同步任务在 Fork 默认跳过，防止误执行官方发布路径                                                                                                    | 下方列出的五个 `.github/workflows/` 文件                                                                                                                                                                                                                                                                  | 历史已有                                                                                                                                                                          |
| CUST-005 | 个人 TFS / Azure DevOps Server 接入 | 设置 → TFS / Azure DevOps 绑定个人身份；从 TFS 建项目；环境 Git 来源；PR / 构建 / 发布 / TFVC 只读浏览                                                             | 独立 `tfs` 模块；设置页 `src/features/Tfs/SettingsPage.tsx`；[详细维护说明](TFS_CUSTOMIZATION.md)                                                                                                                                                                                                         | 本次新增，REST / 本机 Git 已实测，产品页面和部署验收待完成                                                                                                                        |
| CUST-006 | Fork CLI npm 发布                   | canary 推送或手动 Actions 发布 `@lichao0223/lobehub-cli`；本机命令仍为 `lh`                                                                                        | `.github/workflows/release-cli.yml`、`apps/cli/package.json`                                                                                                                                                                                                                                              | 本次新增；需要 Fork 自己的 npm Token                                                                                                                                              |
| CUST-007 | 统一认证平台 SSO_TICKET 接入        | 门户菜单免登：`/api/auth/sso-ticket/callback` 换票、按工号建用户并建立本地会话                                                                                     | 独立 `sso-ticket` 插件目录；[详细维护说明](SSO_TICKET_CUSTOMIZATION.md)                                                                                                                                                                                                                                   | 开发中；单测已交付，待与真实认证中心联调                                                                                                                                          |
| CUST-008 | 管理员控制台（P1 / P2 已交付）      | `/admin`：用户管理（列表 / 搜索 / 禁用 / 设撤管理员 / 撤会话 / 物理删除用户）；P2 模型服务（Tellhow 内置厂商）                                                     | [设计、实现清单与偏差](ADMIN_CONSOLE_DESIGN.md)、`prototypes/admin-console/`                                                                                                                                                                                                                              | P1 已落地（2026-11-23）；P2 已验收并合入 canary（2026-11-24）                                                                                                                     |
| CUST-009 | 管理员统一实验室（Labs）开关        | `/admin/labs` 一处设定全站 lab；普通用户看不到 Labs 设置页，启用的实验全站生效                                                                                     | `packages/business-server/src/labs/`、`packages/business-server/src/adminConsole/labs.ts`、`src/features/AdminConsole/Labs/`、[设计](ADMIN_CONSOLE_DESIGN.md#16-cust-009管理员统一-labs-开关)                                                                                                             | 已验收并合入 canary（2026-11-25，`2bcbbb2bfc`）                                                                                                                                   |
| CUST-010 | 管理控制台设备总览（只读，跨用户）  | `/admin/devices`：全库设备台账（含他人 private、工作区设备），筛选 / 搜索 / 分页 + 详情整页 + 在线三态                                                             | `src/features/AdminConsole/Devices/`、`apps/server/src/routers/lambda/adminConsole/devices.ts`、`apps/server/src/routers/lambda/adminConsole/deviceDetail.ts`、`packages/database/src/models/adminConsole.ts`、[设计](ADMIN_CONSOLE_DESIGN.md#17-cust-010管理控制台设备总览)                              | 已合入 canary（2026-11-26）；接口级验证通过。详情概览已按个人端重做（读数取整、CPU / 内存 / 负载趋势图、状态条，见 §17.10，2026-11-27）；UI 截图与 `unknown` 真机证据待补         |
| CUST-011 | 管理员默认值（全站模型默认）        | `/admin` 模型服务「默认值」：chat /title/verify/embedding 成为全站默认模型；新用户厂商开关默认只开 TellhowAI                                                       | [设计与语义](ADMIN_CONSOLE_DESIGN.md#71-默认值解析cust-011)、[厂商默认开关](ADMIN_CONSOLE_DESIGN.md#72-厂商默认开关cust-011-c)、`packages/business-server/src/companyProvider.ts`、`packages/business-server/src/adminConsole/modelService.ts`                                                            | 已验收并合入 canary（2026-11-27）：存量 / 新注册 / SSO 均生效，首轮会话模型已跟随管理员主模型（T-100），管理端默认值选择器只列可生效模型（T-102）；记忆与验收的运行时证据待 T-101 |
| CUST-012 | 自部署工作区（成员侧只读）          | 自部署没有云版计费 / 工作区切换器；管理员在 `/admin/workspaces` 建工作区、加人，成员侧通过 `workspace.list` 读到自己的工作区，设备共享与工作区筛选据此列出真实数据 | `packages/business-server/src/lambda-routers/workspace.ts`、`packages/business-server/src/trpc-middlewares/workspaceAuth.ts`、`apps/server/src/routers/lambda/device/procedures.ts`、`src/services/workspace.ts`、`src/business/client/hooks/useWorkspaces.ts`、`packages/locales/src/default/setting.ts` | 本次新增（2026-11-27）；单测覆盖成员 / 非成员 / 已移除成员，页面验收见 T-122                                                                                                      |
| CUST-013 | 内置服务商自定义品牌（Tellhow AI）  | 设置 → 服务商：Tellhow AI 在卡片、左侧菜单、详情页头部、排序弹窗四处统一显示「泰豪官方 logo + Tellhow AI」，不再出现灰色占位图形与 wordmark 不一致                 | `packages/model-bank/src/types/providerCard.ts`、`modelProviders/tellhow.ts`、`public/avatars/tellhow-ai.png`、`src/features/Settings/provider/`、`src/components/ProviderLogo/index.tsx`、`src/store/aiInfra/slices/aiProvider/action.ts`、`packages/database/src/repositories/aiInfra/index.ts`         | 已合入 canary（2026-11-30）；3210 实测四处渲染通过（浅 / 深色），详见 §CUST-013                                                                                                   |

## CUST-001：自定义镜像

- 镜像名称由 `ghcr.io/${{ github.repository }}` 生成；当前部署脚本默认 `ghcr.io/lichao0223/lobehub`。main/canary 和 SHA 标签支持复现与切换，手动运行可指定标签及是否移动 latest。
- 保留工作流的 GHCR 写入权限、登录、标签规则、Dockerfile 构建及缓存。目前平台为 `linux/amd64`，不能承诺 ARM 镜像。
- 本轮在本 Fork 发布工作流传入 `INSTALL_TFS_CURL=true`；根 `Dockerfile` 保留可选安装，复制 NTLM curl **及动态库到最终 distroless 运行层**。仅 builder 安装 curl 无效；不要求用户进入容器安装。
- curl 二进制、依赖和加载器放在独立 `/opt/tfs/`，`/usr/bin/curl` 入口通过该加载器启动。不能覆盖 BusyBox 的 `/lib/libc.so.6`，否则系统 shell 可能因 `GLIBC_2.38 not found` 无法启动；也不能用 `cp --parents` 生成顶层 `/lib64` 目录，与 BusyBox 的同名链接冲突。发布工作流先生成最小运行镜像，执行 Dockerfile 中实际的用户创建和权限设置命令，并以非 root 用户验证 Node 和 NTLM curl，再做完整构建。
- 历史依据：`e3c84a0ad6`、`991d1466f7`。上游重构 Docker 多阶段构建时，要重新确认安装参数、最终复制路径和非 root 用户执行权限。
- 检查：Actions 构建成功、目标标签指向正确 SHA；在目标镜像运行 `docker run --rm --entrypoint /usr/bin/curl <镜像:标签> --version`，输出含 `NTLM`。此镜像构建检查本机尚未执行。

## CUST-002：部署管理器

- 同时维护单文件脚本、Markdown 使用说明、Python 行为测试和 `.github/workflows/test-deploy-script.yml`。服务器只下载一个脚本，不依赖仓库 Python 模块。
- 首次安装下载同分支的 `docker-compose/deploy/` 配套文件；生成独立数据库 / S3 / 认证 / KeyVault 密钥和 RSA JWKS；已有部署不重新生成密钥、不重写 `.env`。
- 选择保存在脚本管理的标准 Compose override；保留其他环境变量、处理 `$` 插值；不覆盖用户自建的 override。更新前备份配置；拉取失败不切换，启动失败恢复旧 override。配置备份不包含数据库、卷或数据库迁移回滚。
- 本轮预制 `TFS_COLLECTION_URL=http://dev.tellhowsoft.com/DefaultCollection`、`TFS_API_VERSION=6.0`。首次安装写入 `.env`；更新已有部署仅在 Compose 有效环境未定义对应键时补进托管 override。已有自定义值和空字符串禁用值都保留，不生成共享 TFS 用户名 / 密码。
- 如果旧安装的缺省值已经写入托管 override，后续改 Collection / 禁用 TFS 要编辑该 override 的对应环境项，或删除这两个项后在 `.env` 配置；override 的优先级高于 `.env`。全程保留文件的托管标记和其他配置。
- `KEY_VAULTS_SECRET` 是 LobeHub 自己已有的加密密钥，不从 TFS 申请。首次安装脚本用 32 个随机字节生成并写入部署目录 `.env`；也可能来自原先的 `docker-compose/setup.sh`。更新时沿用原值。若缺失应先核查旧配置和备份，不能拿新密钥覆盖旧数据的密钥。
- 更新已有部署会在 `up -d --wait` 成功后自动结算运行中的任务（`SETTLE=1` 默认；`0` 关闭，`dry-run` 只预览）：把挂在运行中任务上的操作改为 `interrupted` 并回拨 `updated_at` 20 分钟，用 `KEY_VAULTS_SECRET` 自签内部回调触发 `/api/workflows/task/watchdog` 让任务转 `paused`，再逐个 `POST /api/agent/finalize-abandoned`（Bearer `AGENT_GATEWAY_SERVICE_TOKEN`）兜底残留聊天。依赖应用、Gateway 与 PostgreSQL 已就绪；结算失败只告警，不让部署失败，失败项保持 `running` 等下一次看护收敛。首次安装不执行。
- 更新后自动重跑被中断的会话（`RESUME_AFTER_DEPLOY`，默认 `1`；`0` / `off` / `false` / `no` 关闭，关闭时仍照常结算）：结算前先在 `deploy_resume_queue` 里登记「本次更新打断的会话」，新容器启动时由启动恢复器重跑。清单在把 op 标 `interrupted` **之前**写入，只登记真正在跑的（`agent_operations.status IN ('idle','running',…)`，任务侧还要求 `task_topics.status='running'`）；已 `waiting_for_human` 超过 24 小时的陈留运行不登记。`SETTLE=0` 与 `SETTLE=dry-run` 都不写清单。写入失败只告警，不影响结算与部署结果。
- 待恢复清单表 `deploy_resume_queue`（`packages/database/src/schemas/deployResumeQueue.ts`，迁移 `9000_nosy_tag.sql`）字段：`kind`(`task`/`chat`)、`status`(`pending`/`running`/`done`/`failed`/`skipped`)、`taskId`、`topicId`、`operationId`、`userId`、`workspaceId`、`payload`(jsonb：`lastUserMessage`、`settledAs`)、`attempts`、`error`、`resumedAt`。索引 `(status, created_at)`；**唯一索引 `topic_id`** 保证同一会话只恢复一次，重复部署用 `ON CONFLICT (topic_id) DO UPDATE` 就地重置为 `pending`（`attempts=0`、`error=NULL`、`resumed_at=NULL`）。`user_id` / `workspace_id` 故意不建外键，避免容器停机期间删用户 / 删工作区导致登记失败。
- Fork 自定义数据库迁移统一使用 `9000+` 编号保留区：文件名与 journal `idx` 都落在 9000+（当前 `9000_nosy_tag` 的 `idx` 是 9000），条目永远排在 journal 尾部。drizzle-kit 用「最后一条 `idx` + 1」命名新迁移，所以 fork 后续迁移自动是 9001、9002…，不会占用上游编号；运行时 drizzle-orm 只按 journal 数组顺序执行，并以 `when` 与 `__drizzle_migrations.created_at` 比较判定是否已应用，`idx` 不参与执行判定，所以大编号不改变迁移顺序。
- 上游合并后运行 `bun run db:fork:reconcile`（`scripts/fork/reconcileMigrations.ts`）：把 fork 条目固定到队尾、保证其 `when` 晚于全部上游条目，并按「上游最新快照 + fork 表」重建 `9000_snapshot.json`。`--check` 只检查、需要修复时退出码 1。新增 fork 表时要同步脚本里的 `FORK_TABLES`。
- **绝不把 fork 条目的 `when` 改成未来常数**：判定是「`when` 大于已应用的最大 `created_at` 才执行」，未来值会让之后所有上游迁移被永久静默跳过。只需要保证它比当时最后一条上游条目大 1ms（脚本会在合并后自动修正）。
- 启动恢复器 `apps/server/src/services/deployResume/`（`resumePendingDeployResumes` → `resumeDeployInterruptedRuns`）：在 `src/instrumentation.ts` 的 `register()` 里挂载，条件 `NEXT_RUNTIME==='nodejs' && DATABASE_URL && !VERCEL_ENV && RESUME_AFTER_DEPLOY !== '0'`，写法与既有 `resumePendingAgentTransferJobs` 一致，**catch + log，绝不阻塞启动**。单次启动最多取 20 条（`MAX_PER_BOOT`），并发 5（`CONCURRENCY`），单行最多 3 次尝试（`MAX_ATTEMPTS`），退避 5s（`RETRY_DELAY_MS`），超过 24 小时的陈旧 `pending` / `running` 直接标 `skipped`（`STALE_AFTER_MS`）。跨进程互斥靠数据库 `claim`（`UPDATE … WHERE status='pending'`），同进程另有 `running` Set 防重入。
- 任务恢复复用它自己的服务层入口：`TaskRunnerService.runTask({ taskId, continueTopicId: topicId, extraPrompt: '上一轮因部署更新中断，请先检查已完成部分，再继续未完成的工作。', trigger: 'deploy-resume' })`。`trigger` 新增取值 `'deploy-resume'`（`packages/types/src/task/index.ts`、`task_topics.trigger`、`locales` 的 `taskDetail.runTrigger.deploy-resume`），语义同 `manual`：不消耗定时配额、失败不自动 pause。结算后 topic 已是 `canceled`，`runTask` 的「topic 非 running」前置校验因此放行；成功后往话题插一条「因部署更新中断，已自动继续。」提示（仅首次尝试写，避免重试刷屏）。
- 普通对话恢复走服务层 `startComposerRun`（`apps/server/src/services/aiAgent/composerRun.ts`），**不是** HTTP 自调用 `execAgent`；等价于 UI「重试」：重发 topic 最后一条 `role='user'` 消息（优先用清单里的 `payload.lastUserMessage` 快照，缺失才回查库）。跳过条件：topic 已不存在、关联 op 已是 `done`、topic 已有 live run、op 最后一条 assistant 已是完整回答（登记时 `settledAs` 已区分任务运行与残留聊天）。
- 上游改动需同步检查的接点：`scripts/deploy-custom-image.sh` 的 `reconcile_runs()` / `settle()` 顺序、`src/instrumentation.ts` 的启动块、`TaskRunnerService.runTask` 的签名与 `TaskRunTrigger` 联合类型、`startComposerRun` 的参数形态，以及 `agent_operations` 的 `IN_FLIGHT_STATUSES` 常量。上游若给 `task_topics` 加 `trigger` 枚举约束（当前是 `text().$type<>`），要补迁移。
- 尚未覆盖的边界：只重跑一轮，不做断点续传；多副本同时启动靠 `claim` 只会有一个容器跑；`SETTLE` 未开启的部署（`SETTLE=0`）不会登记；计划任务 / 心跳在下一次 tick 自然恢复，不走本清单；恢复计费不设防（自用部署，用户明确要求全开）。
- 历史依据：`e3c84a0ad6`、`d0b8fa56a2`、`20b371eeb8`、`ecd6a41479`、`a574f77ca9`。后两项分别修复 Compose `$` 反转义和终端不可 seek 的输入问题，合并时不要丢。
- 上游改变服务名、Compose 模板位置、启动命令或健康检查时，同步检查脚本的 `SERVICE`、模板清单和 `--wait` 流程。镜像发布与部署脚本更新是两件事：本地改源码后，服务器拉取旧标签不会得到新功能。
- 更新应用时同时检查 gateway pin：应用服务总是 `compose pull $SERVICE` + `up -d --wait`；若部署中的 gateway 镜像与模板 pin 不一致，把 `ghcr.io/lichao0223/lobehub-gateway:0.6.0` 写进托管 override，随应用一起 `pull gateway` 并以 `up -d --wait gateway $SERVICE` 重建；一致时仍用 `--no-deps` 只更新应用。`postgres` / `redis` / `rustfs` / `searxng` 不拉取也不重建。启动失败恢复旧 override（含 gateway pin）并尽力把 gateway 退回旧 pin。gateway pin 写在同一个托管 override 里，因此 `Manager` 读取 override 时除 `$SERVICE` 外还允许 `gateway` 这个托管服务，否则第二次运行脚本会报「已保存的应用服务名与 SERVICE 不一致」。已有部署的基线 `docker-compose.yml` 只备份不重写；依赖版本由 `docker-compose/deploy/docker-compose.yml` 的 pin 决定。当前 pin：`ghcr.io/lichao0223/lobehub-gateway:0.6.0`（`deploy` 与 `eval` 同步；0.6.0 在 fork 实现 workspace principal，支持工作区设备握手、列表与路由）。Go 网关仍不支持 admin API 与 device tunnels，端口分享入口仍会读不到链接，与版本无关。

## CUST-003：Onlyboxes / Market 部署切换

- 菜单 5 填写 Console 基础 URL、与 Console 一致的 JIT 签名密钥、issuer；菜单 6 检查当前配置。菜单 7 可启动或恢复依赖服务。
- 通过待部署镜像的一次性容器、相同 Compose 网络与环境，签发 JIT 并执行真实 terminal 命令。探测失败不改配置，不重启应用；不是判断本机是否有同名容器。
- 切回 Market 清空托管的 Onlyboxes 参数。Onlyboxes Console /worker 要另行部署，脚本不安装它们；探测不覆盖文件导出所需的 terminalResource。
- 历史依据：`20b371eeb8`。上游修改 Onlyboxes 请求协议、JIT claim、签名、路径或启动参数时，同步修改脚本内 `ONLYBOXES_PROBE` 和协议测试；不能只更新应用 provider。

## CUST-004：Fork 工作流隔离

以下工作流保留 `github.repository == 'lobehub/lobehub' || vars.ENABLE_UPSTREAM_PUBLISH_WORKFLOWS == 'true'` 的执行条件及原有附加条件：

- `.github/workflows/sync-main-to-canary.yaml`
- `.github/workflows/deploy-workbench.yml`
- `.github/workflows/release-desktop-canary.yml`
- `.github/workflows/release-model-bank.yml`
- `.github/workflows/release-sdk.yml`
- `.github/workflows/preview-cli.yml`

历史依据：`f0512669c3`、`2b97b25170`。上游重命名或拆分这些工作流时迁移条件；启用开关前配置相应发布凭据。不要把此限制加到本 Fork 自己的 Docker 镜像发布或常规代码测试上。

## CUST-005：TFS

完整功能、文件、配置、安全边界及实测记录见 [TFS_CUSTOMIZATION.md](TFS_CUSTOMIZATION.md)。合并时至少保持：

1. 独立服务、RPC、前端 service /store/ UI 模块与共享类型；既有项目 / 环境表单中的接点和 en-US /zh-CN 文案。
2. 每位用户一个个人 TFS 身份，同一外部身份也只能绑定一位用户；身份由服务端确认并经既有 KeyVault 加密，不复用他人凭据。
3. 项目创建、绑定仓库、环境创建、环境更新及运行初始化均验证当前用户权限；固定 Collection、URL 校验、不跟重定向、日志脱敏和登出缓存清理。
4. 复用既有 SCM identity 表与唯一约束，当前无需 migration。上游如调整这些表和加密格式，需要迁移兼容方案，不能简单删字段。
5. 代码只初始化到个人工作目录或临时沙箱；公共网盘和旧实例构建入口尚不支持 TFS。详见 TFS 文档的使用限制，不能将 “可保存来源” 误当成 “所有执行方式都已支持”。
6. 本 Fork Docker 工作流的 NTLM curl 构建参数、部署脚本的缺省 Collection/API 配置。
7. TFS 独立的 agent 仓库上下文与云端 CLI 提示：普通服务端 / 浏览器运行、云端 CLI、连接设备 CLI 和桌面本地 CLI 都能读取当前作用域允许的地址、分支与环境；旧对话也按当前项目关联读取。GitHub 的 `GITHUB_REPOS`、预克隆和认证流程保持原逻辑。公开 TFS 项目来源的自动检出使用调用者个人盘，旧的自动项目目录在运行时纠正；手选公共目录仍禁止 TFS 检出。
8. 市场 → 应用里的 TFS 入口卡片：`Marketplace/Apps/catalog.ts` 的 `TFS_APP_ID` 合成条目与 `getAppHome` 跳转、`useMarketplaceApps.ts` 传入的 `tfsConnected`、`AppIcon.tsx` 的图标分支，以及 `apps.summary.tool.tfs` 的 default /en-US/zh-CN 文案。卡片只做入口，绑定与解绑仍在 `/settings/tfs`，不复制 `AppDetail` 渲染；`tfs` 故意不进 `WORKSPACE_SETTINGS_TABS`，因为绑定属于个人而非工作空间。上游重构应用目录时逐个接点复查，不能让卡片消失或退回「无连接」状态。

### TFS 权限与后续 Git 操作补全（2026-11-16）

- 个人设备上的 TFS checkout 会把临时 Git credential helper 随本次 agent 请求传给设备 CLI，后续普通 `fetch`、`pull`、`push` 命令继承同一认证环境。设备必须运行包含该协议字段处理的本 Fork CLI，旧 CLI 会完成首次 checkout 但不会为后续 Git 操作注入凭据；共享设备和工作区设备仍不接收个人凭据。

- 共享 agent 仓库上下文排除调用者私有环境，覆盖 Topic 和无 Topic 任务；GitHub 上下文不改。

- 新增独立 `tfs.git/gitOperation`、`lh tfs git` 和随服务端交付的 TFS CLI shim。后续云端 fetch / 快进 pull / 非强制 push 按当前调用者重新授权，只操作当前 Topic 选中来源，凭据不返回 agent、不落 Git 配置；临时沙箱可用，实际公共盘和旧实例继续拒绝。

- 合并时保留 `services/tfs/{git,gitCommand,cliShim}.ts`、`routers/lambda/tfsGit.ts`、`apps/cli/src/commands/tfs.ts`，以及普通云端 `lh` 预处理和 TFS CLI 启动的派发接点。详细协议、测试和待验收项见 TFS 说明。

- 2026-11-19 上游合并后的沙盒初始化继续区分临时沙盒与公共持久目录：临时沙盒允许调用者个人 TFS 凭据初始化，workspace public drive 拒绝 TFS 克隆和后续 Git 操作；公共盘判断在统一 `resolveSandboxSessionConfig` 路径回归覆盖。

## CUST-006：Fork CLI 发布

- npm 包名是 `@lichao0223/lobehub-cli`，避免占用官方 `@lobehub/cli`。三个本机命令别名仍保留为 `lh`、`lobe`、`lobehub`，因为设备 agent 和连接服务依赖当前可执行入口。
- `.github/workflows/release-cli.yml` 仅在 `lichao0223/lobehub` 的 `canary` 分支运行发布 Job。发布前读取 Fork 包自己的 npm 版本记录，创建 `cli-release/v*` 版本预留标签，构建、打包、发布并校验 npm latest。
- 合并上游 CLI 发布工作流时保留 Fork 的仓库条件、包名、`.tgz` 通配符和 `NPM_TOKEN` 配置。官方包名与官方发布条件不能恢复。

### TFS 仓库上下文补全（2026-11-16）

- 主要实现位于 `apps/server/src/services/tfs/{agentContext,cloudAgentContext,projectCheckout}.ts`；共享运行链路只增加调用接点。桌面 / 浏览器通过 workspace-aware 的 `tfs.agentContext` RPC 获取无凭据上下文，RPC 保留 topic 可见性和 agent-share 访客隔离检查。
- 上下文区分 “项目已关联来源”“对话选中环境” 和 “实际已检出代码”；不宣称元数据等于克隆成功，不把密码 / PAT 或环境变量发给模型。调用者自己的网关管理设备只在空工作目录首次调用时用一次性凭据初始化，初始化成功后同一运行上下文的普通 Git 命令继承临时配置；共享设备、桌面直连和其他未完成个人初始化的命令继续使用设备自身凭据管理器。
- 尚无实际部署的页面 /agent 对话验收；自动化验证及当前边界见 TFS 详细说明。合并时保留浏览器上下文、桌面本地 CLI、服务端运行和云端 / 设备分发的所有接点。

## CUST-008：管理员控制台（P1 已交付，P2 进行中）

完整方案、数据模型、侵入清单与实施偏差见 [ADMIN_CONSOLE_DESIGN.md](ADMIN_CONSOLE_DESIGN.md)；可点击原型见 `prototypes/admin-console/index.html`。P1 分支：`feat/admin-console-p1`（2026-11-23）。验收报告：<http://192.168.14.51:3210/acceptance/89de762f-0f6f-4794-8b27-1eefd95cd09a> （8/8 passed）。

### P1 交付内容

- **数据库**：fork 保留区迁移 `9001_admin_console_settings.sql` 新增单行表 `admin_console_settings`（`id='singleton'`、`config jsonb`、`updated_by`、时间戳）。**0 个上游表结构变更**；`scripts/fork/reconcileMigrations.ts` 的 `FORK_TABLES` 已补该表。
- **业务层**：`packages/business-server/src/adminConsole/permissions.ts`（`isAdminRole`、环境变量名单惰性提权、`adminProcedure`、最后管理员串行锁）；`packages/database/src/models/adminConsole.ts`（列表 / 详情 / 改角色 / 禁用 / 解禁 / 撤会话）；`packages/types/src/adminConsole.ts`。
- **接口**：`adminConsole` router 挂到 `apps/server/src/routers/lambda/index.ts`。`whoami` 用 authed；`listUsers` / `getUser` / `setUserRole` / `banUser` / `unbanUser` / `revokeUserSessions` 用 admin。账号状态只写 Better Auth 已有的 `users.role` / `banned` / `banReason` / `banExpires`，不新增 `is_admin` 列。
- **页面**：`src/features/AdminConsole/*`；`/admin` 注册在 `src/spa/router/desktopRouter.shared.tsx`（`preloadId: 'adminConsole'`），`/admin/users` 为兼容别名；用户菜单入口在 `src/features/User/UserPanel/useMenu.tsx`，仅管理员渲染。移动端不注册。
- **原生端点拦截**：`src/app/(backend)/api/auth/[...all]/route.ts` 对 `POST /api/auth/admin/*` 返回 404（规则在 `src/libs/better-auth/adminEndpointGuard.ts`），保证账号状态唯一写入口是 `adminConsole.*`（§12.6）。
- **环境变量**：`ADMIN_CONSOLE_BOOTSTRAP_EMAILS`（邮箱或用户名，逗号分隔，大小写不敏感）、`ADMIN_CONSOLE_BOOTSTRAP_USER_IDS`。命中且当前非 admin、且「实例无启用 admin」或「从未 bootstrap」时惰性提升为 admin；只升不降，名单移除不自动降权。
- **文案**：`packages/locales/src/default/{common,setting}.ts` 与 `locales/en-US|zh-CN/{common,setting}.json`。

### P1 追加：物理删除用户（2026-11-26）

- 详情抽屉的「危险操作」区可永久删除普通账号：输入账号名确认 + 二次确认；自己与 `admin` 角色不可删除（`SELF_LOCKOUT` / `ADMIN_PROTECTED`）。
- 删除走 `UserModel.deleteUser` 的上游级联（含 share 访客话题、个人频道、项目环境等），新增的 `assertDeletable` 钩子在行锁后复核角色；对象存储由 `apps/server/src/services/adminConsole/userDeletion.ts` 回收独占文件。
- 无墓碑、无软删除：邮箱 / SSO 身份释放，可重新注册或单点登录重建账号。细节与合并检查点见 [ADMIN_CONSOLE_DESIGN.md §18](ADMIN_CONSOLE_DESIGN.md#18-cust-008-p1-追加物理删除用户2026-11-26)。

### 共享文件改动（§8.2）

| 文件                                              | 改动                                           |
| ------------------------------------------------- | ---------------------------------------------- |
| `apps/server/src/routers/lambda/index.ts`         | +2，挂载 `adminConsole`                        |
| `src/spa/router/desktopRouter.shared.tsx`         | +4，注册 `/admin`                              |
| `src/features/User/UserPanel/useMenu.tsx`         | +3，菜单入口接线                               |
| `src/features/NavPanel/routeKey.ts`               | +5，`admin → admin` 单点映射（控制台自有侧栏） |
| `src/app/(backend)/api/auth/[...all]/route.ts`    | +7，拦截原生 admin 端点                        |
| `packages/database/src/index.ts`                  | +1，导出 model                                 |
| `packages/database/src/schemas/index.ts`          | +1，导出 schema                                |
| `packages/database/migrations/meta/_journal.json` | +7，注册 9001                                  |
| `packages/types/src/index.ts`                     | +1，导出类型                                   |
| `packages/locales/src/default/common.ts`          | +2                                             |
| `packages/locales/src/default/setting.ts`         | +60                                            |
| `locales/{en-US,zh-CN}/{common,setting}.json`     | 各 +2 / +58                                    |
| `scripts/fork/reconcileMigrations.ts`             | `FORK_TABLES` +1 项（其余为格式化）            |

§8.2 原列 8 个文件只覆盖 P2 运行时接点；P1 实际超出清单的都是**注册类单点追加**（包入口导出、迁移 journal、i18n 文案、鉴权拦截、NavPanel key）。逐项理由与验收口径见设计文档 §15；没有修改上游表结构、`src/features/Settings/**` 或 `updateSettings` 策略。

### 上游合并时必须保留

1. 迁移 9001 保持在 journal 队尾、`idx` 在 9000+ 保留区；合并上游后跑 `bun run db:fork:reconcile`。
2. `adminConsole` router 挂载、`/admin` 路由 / `preloadId` / 菜单入口、`whoami` 守卫。
3. `users.role` 仍是唯一管理员来源；不新增 `is_admin`，不启用 Better Auth 原生 `/api/auth/admin/*`。
4. 禁用级联顺序：① `api_keys.enabled=false` → ② 写 `banned` / `banReason` / `banExpires` → ③ 尽力撤 session。**解禁不恢复 API Key**。
5. 最后管理员保护（`pg_advisory_xact_lock(hashtext('admin_console:last_admin'))`）与自助操作 `SELF_LOCKOUT` 的 `CONFLICT` 语义。
6. en-US /zh-CN 文案与 en-US 源文案同步；上游改 `users` 表、`api_keys` 或 Better Auth admin 插件时会话字段时逐项复查。
7. `src/proxy.ts` 的 matcher 保留 `/admin` 与 `/admin/(.*)`：否则 `/admin` 深链会被 Next 的 not-found 重定向回首页，控制台只在 SPA 内部跳转时可用。

### P2（进行中）

- 2026-11-24（T-55，P2-1）：`packages/model-bank/src/modelProviders/tellhow.ts`（`id: 'tellhow'`、名称经 `modelProvider:tellhow.title` 本地化、`showConfig: false` / `proxyUrl: false` / `showApiKey: false` / `disableBrowserRequest: true`，用户侧无密钥与地址入口）与 `src/aiModels/tellhow.ts`（空目录，运行时由管理员目录注入）已落地；`ModelProvider.Tellhow` 追加；共享文件 +1（`aiModels/index.ts` 导出）、+1（`const/modelProvider.ts`）、+3（`modelProviders/index.ts` 的 import / 列表注册 / 公开导出）；`packages/model-runtime/src/runtimeMap.ts` 将 tellhow 映射到 `LobeOpenAI`（OpenAI 兼容）。

- 文案：`packages/locales/src/default/modelProvider.ts` 与 `locales/{en-US,zh-CN}/modelProvider.json` 增加 `tellhow.title`；provider card 的 `name` / `description` 使用 `modelProvider:tellhow.title` / `providers:tellhow.description` 键（不写字面量），默认说明文本由 `packages/locales/src/default/providers.ts` 提供，en-US /zh-CN 在 `providers.json` 手写 `tellhow.description`。

- **P2-2 `config.ai`（已实现，2026-11-24）**：`packages/types/src/adminConsole.ts` 增加 `AdminConsoleAiConfig` / `AdminConsoleAiConfigView` / `AdminConsoleAiKey` / `AdminConsoleAiDefaults` / `AdminConsoleAiLastTest` / `CompanyModel`（`type` 复用 `model-bank` 的 `AiModelType`）。`packages/business-server/src/adminConsole/modelService.ts` 负责校验（http (s) baseURL、模型 id 唯一、类型属于 `AiModelType`）与写入；API Key 复用 `apps/server/src/modules/KeyVaultsEncrypt` 加密，只把 `last4` 返回给管理端。设置行仍写 P1 的 `admin_console_settings` 单例；P2 将 settings 方法提取为 `AdminConsoleSettingsModel`（`AdminConsoleModel` 继承它），`updateSettingsConfig` 用 `updatedAt` 做乐观锁，过期返回 `CONFLICT` / `CONFIG_CONFLICT`。接口 `getModelServiceConfig` / `updateModelServiceConfig` 挂在 `adminConsole` router 的 `adminProcedure` 下；**不新增迁移，不写 `user_settings`**。

- 新增文件：`packages/business-server/src/adminConsole/modelService.ts`、`apps/server/src/routers/lambda/adminConsole/modelService.ts` 及其单测。`packages/business-server/package.json` 增加 `model-bank` 依赖（校验枚举用）。

- 单测覆盖：KeyVault 密文落库与 `last4` 脱敏、类型 / 地址 / 重复 id / 默认模型校验、乐观锁冲突、tRPC 响应不含明文或密文、非管理员 `ADMIN_REQUIRED`、`user_settings` 三列不变。

- **P2-3 `companyProvider` 与运行时注入（已实现，2026-11-24）**：新增 `packages/business-server/src/companyProvider.ts`，作为 `config.ai` 的唯一读取层 —— 单例行 + `KeyVaultsGateKeeper` 解密，5 s 进程内缓存（并发共享一次读，读失败保留上次成功配置），只输出 `open && !removedAt` 的模型；`enabled: false` / 缺地址 / 缺密钥一律为 `null`（默认关闭）。同步快照 `getCompanyProviderRuntimeSnapshot()` 供 `getParamsFromPayload`（保持同步、签名不变）使用，`resolveCompanyProviderParamsOrThrow()` 负责「有配置就注入、关闭就抛可读错误」；`initModelRuntimeFromDB` 先 `ensureCompanyProviderReady()`（仅 tellhow 触发读库）。凭据优先级：payload 自带 > 控制台 > `TELLHOW_API_KEY` / `TELLHOW_PROXY_URL` > `NoAvailableProvider` 可读错误（400 + 固定文案，提示切换模型）；用户自带 baseURL 时绝不附带公司 Key。`withCompanyProviderCatalog()` 合并 `aiProvider.tellhow.enabled` / `enabledModels` / `serverModelLists`（`fetchOnClient: false`），`globalConfig` 只加一处调用；保存配置后 `invalidateCompanyProviderCache()` 立即生效。新增 `companyProviderFetch()`（`ssrfSafeFetch` + 本条地址放行，IP 进 `allowIPAddressList`、域名仅该次调用允许内网），供 P2-4 的测试连接与目录同步复用。

- 共享文件（P2-3）：`apps/server/src/globalConfig/index.ts` +4/−1、`apps/server/src/modules/ModelRuntime/index.ts` +23/−3（import 5、`canUseServerProviderConfig` 5/−3、tellhow 分支 9、预热 4，均 ≤10 行 / 处）。新增依赖：`packages/business-server` 增加 `@lobechat/ssrf-safe-fetch`。

- 单测（P2-3）：`apps/server/src/modules/ModelRuntime/companyProvider.test.ts` 15 项、`tellhow.test.ts` 4 项、`companyProvider.integration.test.ts` 3 项（PGlite + 真实 `AiInfraRepos`：启用即列出、关闭即消失、用户视图无明文 / 密文）。

- **P2-4 测试连接与目录同步（已实现，2026-11-24）**：新增 `packages/business-server/src/adminConsole/modelCatalog.ts`，提供 `testModelServiceConnection`（`GET {baseURL}/models`，返回 `{ ok, latencyMs, modelCount, errorCode? }` 并写入 `config.ai.lastTest`；未启用也可测试）与 `refreshModelCatalog({ apply, expectedUpdatedAt? })`（新增 `source: 'sync'` / `pending: true` / `open: false`，上游消失只写 `removedAt` 不删除，已存在行的 `name` / `open` / `type` 不被覆盖，`apply: false` 只返回 diff，`apply: true` 仅在确有变化时经 `updateConfig` 写入并走乐观锁，重复 apply 幂等）。错误码沿用 `ADMIN_CONSOLE_ERROR`：`PROVIDER_NOT_CONFIGURED` / `PROVIDER_AUTH_FAILED` / `PROVIDER_HTTP_ERROR` / `PROVIDER_INVALID_RESPONSE` / `PROVIDER_UNREACHABLE` / `PROVIDER_TIMEOUT`（超时默认 10 s，可覆盖）。出站统一 `companyProviderFetch()`（`ssrfSafeFetch` + 本条地址放行，响应体上限 1 MiB）。`packages/business-server/src/companyProvider.ts` 追加 `readCompanyProviderCredentials()`（管理员操作可忽略 `enabled`）与 `companyProviderFetch` 的额外 SSRF 选项参数。

- 接口（P2-4）：`testModelServiceConnection`（mutation）/ `refreshModelCatalog`（mutation，`{ apply, expectedUpdatedAt? }`）追加在 fork 自有 `apps/server/src/routers/lambda/adminConsole/modelService.ts`，均走 `adminProcedure`；**未改任何 §8.2 共享文件**。

- 单测（P2-4）：`apps/server/src/routers/lambda/adminConsole/modelCatalog.test.ts` 51 项（类型推断、新增 / 消失 / 未变化 / 恢复 / 幂等 diff、管理员编辑不被覆盖、错误码映射、超时、apply 幂等）；`modelCatalog.router.test.ts` 9 项（PGlite + tRPC：两接口 admin 可用、非管理员 `ADMIN_REQUIRED`、`lastTest` 落库、dry-run 不写、apply 后新增关闭待确认、二次 apply 不写、非法存量类型拒绝）。

- **P2-5 `/admin` 模型服务页（已实现，2026-11-24）**：新增 `src/features/AdminConsole/ModelService/*`（Service connection / Model catalog / Defaults 三张卡片）与 `src/routes/(main)/admin/model-service`，挂在既有 `adminConsoleRoute` 下（未改共享路由文件）。页面覆盖保存、测试连接、目录搜索 / 类型筛选 / 开放开关、手工增删改与同步 diff 预览；错误码统一走 `handleError`，乐观锁冲突弹「刷新」确认框。

- **P2-6 用户侧联调与真实验收（2026-11-24）**：在本地真实运行环境（真实 Next + Vite SPA + Postgres/Redis + 本地 OpenAI 兼容网关 + 本地 QStash）完成 §11 P2 八条验收：
  - 新注册普通用户在「设置 → 服务商」看到 **Tellhow AI** 位于 **Enabled** 分组，页面上没有任何密码输入框；管理员开放的 `tellhow-chat-pro` / `tellhow-chat-lite` 出现在聊天模型列表，未开放的 embedding /vision 不出现。
  - 用 `tellhow-chat-pro` 完成一次真实对话：上游收到带 `Authorization: Bearer` 的 `/v1/chat/completions`，回复落库并在界面渲染。
  - 管理员关闭某个模型后用户模型列表即少一项（恢复后回来）；`enabled: false` 后 Tellhow 从用户侧消失，已有会话的下一次请求返回可读错误而不是 500。
  - 目录同步：新增 4 个模型全部 `pending`（Needs review）且 `open: false`；上游移除的 `tellhow-vision` 只写 `removedAt`，目录行仍保留，重新出现后 `removedAt` 被清除。
  - 管理端「Test connection」返回 `Connected · 148ms · 4 models`；改成错误密钥后返回 `PROVIDER_AUTH_FAILED`；改回后 `ok: true / 570ms / 3 models`，证明地址与密钥改动对下一次请求生效。
  - 设置页、对话与 `adminConsole.getModelServiceConfig` 的响应都不含明文或密文密钥（`config.ai.apiKey` 只剩 `last4` / `updatedAt`，请求体里只有掩码占位）；`user_settings` 的 `key_vaults` / `general` / `language_model` 三列 md5 在保存配置前后完全一致。
  - **联调发现并修复**：`/admin` 与 `/admin/model-service` 深链在 Web 根路径返回 307 回首页（`src/proxy.ts` matcher 未包含 `/admin`），菜单内跳转之外无法直达 / 刷新。已补 `/admin`、`/admin/(.*)` 并加 `src/proxy.test.ts` 回归用例。
  - **交付方式**：PR #8 已 merged 到 canary（base `canary`，2026-11-24T05:59:35Z）；P2-6 修复另以合并提交 `6dfaa3ec85` 直接推送 `origin/canary`（本机没有 `gh` 与可用的 GitHub token，无法新开 PR 或编辑 PR #8 描述）。合并后仍需人工给 PR #8 补验收链接与共享文件清单。

- 验收报告：<http://192.168.14.51:3210/acceptance/98d0b60e-0026-4e7f-ab48-23d4091cd271>。

### P2（状态）

§11 P2 八条已在真实环境逐条验收，证据见 `ADMIN_CONSOLE_DESIGN.md` §15.7 与验收报告；剩余仅为有 GitHub 凭证时补开 PR。范围与失败态见设计文档 §3–§7、§13.3；§14 的四项产品假设结论已回写。

## CUST-009：管理员统一实验室（Labs）开关

设计与三道闸门见 [ADMIN_CONSOLE_DESIGN.md §16](ADMIN_CONSOLE_DESIGN.md#16-cust-009管理员统一-labs-开关)。核心约束：**实验室开关必须挂在 `users.preference.lab` 链上，不能另建 feature flags 清单**，否则上游新增 lab 时本 Fork 需要维护第二份列表，自动跟随就断了。

### 功能与入口

- **管理员** `/admin/labs`（控制台侧栏「实验室」）：控制方式（每位用户 / 管理员统一控制）、实验矩阵、内部开关、只读标注、显式保存与 `expectedUpdatedAt` 乐观锁。当前运行面跑不起来的实验（`businessOnly` 且无企业功能、Web 上的 `desktopOnly`）整行不显示。矩阵行来自上游 `ALL_LAB_FEATURES`，文案走既有 `labs` i18n 命名空间 → 上游新增 / 删除 / 改名 lab 与文案阶段全部自动跟随。
- **普通用户**：`admin` 模式下设置侧栏没有「实验室」、设置搜索搜不到实验室项、直连 `/settings/labs` 回落到外观页；`user` 模式（默认，且未配置时也是它）与上游行为完全一致，个人 Labs 页可见可切。
- **管理员自己**：仍可打开个人 Labs 页（`isAdmin`），但其 `preference.lab` 同样被部署开关覆盖 —— 读时覆盖对所有人生效，差别只在页面是否可见。
- **语义**：admin 模式下未显式开启的 lab = 关，**不回落个人偏好**；保留 `mode: 'user'` 作为回滚阀。

### 2026-11-27 增量：详情对齐 + 人群共享

- **详情**：`/admin/devices/:deviceId` 整页，服务端 `adminConsole.{getDeviceOverview,getDeviceActivity,getDeviceAgents,getDeviceWorkingDirs,listProjectDirectory,statPath,getLocalFilePreview,createTerminalSession,readTerminal,writeTerminal,resizeTerminal}`，全部以设备持有人为主体；managed cloud 设备拒绝网关读取，离线返回空。
- **人群载体**：`/admin/workspaces` 复用 `WorkspaceModel` / `WorkspaceMemberModel`，管理员创建工作区即为 owner；工作区是**单 owner**（`workspace_members_unique_active_owner_idx`），控制台只管理 `admin` / `member`，owner 只读。
- **共享**：`adminConsole.{listDeviceShares,shareDeviceToWorkspace,revokeDeviceShare}`，写入 `share_origin='admin'` + `shared_by_user_id`；强制 `public`；以持有人主体 `enrollWorkspace`，注册失败回滚连接。
- **成员侧守卫**：`apps/server/src/routers/lambda/device/workspace.ts` 的 `assertNotAdminShare` 拦截 `removeWorkspaceDevice` / `setWorkspaceDeviceVisibility` / `updateWorkspaceDevice` / 重新共享覆盖，工作区 owner 也不例外；`useCanEditDevice` 对 `sharedByAdmin` 返回 false，成员端卡片不再渲染空的「…」菜单、详情页不显示重命名 / 目录编辑，只保留「由管理员共享」标签与只读说明。
- **合并注意**：`device/registry.ts` 的设备列表新增 `sharedByAdmin`，`DeviceWorkspaceShare` 新增 `adminShared`；在上游改这两个文件的 PR 上合并时保持该字段。
- **迁移合并注意**：`9002_device_admin_share.sql` 是 fork 对**上游表** `devices` 的 ALTER。`scripts/fork/reconcileMigrations.ts` 的 `FORK_TABLE_DELTAS` 已记录这两列与外键，重建 9002 快照时会叠加，`bun run db:fork:reconcile --check` 可通过。若以后 fork 再改上游表，必须在该常量里补同样的结构增量；运行时仍以 SQL 文件为准。

### 配置与数据来源

- 零迁移、零新表：`admin_console_settings.config.labs = { mode: 'user' | 'admin', flags: { [flag]: boolean } }`（复用 CUST-008 的单例行）。`flags` 稀疏，只存被显式打开的项。
- 解析：`effectiveLab = mode === 'user' ? user.preference.lab : { ...DEFAULT_PREFERENCE.lab, ...flags }`，唯一实现在 `packages/business-server/src/labs/resolver.ts`；存储层 `packages/business-server/src/adminConsole/labs.ts` 委托它，避免客户端负载与服务端 gate 语义漂移。
- 注册表 = 上游 `UserLabSchema`（完整列表）。不拿 `DEFAULT_PREFERENCE.lab` 当白名单 —— 它只含少量非 `false` 默认项，会把 `enableSelfLearning` 等真实 lab 丢掉。上游删除的键成为孤儿键，读取时静默丢弃；写入校验拒绝未知键。
- 5 秒进程内缓存（`resolveLabOverrides`），写入后 `invalidateLabOverrides` 立即失效；未配置、读失败、结构损坏一律回落到 `user` 模式，绝不因为读失败覆盖所有用户的偏好。

### 权限与运行边界

- 写入只经 `adminConsole.updateLabsConfig`（`adminProcedure`，角色与「最后管理员」语义沿用 CUST-008），带乐观锁；非管理员调用返回 `ADMIN_REQUIRED`。
- 读时覆盖点：① `user.getUserState` 返回前替换 `preference.lab`，并附带 `isAdmin` / `labsMode`；② 服务端 gate：agentSignal `featureGate`（自进化总闸）、`runSettings`（专家经验注入）、`codexDeviceRuntime` / `codexCollaboration`（hetero 能力）、`nightlyReview`（复盘用户筛选原始 SQL 在 admin 模式退化为 JS / 参数三态）；③ 客户端可见性：设置侧栏、工作区设置侧栏、设置搜索、Labs 路由、工作区 Labs 路由。
- **不写任何用户的 `preference.lab`**（不做全表 UPDATE），不改 `settingsRouter.updatePreference` 与 `featureFlags`。
- `enablePageCollab` 只读展示：另有部署级 `ENABLE_PAGE_COLLAB` 网关，单独开关不生效；`businessOnly` 项在自托管部署、`desktopOnly` 项在 Web 控制台整行不显示（桌面壳内才出现），避免出现打开也无效果的开关；`enableTaskVerify` 这类「有 selector、无 Labs 页入口」的项单列在「内部开关」区。

### 共享文件接点（上游文件，逐文件行数）

| 文件                                                                             | 改动      | 说明                                                              |
| -------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------- |
| `apps/server/src/routers/lambda/user/profile.ts`                                 | +10/−1    | `getUserState` 覆盖 `preference.lab`，追加 `isAdmin` / `labsMode` |
| `apps/server/src/services/agentSignal/featureGate.ts`                            | +9/−15    | 自进化 gate 改走 resolver，删掉本地判定                           |
| `apps/server/src/services/agentSignal/services/selfIteration/review/schedule.ts` | +10/−3    | 复盘调度 gate 走 resolver                                         |
| `apps/server/src/services/aiAgent/pipeline/runSettings.ts`                       | +3/−1     | 专家经验注入 gate                                                 |
| `apps/server/src/services/aiAgent/pipeline/codexDeviceRuntime.ts`                | +3/−1     | hetero 能力 gate                                                  |
| `apps/server/src/services/aiAgent/pipeline/heteroDispatch/codexCollaboration.ts` | +3/−1     | 同上                                                              |
| `apps/server/src/services/aiAgent/runFacts.ts`                                   | +3/−0     | 给 gate 暴露 db                                                   |
| `packages/database/src/models/agentSignal/nightlyReview.ts`                      | +12/−1    | 原始 SQL 谓词在 admin 模式接收三态参数                            |
| `packages/types/src/user/preference.ts`                                          | +12/−0    | `UserInitializationState` 增加 `isAdmin` / `labsMode`             |
| `src/features/Settings/labs/features.ts`                                         | +8/−1     | `ALL_LAB_FEATURES` 改为具名导出（矩阵唯一数据源）                 |
| `src/features/Settings/features/SettingsContent.tsx`                             | +9/−0     | 直连 `/settings/labs` 回落外观页                                  |
| `src/features/Settings/hooks/useCategory.tsx`                                    | +5/−1     | 个人设置侧栏入口隐藏                                              |
| `src/features/WorkspaceSetting/hooks/useCategory.tsx`                            | +5/−1     | 工作区设置侧栏入口隐藏                                            |
| `src/features/SettingsSearch/items.ts`                                           | +6/−4     | 搜索结果按可见性过滤                                              |
| `src/features/SettingsSearch/useSettingsSearch.ts`                               | +6/−0     | 传入 `labsVisibility` 上下文                                      |
| `src/routes/(main)/[workspaceSlug]/settings/labs/index.tsx`                      | +24/−1    | 工作区 Labs 路由拦截                                              |
| `packages/locales/src/default/setting.ts`                                        | +60/−0    | 控制台文案（注册类追加）                                          |
| `locales/{en-US,zh-CN}/setting.json`                                             | 各 +46/−0 | 同上                                                              |

Fork 自有新增：`packages/business-server/src/labs/{resolver,index}.ts`、`packages/business-server/src/adminConsole/labs.ts`、`apps/server/src/routers/lambda/adminConsole/labs.ts`、`src/features/AdminConsole/Labs/{index.tsx,matrix.ts,draft.ts,style.ts,visibility.ts,visibilityModel.ts}`、`src/features/AdminConsole/hooks/useAdminLabs.ts`、`src/routes/(main)/admin/labs/index.tsx`、`packages/business-server/vitest.config.mts`（含 9 个测试文件）。CUST-008 自有的 `packages/database/src/models/adminConsole.ts`（+59）、`packages/types/src/adminConsole.ts`（+38）、`src/services/adminConsole.ts`（+12）、`src/features/AdminConsole/{route.tsx,Layout/Body.tsx}`（+6 / +6−1）、`apps/server/src/routers/lambda/adminConsole/index.ts`（+2）属于在同一 fork 文件内追加，不计入上游共享接点。

### 回归命令

本机没有 `bun`，`bun run check` 按其组成分别执行：

```bash
pnpm exec oxlint <changed-files>                                    # lint
cd packages/business-server && ../../node_modules/.bin/vitest run   # resolver / 读取点 / 孤儿键 / userState
node_modules/.bin/vitest run src/features/Settings/labs src/features/AdminConsole/Labs src/features/SettingsSearch/items.test.ts
node_modules/.bin/vitest run apps/server/src/routers/lambda/user/profile.labs.test.ts \
  apps/server/src/services/agentSignal/__tests__/featureGate.test.ts \
  apps/server/src/services/agentSignal/services/selfIteration/review/__test__/schedule.test.ts \
  packages/database/src/models/agentSignal/__tests__/nightlyReview.test.ts
node_modules/.bin/tsrs --noEmit -p tsconfig.type-check.json         # 全仓类型检查
```

### 真实验收（2026-11-25）

环境：本分支工作树的全栈 dev server（Next `http://localhost:29514` + Vite `http://localhost:23473`），测试库 Postgres 5434 / Redis 6380；身份为普通用户 `member@lobehub.com` 与管理员 `agent-testing@lobehub.com`。六项结论：

1. **默认态**：删除 `config.labs` 后，member 设置侧栏有「实验室」，`/settings/labs` 正常渲染 10 个开关，切换「项目工作空间」后刷新仍为开 —— 与上游一致。
2. **admin 模式**：管理员在 `/admin/labs` 切到「管理员统一控制」，只开「项目工作空间」「自进化」并保存后，member 侧栏无「实验室」、搜索「实验室」显示「未找到与 "实验室" 相关的设置」、直连 `/settings/labs` 落到 `/settings/appearance`。
3. **开启项可用**：member 主页侧栏出现 `/projects` 入口（`enableProjects` 走客户端 selector）；member 个人偏好此时全为关，服务端 `user.getUserState` 仍返回 `enableProjects: true`、`enableSelfLearning: true`，证明读取覆盖 + 服务端 gate 数据源放行。
4. **未开启项关闭**：member 个人偏好 `enableOAuthApps: true`，admin 模式下未开启该项 → 侧栏「OAuth 应用」消失、`getUserState` 返回 `enableOAuthApps: false`（不回落个人偏好）。
5. **5 秒内生效**：保存到 member 服务端负载改变实测 **515 ms**，未重启服务、未重新登录。
6. **回滚**：切回「每位用户」并保存后，member 的 `/settings/labs` 与个人偏好立即恢复；**上游跟随**：临时给 `ALL_LAB_FEATURES` 加假项后 `/admin/labs` 自动多一行、`catalog.test.ts` 按预期失败（拒绝无 selector 的条目），还原后恢复。

验收报告：<http://192.168.14.51:3210/acceptance/424bc1bf-5389-459b-a49c-7a22f1936aa7>。

### 上游合并时必须保留

1. `src/features/Settings/labs/features.ts` 的 `ALL_LAB_FEATURES` 必须保持 `export` 且不被上游改回非导出；矩阵行从它派生，不要改成维护第二份列表。
2. `UserLabSchema` 仍是 lab 注册表 —— 上游新增 / 删除 lab 时，先看 `src/features/Settings/labs/catalog.test.ts` 与 `packages/business-server/src/labs/{readPoints,orphanFlags}.test.ts` 是否报警，再决定补 catalog 还是加白名单。
3. `user.getUserState` 的 `preference.lab` 覆盖与 `isAdmin` / `labsMode` 字段不能被上游的 state 重构吞掉；上表 4 处服务端 gate 必须仍经 `resolveEffectiveLabForPreference` / `resolveLabGate`。
4. `config.labs` 是 **fork 自有字段**：上游若调整 `admin_console_settings.config` 或新增其他 `config.*` 消费者，用 `updateSettingsConfig({ labs })` 的局部合并写入，不要整行覆盖；本 Fork 不加迁移、不加表。
5. `/admin/labs` 路由、控制台侧栏入口、`adminConsole.labs` 过程与乐观锁语义保留。
6. 客户端可见性 5 处接点（两个 `useCategory`、`SettingsSearch` 两处、Labs 路由）保留；上游重构设置页结构时按新的 tab 注册点重新接一次，而不是整体回退文件。

### 当前发布状态

验收已通过并发布（<http://192.168.14.51:3210/acceptance/424bc1bf-5389-459b-a49c-7a22f1936aa7>），代码已合入 `canary`（2026-11-25，`2bcbbb2bfc`，父提交 `3ffc920630` + `0e603986ab`）；本机无 `gh` CLI 与 GitHub token，未开 PR，合入以直接推送的 merge 提交完成。`feat/admin-labs` 仍未删除，保留到下一次上游同步确认无回归后清理。

## CUST-010：管理控制台设备总览（只读，跨用户）

设计与偏差见 [ADMIN_CONSOLE_DESIGN.md §17](ADMIN_CONSOLE_DESIGN.md#17-cust-010管理控制台设备总览)。核心语义：这是**机器台账 + 详情复刻**。列表仍是机器台账（谁有一台什么设备、在不在线），**不做 owner 过滤**，管理员能看到全库所有行（含他人个人设备、所有工作区设备含 `private`）；**列表不返回任何文件系统路径**。

详情页（`/admin/devices/:deviceId`，2026-11-27 起）改为对齐个人端 `/settings/devices/:id`：整页、Tabs「概览 / 文件目录 / Agent 运行时」，读操作一律**以设备持有人为主体**在服务端解析（客户端传入的 `ownerId` 只用于定位行，不构成越权依据），因此管理员能看到该设备的工作目录、运行中的话题、绑定的 Agent、目录与文件预览、Agent 运行时与终端。这推翻了原先「管理员看不到设备在哪个目录干活」的边界；`devices.metadata` 仍逐键投影，`recent_cwds` 仍不读。

### 功能与入口

- **管理员** `/admin/devices`（控制台侧栏「设备」，`MonitorSmartphone` 图标，正式导航项非隐藏暗门）：跨用户设备列表 + 顶部计数（总 / 个人 / 工作区 / 按平台 / 近 7 天活跃 / 工作区数）+ 筛选（范围 personal/workspace、平台、可见性 private/public、在线三态）+ 搜索（`q`，匹配 hostname / 用户名）+ 分页；行点击进入详情整页（概览 / 文件目录 / Agent 运行时，见下）。
- **写操作仅限「共享」**：管理员可把在线个人设备共享到工作区（`public`）、撤销共享；不提供删除、改可见性、改别名。跨用户删除仍被拒绝，且 `devices` 是 upsert 语义（删掉下次连接自动回来）。
- **普通用户**：无侧栏入口；三个 procedure 全部走 `adminProcedure`，非管理员返回 `FORBIDDEN ADMIN_REQUIRED`，无会话 401。

### 共享文件接点（上游文件，逐文件行数）

| 文件                                                           | +        | −        | 说明                                                                                                                |
| -------------------------------------------------------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/services/deviceGateway/index.ts`              | +84      | −32      | **授权偏差**：抽出 `toDeviceAttachments()`（纯重构，行为不变）+ 新增 `readDeviceList()`，见下方「为什么必须改这里」 |
| `apps/server/src/services/deviceGateway/index.devices.test.ts` | +72      | 0        | 上述新方法的测试（上游同文件追加，不改既有用例）                                                                    |
| `packages/locales/src/default/index.ts`                        | +2       | 0        | 注册新命名空间 `adminConsole`（`import adminConsole from './adminConsole'` + `resources` 首项）                     |
| `packages/locales/src/default/setting.ts`                      | 0        | −273     | 230 条 `adminConsole.*` 键迁往 `adminConsole.ts`（含 42 条值续行 + 1 条注释）                                       |
| `locales/en-US/setting.json`                                   | 0        | −230     | 同上，迁往 `locales/en-US/adminConsole.json`                                                                        |
| `locales/zh-CN/setting.json`                                   | 0        | −230     | 同上，迁往 `locales/zh-CN/adminConsole.json`                                                                        |
| **合计（6 个）**                                               | **+158** | **−765** | 四个 locale 文件自 `merge-base`(`5489db1143`) 起上游提交数为 **0**；两个 `deviceGateway` 文件同样为 **0**           |

**为什么必须改 `deviceGateway`（任务书原本列为禁改，已获授权）**：上游 `readDevices` 在传输失败时回落 `queryDeviceList` 的 `[]`，管理端会把「网关没答」渲染成「这个人的设备全都没上线」—— 用户明确不接受这个谎言。`readDeviceList` 是**唯一**能区分「网关不可达」与「没有在线设备」的接法；`queryDeviceList` 保持原样（其既有调用方都把在线集当提示、本就接受 `[]`），因此是**单向新增 + 一次纯重构**，不改变任何既有调用方行为。约束：`deviceGateway` 的其余文件（`routers/lambda/device/**`、`packages/device-gateway-client/**`、`packages/database/src/{models,schemas}/device.ts`、`src/features/DeviceManager/**`、`src/store/device/**`）仍**零改动**。

Fork 自有新增（21 个文件，不产生合并冲突面）：`packages/types/src/adminConsole.device.test.ts`、`packages/locales/src/default/adminConsole.ts`、`locales/{en-US,zh-CN}/adminConsole.json`、`packages/database/src/models/__tests__/adminConsole.devices.test.ts`、`apps/server/src/routers/lambda/adminConsole/{devices.ts,devices.test.ts}`、`src/features/AdminConsole/Devices/{index,DeviceRow,DeviceDetailDrawer,PresenceBadge,platform,style}.tsx`+`{detail,utils,useDeviceFilters}.ts`+3 个测试、`src/features/AdminConsole/hooks/useAdminDevices.ts`、`src/routes/(main)/admin/devices/index.tsx`。Fork 自有修改（18 个，其中 16 个是 i18n 命名空间迁移的净零 / 负行改动）：`packages/types/src/adminConsole.ts`(+170)、`packages/database/src/models/adminConsole.ts`(+317/−3)、`src/services/adminConsole.ts`(+23)、`apps/server/src/routers/lambda/adminConsole/index.ts`(+2)、`src/features/AdminConsole/{route.tsx,Layout/Body.tsx,Layout/Header.tsx,Labs/index.tsx}`、`ModelService/*`(7)、`UserManagement/*`(3)。

### 2026-11-27 增量：详情对齐 + 人群共享

- **详情**：`/admin/devices/:deviceId` 整页，服务端 `adminConsole.{getDeviceOverview,getDeviceActivity,getDeviceAgents,getDeviceWorkingDirs,listProjectDirectory,statPath,getLocalFilePreview,createTerminalSession,readTerminal,writeTerminal,resizeTerminal}`，全部以设备持有人为主体；managed cloud 设备拒绝网关读取，离线返回空。
- **人群载体**：`/admin/workspaces` 复用 `WorkspaceModel` / `WorkspaceMemberModel`，管理员创建工作区即为 owner；工作区是**单 owner**（`workspace_members_unique_active_owner_idx`），控制台只管理 `admin` / `member`，owner 只读。
- **共享**：`adminConsole.{listDeviceShares,shareDeviceToWorkspace,revokeDeviceShare}`，写入 `share_origin='admin'` + `shared_by_user_id`；强制 `public`；以持有人主体 `enrollWorkspace`，注册失败回滚连接。
- **成员侧守卫**：`apps/server/src/routers/lambda/device/workspace.ts` 的 `assertNotAdminShare` 拦截 `removeWorkspaceDevice` / `setWorkspaceDeviceVisibility` / `updateWorkspaceDevice` / 重新共享覆盖，工作区 owner 也不例外；`useCanEditDevice` 对 `sharedByAdmin` 返回 false，成员端卡片不再渲染空的「…」菜单、详情页不显示重命名 / 目录编辑，只保留「由管理员共享」标签与只读说明。
- **合并注意**：`device/registry.ts` 的设备列表新增 `sharedByAdmin`，`DeviceWorkspaceShare` 新增 `adminShared`；在上游改这两个文件的 PR 上合并时保持该字段。
- **迁移合并注意**：`9002_device_admin_share.sql` 是 fork 对**上游表** `devices` 的 ALTER。`scripts/fork/reconcileMigrations.ts` 的 `FORK_TABLE_DELTAS` 已记录这两列与外键，重建 9002 快照时会叠加，`bun run db:fork:reconcile --check` 可通过。若以后 fork 再改上游表，必须在该常量里补同样的结构增量；运行时仍以 SQL 文件为准。

### 配置与数据来源

- **一次增量迁移**：`9002_device_admin_share.sql` 为 `devices` 增加 `share_origin` / `shared_by_user_id`（幂等 `ADD COLUMN IF NOT EXISTS`）。其余仍读既有表，经 `AdminConsoleModel`（`packages/database/src/models/adminConsole.ts`）新增 `listDevices` / `getDevice` / `getDeviceStats` / `listWorkspaces` / `listWorkspaceMembers` / `listAdminDeviceShares`。
- **行身份 = 表真实唯一键**：personal 池是 `(user_id, device_id)`（`devices_user_id_device_id_unique`），workspace 池是 `(workspace_id, device_id)`。不能用 `(workspaceId, deviceId)` 一把梭 ——`lh connect --device-id` 可让两个 owner 用同一个 deviceId（`apps/cli/src/device/register.ts` 的 `resolveDeviceIdentity()` 在显式 id 时绕过哈希）。实现：`deviceRowKey` = `workspace ? wsId::deviceId : personal:${ownerId}::${deviceId}`；详情查询带 `ownerId`，`limit(2)` 后 `rows.length !== 1` 即 `NOT_FOUND`（歧义不猜）。
- i18n 用独立命名空间 `adminConsole`（新增 `packages/locales/src/default/adminConsole.ts` + 两个语言包 JSON）。`NS` 类型由 `typeof resources` 推导，`resources.ts` / `create.ts` / `loadI18nNamespaceModule*.ts` / `protectedPatterns.ts` / `i18next.d.ts` **均无需改**。
- **不跑 `bun run i18n`**：fork 不自动产生其余 15 语翻译，缺失语种回落 en-US，属可接受降级。
- 在线探测参数：`DEVICE_PROBE_CONCURRENCY = 5`、`DEVICE_PROBE_TIMEOUT_MS = 3000`、`DEVICE_READ_ATTEMPTS = 2`、`DEVICE_READ_RETRY_DELAY_MS = 250`，网关地址与 token 沿用上游 `DEVICE_GATEWAY_URL` / `DEVICE_GATEWAY_SERVICE_TOKEN`。

### 权限与运行边界

- 三个 procedure 均为 `adminProcedure`：`adminConsole.listDevices` / `getDevice` / `getDeviceStats`。角色语义与「最后一个管理员」保护沿用 CUST-008。

- **在线三态 `online | offline | unknown`**，`unknown` 与 `offline` 在任何一层都不得合并：

  | 触发                                                            | 结果                                               |
  | --------------------------------------------------------------- | -------------------------------------------------- |
  | 网关未配置（`isConfigured === false`）                          | 全部 `unknown`，**零请求**                         |
  | 探测成功且命中 deviceId                                         | `online`，`channelCount` = 实际通道数              |
  | 探测成功但池里没有该 deviceId                                   | `offline`                                          |
  | `readDeviceList` 返回 `ok: false`（连不上 / 重试 2 次后仍失败） | `unknown`                                          |
  | 探测抛错                                                        | `unknown`                                          |
  | 超过 3s 整轮预算                                                | 未回者 `unknown`，晚到结果丢弃（`accepting` 标志） |

- **`online` 筛选在 SQL 之后做**（在线是活状态，SQL 无法表达）：因此命中页可能短于 `pageSize`、`total` 仍是 SQL 全量，UI 用 `isDevicePagePartial` 提示，不伪造补页。

- 只读语义：`devices.last_seen_at` 无索引，跨用户全表列表 MVP 接受（当前部署 8 行）；数据量上来再谈索引，不改基线。

### 隐私白名单（三层纵深）

| 层   | 实现                                                                                                                                                                                      |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQL  | `adminDeviceSelection` 显式列投影，**不选** `defaultCwd` / `workingDirs` / `recentCwds` / `metadata` 整列；`metadata` 只取 `sql\`${devices.metadata} ->> 'appVersion'\``与`'cliVersion'\` |
| 类型 | `AdminDeviceSummary` / `AdminDeviceDetail` 无上述字段；唯一 metadata 出口是 `ADMIN_DEVICE_DETAIL_METADATA_KEYS = ['appVersion','cliVersion']`，契约测试用 `expectTypeOf` 编译期锁死       |
| 渲染 | `projectDeviceDetail(device): DeviceDetailView` 白名单投影，抽屉只渲染该视图 —— 即使响应体多带字段也进不了 DOM                                                                            |

三层任一层单独失效仍有兜底，第三层防的是「取出来之后某次重构顺手渲染」。`defaultCwd` 的假命中（`devices.edit.defaultCwd` 是上游既有**重命名文案 key**）已排除。

### 回归命令

本机没有 `bun`，`bun run check` 按其组成分别执行：

```bash
node_modules/.bin/oxlint $( { git diff --name-only HEAD; git ls-files --others --exclude-standard; } | grep -E '\.(ts|tsx)$' )
node_modules/.bin/vitest run \
  src/features/AdminConsole/Devices/{utils,detail,useDeviceFilters}.test.ts \
  apps/server/src/services/deviceGateway/index.devices.test.ts \
  apps/server/src/routers/lambda/adminConsole/devices.test.ts              # 91 项
(cd packages/database && ../../node_modules/.bin/vitest run src/models/__tests__/adminConsole.devices.test.ts)   # 13 项
(cd packages/types   && ../../node_modules/.bin/vitest run src/adminConsole.device.test.ts)                     # 5 项
npx tsrs --noEmit -p tsconfig.type-check.json --checkers 4                 # 全仓类型检查
```

### 真实验收（2026-11-26，接口级）

环境：本分支工作树全栈 dev（Next `:29514` + Vite `:23473`），库 Postgres 5434 / Redis 6380，网关 `:8788`；身份 `qa.bob@lobehub.com`（admin）与 `member@lobehub.com`（普通用户）。

- **接口**：`/trpc/lambda/adminConsole.*` 真实路径（`/api/trpc/*` 不存在，被 Next 兜底 307，勿误判）。`whoami` 对 admin 返 `{isAdmin:true}`、对 member 返 `{isAdmin:false}`；`listDevices` 返回 8 台设备（跨用户 + 3 台 workspace 可见）；member 调用三个 procedure 全部 `403 FORBIDDEN ADMIN_REQUIRED`（-32003），无 cookie `401`。
- **筛选与分页**：`q=tellhowsoft` → 2；`scope=workspace` → 3；`platform=linux` → 4；`visibility=private` → 1 / `public` → 2；`pageSize=3` 第 1 页 3 条、第 3 页 2 条且 `total=8`。
- **三态**：`lh connect` 拉起 `dev_s7_probe` 后该行 `online`、其余 `offline`，`online=online` 筛选命中 1 条；`getDeviceStats` → `{total:8, personal:5, workspace:3, byPlatform:{linux:4,darwin:3,win32:1}, activeLast7d:8, workspaceCount:1}`。`unknown` 分支由单测（未配置 /reject/ 预算耗尽 / `ok:false`）锁死，未在真机停网关复现。
- **性能**：`listDevices` 3 次 67–89 ms（含 5 路并发探测）。
- **质量门**：改动范围 `oxlint` 0 warning / 0 error（41 文件）；相关测试 109 项全过；全仓 `tsrs` 退出码 0。

### 上游合并时必须保留

1. `apps/server/src/routers/lambda/adminConsole/index.ts` 的 `...adminDeviceProcedures` spread（三个 procedure 的注册点）。
2. `src/features/AdminConsole/route.tsx` 的 `devices` 子路由 + `src/routes/(main)/admin/devices/index.tsx` 这个一行 re-export。`desktopRouter.shared.tsx` **不需要**改（`/admin` 容器路由已注册）。
3. `src/features/AdminConsole/Layout/Body.tsx` 的 `DEVICES_PATH` / `devicesActive` / `NavItem`（`MonitorSmartphone`）+ `adminConsole` 命名空间的 `nav.devices` 键。
4. `packages/locales/src/default/index.ts` 的 `resources.adminConsole` —— 不注册则打包版（Electron / 无网络 SSR 首屏）拿不到该命名空间，会「浏览器能用、桌面首屏闪 key」。
5. **`deviceGateway.readDeviceList` 与 `toDeviceAttachments` 不能被上游的 `readDevices` 重构吞掉**：`readDeviceList` 返回 `{ ok: true, devices } | { ok: false, reason }`，`queryDeviceList` 仍是 `[]` 回落。上游若把 `readDevices` 改成抛错或返回哨兵值，先确认管理端仍能拿到 `ok:false`，再把本 Fork 的多余接法删掉（而不是两边并存）。
6. 探测三参数（并发 5 / 超时 3000ms / `unknown` 降级）不可调成「失败即 offline」；`resolveOnlineStates` / `tallyOnline` / `probePrincipals` 是纯函数，可被上游重构移动但语义必须保留。
7. 隐私三层中的 `adminDeviceSelection` 投影与 `ADMIN_DEVICE_DETAIL_METADATA_KEYS` 是**唯一** metadata 出口；上游给 `devices.metadata` 加字段时不要顺手放开投影。
8. 行身份必须仍是 `(user_id, device_id)` / `(workspace_id, device_id)`；上游给 `devices` 加唯一键或改 upsert 语义时重跑 `adminConsole.devices.test.ts` 的「双池互斥」与「他人 private 可见」两条语义锁。
9. 已知限制（不修）：`DEVICE_GATEWAY_URL` 配了但 `DEVICE_GATEWAY_SERVICE_TOKEN` 缺失时，网关客户端 `getClient()` 返回 `null`，`readDeviceList` 会报 `GATEWAY_NOT_CONFIGURED` → 全部 `unknown`（**不会再误报 offline**）；但上游 `queryDeviceList` 在同样场景仍回落 `[]`，个人设置设备页行为不变。运维文档要求两者成对配置。

### 当前发布状态

代码已完成并通过本地质量门与接口级验证，已随 `feat/admin-labs` 合入 `canary`（2026-11-26，合并提交 `fb30266fd8`）。**未发布 acceptance 报告**：三态中的 `unknown` 只有单测覆盖，未在真机停网关复现；UI 侧列表 / 详情抽屉 / 普通用户被拒三张截图未归档。因此本条目状态是「代码已合入、产品验收待补」，不是「已验收」—— 补证后需回填本节与总表行。

## CUST-011：管理员默认值 = 全站默认值

一句话：管理员在 `/admin` 模型服务里设的 `defaults`（chat /title/verify/embedding）是**全站默认模型**—— 存量用户、新注册、SSO 首次登录，以及标题生成 / 记忆向量 / 任务验收等后台任务，只要用户没自选，都按它解析；用户自选过则保留自选。

完整语义（映射表、自选判定、逐槽位兜底顺序、不可用模型回退、备选口径）见 [ADMIN_CONSOLE_DESIGN.md §7.1](ADMIN_CONSOLE_DESIGN.md#71-默认值解析cust-011)；产品面描述见同文档 §5.5。

### 功能与语义

- **映射**：`chat` → 主档全部槽位（`SERVICE_MODEL_TIER_SLOTS.main`：`agentMeta` / `expertise` / `goal` / `topicAutoSummary`）+ `defaultAgent.config`（新会话默认模型）；`title` → flash 档全部槽位；`verify` → `verify` 槽位（必须视觉模型）；`embedding` → `userMemoryEmbedding`。`fileEmbedding` 仍归 `DEFAULT_FILES_CONFIG`，`asr` / `channelRouting` /onboarding 槽位不归本项。
- **生效规则**：有自选保留自选（`user_settings.systemAgent[slot]` 的 model+provider、`systemAgent.tiers[tier]` 的档位选择、`defaultAgent.config` 的 model+provider）；没自选一律解析为管理员默认值。自选判定必须读存储行，不能读客户端合并后的 `currentSettings`。
- **逐槽位兜底顺序**：`用户自选 > 管理员默认值 > SYSTEM_AGENT / DEFAULT_AGENT_CONFIG 环境变量 > 代码默认`。环境变量仍生效，只是排在管理员默认值之后；管理员留空即回到环境变量。
- **会话默认模型（T-100 补齐）**：新会话 / 助手的默认模型不止走 `defaultSettings`，还要经 agent 配置读取。服务端 `getDeploymentDefaultAgentConfig()`（管理员默认 > 环境变量）是 agent 配置合并、分组 agent、频道认领的部署默认层；客户端 `resolveAgentConfig` 与 `snapshotAgentModel` 在 agent 行没有 model（或配置尚未加载）时回落 `settingsSelectors.defaultAgentConfig`。agent 行与用户自选仍优先；inbox 行不写入该默认值，管理员后续修改才能继续跟随。
- **不写用户行**：默认值只在解析时兜底；写进 `user_settings` 等于固化，管理员之后再改就不跟随。`initNewUserForBusiness` 在本仓库是空实现，新用户本来没有设置行。
- **后台任务**：标题生成 / 记忆抽取 / 任务验收等无标签页的调用走同一顺序。现状偏差要一并修正：`apps/server/src/services/systemAgent/modelConfig.ts` 的 `resolveSystemAgentModelConfig` 连 `SYSTEM_AGENT` 都不读，后台任务连环境变量默认值都不生效。
- **不可用模型回退**：`enabled !== true` / 缺 `baseURL` / 缺密钥 → 整块默认值视为未配置；某项模型 `open === false` 或带 `removedAt` → 该项视为未配置；两种情况都回退下一级，不产生指向不可用模型的默认值。写入校验仍只要求 id 在目录里（不因目录状态阻断保存）；可感知性由 UI 负责 —— 选择器只列可生效的模型，已存值失效时标注原因并在字段下提示（CUST-011-H）。
- **provider**：默认值的模型 id 属于 Tellhow 目录，provider 固定 `tellhow`；不提供「默认值指向其他厂商」的能力。
- **用户侧呈现**：`serverConfig.companyDefaultTiers` 只列出管理员真的设过的档位；个人设置 → 模型只在这些档位把兜底项写成「管理员默认」（否则仍是「系统推荐」）。部署里只要有任意一个管理员默认档，四档标题下就补一句「未自选时用管理员默认（该档没设时沿用系统推荐），自选后以自己的为准」；一个都没有（纯上游部署）时不显示这句话。管理端四个默认值与个人四档同名同序（主模型 / Flash 模型 / 验收模型 / 记忆向量化模型），不再说「只影响新用户」；验收模型下拉按 `capabilities.includes('vision')` 过滤；四项都只列 `open` 且未 `removedAt` 的模型，已存的不合规值仍留在下拉里标为「未对用户开放 / 上游已移除 / 不可用」并给出提示，不静默保存（CUST-011-H）。
- **备选口径（本次不实施，待用户确认可切换）**：强制覆盖所有用户自选（含 pin 与档位选择）。启用时的建议形态是 `config.ai.defaults.mode: 'follow' | 'force'`（默认 `follow` 即本次口径），`force` 也只做解析覆盖、不改用户行，否则切回 `follow` 时用户原选择已丢失。

### CUST-011-I：后台记忆 / 验收运行时取公司凭据（T-104）

来源：T-101 第 4 轮验收（CUST-011-G）。管理员把 Flash 档设为 Tellhow 模型后，记忆抽取在后台运行时**一个模型请求都没发出**就以 `InvalidProviderAPIKey` 结束；日志只有「skipping provider … due to missing API key in user vault」，记录代理里没有任何记忆请求。同一实例里验收代理的判定调用正常。

- **根因（三条，缺一不可）**：
  1. `resolveRuntimeAgentConfig` 的 tellhow 分支只读 `resolveCompanyProviderParams({})` 的**同步快照**。后台任务没有聊天请求预热过它，而且 Next 服务端 chunk 各自带一份 `companyProvider` 模块副本、各持自己的缓存 —— 于是快照为空，代码继续走「用户 keyVaults」循环并最终构建出**无密钥的 provider 运行时**，构造函数直接抛 `InvalidProviderAPIKey`（`{error: undefined, errorType}`），连 HTTP 都没发。
  2. 记忆抽取的向量槽位（`userMemoryEmbedding`）没有管理员默认值（控制台目录里没有 embedding 模型），回落到 `openai/gpt-5.6-luna` 后同样是无密钥构造并抛出。它排在 gatekeeper /layer extractor 之前解析，所以整轮在第一个分析请求之前就死了 —— 这才是「记录代理没有任何请求」的直接原因。
  3. `verify-plan-generator` 只认 pinned 的 `VERIFY_PLAN_MODEL_CONFIG`（`deepseek/deepseek-flash`），只服务 Tellhow 目录的部署没有该厂商密钥，于是每次拆分都失败并静默塌成单行 holistic。
- **修法**：
  - `resolveRuntimeAgentConfig` 新增 `companyCredential` 入参，优先级 `调用方异步读到的控制台凭据 > 进程快照 > TELLHOW_* 环境变量`；配不到时抛可读的「服务不可用」并在日志里**点名槽位**（`embedding` / `gatekeeper` / `layer extractor`），不再假装是用户 keyVaults 缺钥匙。
  - 记忆抽取（`getRuntime`）、persona writer、记忆归并都在解析前用**自己的 db 句柄**调 `resolveCompanyProviderCredential()`（`getCompanyProviderRuntime`，顺带刷新共享 5 s 缓存）。
  - 向量槽位解析失败时降级为「本轮不写向量」而不是中断整轮：`RuntimeBundle.embeddingsAvailable = false`，抽取照常落库、检索阶段直接跳过（不再把「部署没有向量模型」记成 retrieval error 让整轮以 `MemoryExtractionAggregateError` 收尾）；写库时的 `generateEmbeddings` 本来就容忍空向量。分析槽位仍必须可用。
  - 验收计划拆分改走 `resolveVerifyServiceModel`（用户 `verify` 自选 → 管理员 `verify` 默认 → `SYSTEM_AGENT`），兜底回 `VERIFY_PLAN_MODEL_CONFIG`；仍不继承 verifier agent 的聊天模型。
- **测试**：`apps/server/src/services/memory/userMemory/__tests__/extract.companyRuntime.test.ts` —— 快照为空时仍从控制台拿到地址与密钥；显式凭据优先于快照；向量槽位不可用时整轮继续且该槽位调用以原始原因拒绝；公司 provider 完全未配置时抛可读错误并点名槽位；没有槽位跟随默认值时根本不读控制台。`apps/server/src/services/verify/__tests__/holisticPlan.test.ts` —— 拆分优先用管理员 `verify` 默认，未配置时回 pinned。
- **维护提醒**：任何新的后台 LLM 调用点，只要可能落到 `tellhow`，要么走 `initModelRuntimeFromDB`（它会 `ensureCompanyProviderReady` 预热），要么像记忆链路一样显式传 `companyCredential`。**不要**在后台路径假设 `getCompanyProviderRuntimeSnapshot()` 有值。

### CUST-011-H：默认值选择器只列可生效模型（T-102）

来源：T-94 验收观察 —— 默认值选择器列出全部目录模型（如 `glm-latest`、`GPT-5.6 Sol`），保存成功后该档被 `resolveCompanyServiceDefaults` 静默忽略：用户侧无变化，界面也没有提示。

- **规则**：四项默认值统一按解析器的可见集过滤 —— `open === true` 且无 `removedAt`；验收模型再加 `capabilities.includes('vision')`。判定集中在 `src/features/AdminConsole/ModelService/utils.ts` 的 `defaultModelIssue`（`closed` / `removed` / `missing` / `type` / `vision`），`acceptsDefaultModel` 与 `isDefaultModelCompliant` 都由它派生，选择器与提示不会各说一套。
- **已存值失效**：仍留在下拉里，标注「未对用户开放 / 上游已移除 / 不可用」，字段下按原因给出 `modelService.defaults.closed` / `removed` / `invalid` / `verifyInvalid`。
- **写入校验不变**：`validateDefaults` 仍只要求 id 在目录里，不阻断保存；关闭某个模型不会连带让保存失败，管理员下次打开页面即可看到该默认值失效的原因。
- **测试**：`src/features/AdminConsole/ModelService/utils.test.ts` —— 四档都不接受未开放 / 已移除模型；`defaultModelIssue` 给出原因；`defaultModelMessageKey` / `defaultModelTagKey` 把原因映射到「未对用户开放」「上游已移除」等具体文案（组件测试按仓库规范不新增，卡片只负责渲染这两个 key）。

### CUST-011-C：新用户默认只开 TellhowAI（默认关闭 ≠ 禁止）

需求：新用户（注册、SSO 首次登录）在「AI 服务商」里的开关只有 TellhowAI 是开的，其它内置厂商默认关闭；用户自己打开的照常可用，自定义厂商不受影响。

- **开关**：`packages/business/const/src/index.ts` 的 `DEFAULT_ONLY_COMPANY_PROVIDER_ENABLED`（本仓库为 `true`）。生效点是 `apps/server/src/globalConfig/index.ts` 的 `getAiProviderSpecificConfig()`：非业务模式下把每个内置厂商的 `enabled` 显式写成 `provider === COMPANY_PROVIDER_ID`，再随 `serverConfig.aiProvider` 下发。厂商专属元数据（`fetchOnClient` / `modelListKey` / `withDeploymentName`）用 spread 保留，不会被开关冲掉。
- **「默认关闭」不是「禁止」**：`AiInfraRepos.getAiProviderList()`（`packages/database/src/repositories/aiInfra/index.ts:105-107`）的合并语义是「用户 `ai_provider.enabled` **或** 服务端 `aiProvider[id].enabled`」。服务端默认值只是新用户看到的初始状态；用户在设置里打开某厂商即写用户行 `enabled: true`，列表与后续请求都照常。自定义厂商（`source: 'custom'`）来自用户行，这份默认值根本不参与。
- **Tellhow 仍由控制台决定**：`withCompanyProviderCatalog()` 在 `getServerGlobalConfig()` 里最后覆盖 `tellhow.enabled`—— 控制台未配置或关闭时为 `false`，用户侧立即不可见（沿用 CUST-008 §5.6）。本开关只决定 Tellhow 之外的厂商默认关，不接管 Tellhow 的生死。
- **为什么另加常量而不是复用 `ENABLE_BUSINESS_FEATURES`**：`getAiProviderSpecificConfig()` 里确有一条「只开内置厂商」的现成分支（`enabled: provider === ModelProvider.LobeHub`），但它与 `ENABLE_BUSINESS_FEATURES` 绑定，而这个常量的语义是业务特性总开关（还决定 `agentGatewayProtocol`、页面协作、`isOfficialProvider` 等）。本 Fork 的 `ENABLE_BUSINESS_FEATURES = false` 必须保持；翻成 `true` 会连带打开网关 v2 与协作能力，且默认厂商会变成 `lobehub` 而不是 `tellhow`。因此复制它的**写法**、另立只表达「默认厂商集合」的常量，语义不再扩张。
- **对服务端模型解析零影响（已用测试证明）**：`initModelRuntimeFromDB()` 只读用户 / 厂商行与控制台凭据，从不读 `aiProvider[id].enabled`——`apps/server/src/modules/ModelRuntime/providerDefaults.test.ts` 用真实初始化路径锁住三件事：没有用户行的新用户调用 Tellhow 成功、默认关闭的 openai /deepseek 在用户打开后仍能初始化、自定义厂商不受影响。其余后台链路同样不看厂商级开关：标题 / 验收等走 `resolveSystemAgentModelConfig → initModelRuntimeFromDB`；记忆抽取用 `getAiProviderRuntimeState().enabledAiModels`（模型级 `enabled`），`tryMatchingProviderFrom` 也只查模型集合；`getEnabledServerChatModels()` 只服务 `lobehub` relay 的部署目录。
- **已知取舍**：开启本开关后，内置厂商的 `ENABLED_*` 环境变量不再把该厂商在用户侧默认打开（凭据仍然生效，用户在设置里打开即可用）；桌面端 `ollama` 也一并默认关闭（本 Fork 是 Web 部署）。需要别的默认开启厂商时，改 `getAiProviderSpecificConfig()` 的放行表达式，不要改 `ENABLE_BUSINESS_FEATURES`。
- **验证**：`apps/server/src/globalConfig/getServerGlobalConfig.test.ts`（只有 tellhow `enabled`；开关关闭时恢复上游默认）、`packages/database/src/repositories/aiInfra/__tests__/getAiProviderList.test.ts`（新用户只有 tellhow / 用户打开 openai 后可用 / 管理员关掉 tellhow 后不可见）、`apps/server/src/modules/ModelRuntime/providerDefaults.test.ts`（运行时证明）。

### 维护位置

| 层                 | 位置                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 语义（唯一事实源） | `ADMIN_CONSOLE_DESIGN.md` §7.1（映射与生效规则）、§5.5（产品面），槽位清单来自 `packages/const/src/settings/systemAgent.ts` 的 `SERVICE_MODEL_TIER_SLOTS`                                                                                                                                                                                                                            |
| 写入与校验         | `packages/business-server/src/adminConsole/modelService.ts`（`validateDefaults` / `toConfigView`，P2-2 已交付）                                                                                                                                                                                                                                                                      |
| 读取与缓存         | `packages/business-server/src/companyProvider.ts`（`CompanyProviderRuntime.defaults`，5 s 缓存 + `invalidateCompanyProviderCache()`）                                                                                                                                                                                                                                                |
| 管理端 UI          | `src/features/AdminConsole/ModelService/DefaultsCard.tsx` 与同目录 `utils.ts`（`defaultModelIssue` 可见性判定）、`packages/locales/src/default/adminConsole.ts` 的 `modelService.defaults.*`（本 Fork 只有 default 一份语言包）                                                                                                                                                      |
| 解析消费           | `packages/business-server/src/adminConsole/serviceDefaults.ts`（`resolveCompanyServiceDefaults` / `getCompanyServiceDefaultModel`）；`serverConfig` 注入在 `apps/server/src/globalConfig/index.ts`（含 `companyDefaultTiers` 来源标记），后台任务读取点见 `services/systemAgent`、`services/verify`、`services/memory/userMemory/extract`                                            |
| 用户侧跟随链路     | `src/store/user/slices/common/action.ts` 的 `#project` → `defaultSettings`；`src/store/user/slices/settings/selectors/settings.ts` 的 `currentSettings`                                                                                                                                                                                                                              |
| 会话侧跟随链路     | 服务端 `apps/server/src/globalConfig/index.ts` 的 `getDeploymentDefaultAgentConfig()`（消费点：`services/agent` 的 `mergeDefaultConfig`、`services/agentGroup` 的 `mergeAgentsDefaultConfig`、`services/channel/ChannelCoordinator`）；客户端 `src/services/chat/mecha/agentConfigResolver.ts`（`collectSnapshot`）与 `src/store/chat/utils/snapshotAgentModel.ts`（新话题模型快照） |
| 厂商默认开关（C）  | 常量 `packages/business/const/src/index.ts` 的 `DEFAULT_ONLY_COMPANY_PROVIDER_ENABLED`；生效点 `apps/server/src/globalConfig/index.ts` 的 `getAiProviderSpecificConfig()`；合并语义 `packages/database/src/repositories/aiInfra/index.ts` 的 `getAiProviderList()`                                                                                                                   |

### 与 CUST-008 §7 的关系

CUST-008（管理员控制台）负责「配置能不能写、密钥怎么存、目录怎么同步」；CUST-011 只负责「写下来的默认值有没有人读、按什么规则读」。两者共用同一行 `admin_console_settings.config.ai`：

- 不新增表、不新增迁移、不新增 procedure —— `updateModelServiceConfig` 的 `defaults` 入参与 `validateDefaults` 校验在 P2-2 已存在，CUST-011 补的是运行时消费与回退；
- CUST-008 的 §5.1–§5.4、§5.6、§11 验收清单不变，只有 §5.5「默认值」被重写、§7 增加 §7.1 解析小节；
- 任务书写作「§7（模型服务）」；本文档当前编号里模型服务是 §5（§5.5 默认值），§7 是「后端接口」—— 因此映射与解析规则落在 §7.1，§5.5 只保留产品面口径并指向 §7.1。

### 上游合并时必须保留 / 检查接点

1. `SERVICE_MODEL_TIER_SLOTS` 仍是槽位唯一事实源，`fileEmbedding` 不得进档位映射；上游新增 / 删除槽位时管理员默认值映射要自动跟随，不维护第二份清单。
2. 客户端 `#project` 仍把 `serverConfig.systemAgent` / `serverConfig.defaultAgent` 合并进 `defaultSettings`，`currentSettings = merge(defaultSettings, settings)` 不变 ——「未自选 = 跟随默认」靠这条链路成立。
3. 自选判定必须读 `user_settings` 存储行，不得读合并后的 `currentSettings`（否则跟随会被误判成自选，管理员默认值永远不生效）。
4. 写盘侧 diff 基准仍是 `defaultSettings`；「选回跟随」依赖 `replaceServiceModelSettings` 删除槽位键，上游若改成合并写，要补一条删键路径。
5. 后台任务读取点（`resolveSystemAgentModelConfig`、`resolveVerifyServiceModel`、记忆抽取 runtime）必须走统一解析函数，不能被上游改成各写一份默认值。记忆 /persona/ 归并链路的公司凭据必须由 `resolveCompanyProviderCredential(db, agents)` 异步取（CUST-011-I），上游若重写 `resolveRuntimeAgentConfig`，要保留 `companyCredential` 入参，否则后台任务会重新依赖同步快照。
6. `companyProvider` 的 `defaults` 仍随 5 s 进程内缓存返回，并在保存配置后失效。
7. 管理端默认值文案 `modelService.defaults.*` 与语义同步；en-US 源文案写 `packages/locales/src/default/`，zh-CN 手写。个人页「管理员默认」的来源标记依赖 `serverConfig.companyDefaultTiers`（`packages/types/src/serverConfig.ts` 的可选字段），上游改 `GlobalServerConfig` 或 `SERVICE_MODEL_TIER_SLOTS` 时不要丢；验收模型的视觉过滤只看 `capabilities.includes('vision')`，目录同步若换了能力字段名要同步改 `acceptsDefaultModel`。
8. 会话侧默认模型依赖「服务端部署默认层 + 客户端回落」两段，任一段被上游改写都要重跑 `agent/index.deploymentDefaults.test.ts`、`agentConfigResolver.deploymentDefaults.test.ts`、`snapshotAgentModel.test.ts`：`AgentService.mergeDefaultConfig` 的 serverDefault 必须是 `getDeploymentDefaultAgentConfig()`（不是只读环境变量的 `getServerDefaultAgentConfig()`）；上游 2026-11-27 起该层经 `DefaultAgentConfigLayers.serverDefault` 传入，由 `loadDefaultAgentConfig()` 统一异步解析，新调用点照此传参而非各自读环境变量；客户端解析器与话题快照必须回落到 `settingsSelectors.defaultAgentConfig`；`createInbox()` 保持只写环境变量层，不要把管理员默认值烘进 agent 行。
9. 厂商默认开关（CUST-011-C）依赖三处，任一处被上游重构都要重跑 `getServerGlobalConfig` / `getAiProviderList` / `providerDefaults` 三个测试：`getAiProviderSpecificConfig()` 的显式 `enabled` 覆盖、`AiInfraRepos.getAiProviderList()` 的「用户行 OR 服务端配置」合并、`withCompanyProviderCatalog()` 对 `tellhow.enabled` 的最终覆盖（顺序必须在 `genServerAiProvidersConfig` 之后）。
10. `ENABLE_BUSINESS_FEATURES` 语义不得被本 Fork 改成「只开 tellhow」：它同时控制 `agentGatewayProtocol`、页面协作与 `isOfficialProvider`。上游若把「只开内置厂商」逻辑抽成独立参数，可改为复用它，但要确认默认厂商仍是 `COMPANY_PROVIDER_ID` 而不是 `lobehub`。
11. 上游给 `ProviderSpecificConfig` 新增字段时，`getAiProviderSpecificConfig()` 的覆盖循环必须是 `{ ...existing, enabled }` 的合并写法，不能整体替换对象，否则 `fetchOnClient` / `modelListKey` / `withDeploymentName` 会丢。

### 当前发布状态

文档与实现（2026-11-26）：语义已定稿并登记。三条分支已汇总为 `feat/cust011-e-consolidated`（T-90 注入 + T-91 后台任务兜底 + T-92 厂商默认开关 + T-93 个人页文案）。真实验收在 T-94 完成，报告见 <http://192.168.14.51:3210/acceptance/eae055bc-73f0-4020-9e7f-dc0d89b5a001>：存量、新注册、SSO 用户的默认值与厂商默认开关均通过，标题生成经记录代理证实走管理员 Flash 档；**未通过**「首轮会话模型跟随管理员主模型」（仍请求内置 deepseek 并报错），**未覆盖**记忆抽取与任务验收的运行时证据（验收环境无 Upstash Workflow）。因此本轮 partial，**尚未合入 canary**。

T-100 修复（2026-11-26，分支 `feat/cust011-f-session-default-model`，提交 `bd454dd961`）：会话侧默认模型接入同一兜底链（见「会话默认模型」条）。补充轮（验收第 2 轮）在 3211 验收栈用从未自选模型的 SSO 用户重跑上次失败项：`POST /webapi/chat/tellhow` body `model=deepseek-flash-latest`、网关前代理两次调用均为该模型、助手正常回复，该检查转为通过；记忆抽取与任务验收的运行时证据仍由 T-101 跟进。**仍未合入 canary，等待确认。**

## 上游合并统一流程

1. 提交或备份本地改动，记录本次上游起止提交、当前镜像 SHA，备份数据库 / 卷和 `.env` /override。不要重建加密密钥。
2. 按总表逐项标记 “未受影响 / 已迁移 / 已被上游替代 / 待解决”。Git 没有报冲突也要检查入口、配置和运行时调用链是否仍连通。
3. 逐个接点合并；不要对共享文件整体选 ours /theirs。上游有等价实现时迁移定制能力并删掉旧接点，更新本清单，避免保留两套逻辑。
4. 跑改动范围的 `bun run check [路径...]`；部署脚本变更跑 `bash -n scripts/deploy-custom-image.sh` 和 `python3 scripts/deploy-custom-image.test.py`。有 Docker 时再跑 `python3 scripts/deploy-custom-image.test.py --compose-check`，此命令只解析配置。
5. 镜像按目标平台实际构建；在部署本分支的环境验证受影响入口。TFS 至少验个人身份隔离、项目 / 环境来源保存与一次实际代码初始化。单测、原型和生产 debug proxy 不能代替真实产品验收。
6. 将合并日期、上游提交、迁移位置、检查结果及剩余限制补到相关条目。源码、脚本和镜像必须属于同一已发布版本，再用服务器脚本更新。
7. 上游新增或删除 lab（`UserLabSchema` / Labs 页变化）时：确认 `src/features/Settings/labs/features.ts` 的 `ALL_LAB_FEATURES` 仍为具名导出并已包含新项，跑 CUST-009 的三道闸门测试（`catalog.test.ts`、`i18n.test.ts`、`labs/readPoints.test.ts`、`orphanFlags.test.ts`），再用管理员打开 `/admin/labs` 看新行是否自动出现。`admin_console_settings.config.labs` 是 Fork 自有配置：上游改动 `config` 结构或新增 `config.*` 消费者时，用 `updateSettingsConfig({ labs })` 局部合并，不要整行覆盖，也不要随上游删除该字段。

## 后续二开的登记格式

新增 `CUST-006` 起的条目，不复用已删除编号。每项至少写：功能 / 用户入口、涉及文件及共享接点、配置与密钥来源、数据库兼容性、权限与运行边界、回归命令 / 真实验收证据、上游合并保留点和当前发布状态。详细内容可分文件，但本总表必须有入口。

## 本轮检查记录

- 提交前已 rebase 到远端 `canary` / `124c7ebaed`，无冲突；补齐上游新增钉钉适配器的本机 workspace 依赖后，69 个提交文件的检查通过：208 项相关测试通过、全仓类型检查通过，lint 仅有既有 1 条导入风格 warning。依赖同步未修改受版本管理的清单。

- TFS 前轮：208 项测试通过，类型检查通过，lint 无错误、既有 1 条 warning；真实 NTLM REST 查询与本机 Git 克隆成功。细节见 TFS 文档。

- 本轮部署补充：15 项 Python 测试通过，覆盖首次安装密钥生成、老部署补缺省值、保留已有 / 禁用 / 托管的 TFS 设置、原密钥与 `.env` 不被更改，以及既有回滚和 Onlyboxes 协议测试。

- 本轮相关文件 `bun run check --lint --test` 通过，22 项部署相关 TypeScript 测试通过，lint 无错误；`bash -n` 和 `git diff --check` 通过。Python / Shell / Dockerfile 等没有对应 linter 的文件不计为已 lint。

- 本轮部署自动重跑（2026-11-17）：`python3 scripts/deploy-custom-image.test.py` 24 项通过（登记先于结算、只登记运行中会话、跳过 `waiting_for_human` 陈留、写入失败不阻塞结算、`RESUME_AFTER_DEPLOY=0` 不登记、dry-run 不登记、`RETURNING` 计数不被 psql 命令标签污染）；`pnpm exec vitest run apps/server/src/services/deployResume/index.test.ts` 19 项通过；`pnpm exec oxlint` 覆盖改动文件 0 warning / 0 error；`pnpm exec tsrs --noEmit -p tsconfig.type-check.json` 退出码 0；`bash -n scripts/deploy-custom-image.sh` 通过。本机没有 `bun`，`bun run check` 按其组成（lint + 相关测试 + 全仓类型检查）分别执行。迁移 `9000` 与 `queue_resumes()` 的真实 SQL 已在 `lobe-postgres` 的临时库 `deploy_resume_probe` 上跑通：建表建索引、3 行登记（2 任务 + 1 对话）、二次部署就地重新武装（总行数仍为 3）、`RESUME_AFTER_DEPLOY=0` 写 0 行、按 id 的 `claim` 只有一方成功、`listPending` 命中 `(status, created_at)` 索引。

- 同批修正一个既有类型错误：`apps/server/src/services/tfs/git.ts` 读取 `getUserSettings()` 返回的 `market` jsonb 时被推断为 `{}`，导致全仓 `type-check` 失败；按 `MarketAuthTokens` 收窄后再读 `accessToken`。与部署自动重跑无关，仅因阻塞类型检查门禁一并修复。

- T-93（个人模型页与管理员默认值对齐）：改动文件 `bun run check --lint --test` 通过（9 个文件 lint clean，33 项测试通过，含新增 `ModelService/utils.test.ts` 与 `getServerGlobalConfig.test.ts` 的 `companyDefaultTiers` 用例）。全仓 `tsrs -p tsconfig.type-check.json` 在本工作树不可用：`node_modules` 软链到主工作树，`@lobechat/*` 解析到 `lobehub/packages`，报 305 条跨树重复类型错误（`../lobehub/apps/desktop`、`LlmStepTimeout` / `maxOutput` 等），主工作树 `76d16fc3` 同命令 0 错误。按目录定向检查（`AdminConsole/ModelService`、`ServiceModel/ServiceModelForm`、`store/serverConfig`）除缺失的 CSS /vite 环境声明外无错误，改动文件均无报错。

- 尚未执行：真实造一次中断（更新时正在跑的任务 / 对话）后由新容器启动自动重跑的端到端验收、Docker 镜像构建、目标服务器升级。线上容器镜像早于本次改动，单纯重启只会跑旧代码；真实验收要先构建并推送镜像再走一次更新。库表与脚本 SQL 已在真实 PostgreSQL 上验证，但这不等于产品级恢复验收。

- 尚未执行 Docker 镜像构建、真实 Compose 解析、目标服务器升级及真实页面验收；不能据此宣称已经上线或全链路通过。

- 上游同步（2026-11-18）：已 rebase 到 `upstream/canary` `55c24e8fb6`，保留 TFS、Fork CLI、部署结算与自动恢复定制；上游 `0220_channel_sections` 与本 Fork 的恢复队列迁移使用 `9000_nosy_tag` 保留区，两份 snapshot 和 journal 已连续校验。

- 上游同步（2026-11-19）：合并 `upstream/canary` `0410a4a148`，保留项目环境的一环境多仓库模型，并将 TFS 授权、项目来源校验、云端初始化和个人设备兼容入口迁移到新调用链。冲突集中在项目环境 / 沙盒初始化共享接点；Fork 的 `9000_nosy_tag` 迁移未受影响。

- 上游同步（2026-11-20）：合并 `upstream/canary` `1ce7bdcefb`（14 个提交，含一环境多仓库的环境重构、channel 线程与交付记录、异种 agent 权限模式、density Compact）。Git 冲突只有 `packages/database/migrations/meta/_journal.json`：上游 `0224_agent_deliveries_and_contact_request_source` 占用 idx 224，Fork 的 `9000_nosy_tag` 顺延为 idx 225，`9000_snapshot` 以 0224 快照为 `prevId` 重建，journal 连续无空洞。语义冲突（上游删掉接口、Fork 文件仍引用）三处，均按上游新接口在 Fork 侧适配、未回退上游：`apps/server/src/services/tfs/agentContext.ts` 的 `ProjectModel.listEnvironments` → `ProjectEnvironmentRepository.get`；`sandboxEnvironmentOptions.ts` 的 `repositorySelection` 统一为双参数签名并由 `SandboxDrivePicker` 同步调用；`src/features/Projects/AddEnvironmentModal.tsx` 的 `attachRepository` / `attachEnvironment` 与 `environment.add.*` 文案在上游移除后补回客户端 service、store 动作和 en-US /zh-CN 文案，接点改走服务端保留的兼容过程。结果：`tsrs --noEmit` 0 错误（合并中途为 15 处 / 3 文件）、改动文件 oxlint 0 错误、`agentContext` / `sandboxEnvironmentOptions` / `SandboxDrivePicker` 共 36 项测试通过。未执行：真实页面验收、Docker 构建、目标服务器升级。

- 上游同步（2026-11-20，第二次）：合并 `upstream/canary` `89b7d51732`（2 个提交：运行资源设置页合并 workspace /private 视图、删除 artboard 来源列）。冲突只有 `_journal.json`：上游 `0225_artboard_boards_drop_old_sources` 占 idx 225，Fork `9000_nosy_tag` 顺延为 idx 226，`9000_snapshot` 的 `prevId` 改为 0225 快照。已校验 journal idx 连续（0–226）与快照链；本机没有 `node_modules`，未执行 `tsrs` / 测试，需在 CI 或安装依赖后补跑。

- 迁移编号与快照修正（2026-11-20）：`9000_nosy_tag` 的 journal `idx` 由 226 改为 9000，固定在保留区，避免 fork 下次 `db:generate` 按 `last.idx + 1` 抢到上游的 `0227` 编号与文件名。同时发现 `9000_snapshot.json` 只是把 `prevId` 指向 0225，表结构仍停留在 0224 之前：`public.artboard_boards` 还带 `source_file_id` / `source_work_version_id` 及对应索引与 check，与已执行的 `0225_artboard_boards_drop_old_sources` 不符，下次 `db:generate` 会重复生成已执行过的 `DROP COLUMN` 并在新库上报错。现按「0225 快照 + `deploy_resume_queue`」重建（表数 251 不变，只有 `artboard_boards` 变化，`prevId` 仍为 0225 快照 `df89ac9e…`）。新增 `scripts/fork/reconcileMigrations.ts` 与 `bun run db:fork:reconcile` 固化「队尾排序 /when 单调 / 快照基准重建」三步；脚本已在本地实跑两轮，`--check` 通过。

- 上游同步（2026-11-20，第三次）：合并 `upstream/canary` `930fefdc53`（76 个提交，含 Marketplace 应用能力重构、Agent 头像、Channel 多项、OpenAPI 生成接口、调度任务表等）。冲突 9 处，处理如下：
  1. `packages/database/migrations/meta/_journal.json`：上游新增 `0226_agent_share_grants`。取上游 journal 后重新追加 `9000_nosy_tag`，再跑 `db:fork:reconcile`：idx 固定 9000、`when` 取上游最后一条 +1ms、`9000_snapshot.json` 以 0226 快照 + `deploy_resume_queue` 重建。
  2. `locales/{en-US,zh-CN}/integration.json`：保留 `tfs.*` 文案；上游随集成页下线删除的 `upcoming.*` 一并移除（代码已无引用）。
  3. `packages/database/src/models/taskTopic.ts`：双方各自新增类型与操作符，合并为同时导入 `TaskRecentRun`、`TaskRunTrigger` 与 `lte`。
  4. `src/features/Integrations/{index.tsx,Overview.tsx,registry.ts}`（modify/delete）：上游把集成目录迁到 Marketplace 并删除该页，Fork 只在其上注册过 TFS。接受删除，TFS 改为独立设置页，不再依赖集成目录。
  5. `src/features/EnvironmentManager/CreateEnvironmentModal.tsx`：上游改为多仓库 `RepositoryField`。采用上游结构，保留 TFS 来源：新增「添加 TFS 仓库」按钮，选中后把 `{ name, remoteUrl, defaultBranch }` 追加到同一 `repositories` 列表，沿用 `layoutRepositorySources`。
  6. `src/features/Projects/CreateFromGithub/Content.tsx`：以上游结构为骨架（单一 `repositories` 状态、`RepositoryField` + `AdvancedRepositories`、`useDefaultMainAgent`），只在 `provider === 'tfs'` 处把 TFS 选择器作为同一列表的入口，TFS 跳转改为 `/settings/tfs`。不要再用单仓库表单整体替换上游文件，否则每次上游改动都会重新冲突。
  7. 新增 `SettingsTabs.Tfs = 'tfs'`、`src/features/Tfs/SettingsPage.tsx`、`/settings/tfs`（复用设置 `:tab` 路由）、侧栏「TFS / Azure DevOps」入口与 `setting:tab.tfs` 文案；旧 `/settings/integrations/tfs` 由 `buildLegacyIntegrationPath` 跳到新页。
     验证：`db:fork:reconcile --check` 通过；改动文件 esbuild 语法检查通过、相关 JSON 可解析；本机无 `node_modules`，未跑 `bun run check` / 类型检查 / 测试。

- CUST-011 文档登记（2026-11-26，分支 `feat/admin-model-defaults`）：只改 `ADMIN_CONSOLE_DESIGN.md`（§5.5 重写、新增 §7.1、§10 检查点、§14 修订说明）与本文档（功能总表 + CUST-011 章节），未动代码。`git diff --check` 通过；无代码改动，未跑测试与类型检查。

- 上游同步（2026-11-27）：合并 `upstream/canary 9727e280d1`（29 个提交 / 420 个文件，含 MCP elicitation 持久化、legacy MCP 插件→connector 迁移、设备 Android/iOS 平台分类、设置分组重排「Coding Plans under Runtime」、模型切换精选模型等）。备份分支 `backup/canary-pre-upstream-20261127`（合并前 `63e2e554c3`）。Git 冲突 5 处，语义适配 2 处：
  1. `apps/server/src/services/agent/index.ts`：上游把 `mergeDefaultConfig` 改成同步函数并引入 `DefaultAgentConfigLayers`（account /user 两层）。按上游结构保留，把 CUST-011 的管理员默认层放进 `DefaultAgentConfigLayers.serverDefault`，由 `loadDefaultAgentConfig()` 统一 `await getDeploymentDefaultAgentConfig()`（workspace 作用域也先取部署层再短路个人层）；`mergeDefaultConfig` 内 `serverDefault: defaults.serverDefault ?? getServerDefaultAgentConfig()`。调用点改回同步（4 处），`createInbox()` 仍只写环境变量层。
  2. `apps/server/src/services/agent/index.test.ts`：双方新增 import / `beforeEach` 复位，取并集（`getCompanyServiceDefaults` + `getPersonalAgentDefaults`）。
  3. `src/features/WorkspaceSetting/hooks/useCategory.test.tsx`：保留 CUST-009 三条 Labs 可见性用例，Coding Plans 用例改上游标题；断言体沿用上游（Resource 组顺序）。
  4. `apps/server/src/routers/lambda/index.ts`：`tfs: tfsRouter` 与上游新增 `mcpElicitation: mcpElicitationRouter` 并存（注册在 router 顶部）。
  5. `src/instrumentation.ts`：部署中断恢复块（CUST-002）与上游新增 MCP elicitation recovery worker 启动块并存，各自独立 try/catch。
     语义适配：① `src/features/Settings/hooks/useCategory.test.tsx` 跟随上游分组顺序（Resource 在 Connection 之前）；② `src/features/AdminConsole/Devices/platform.tsx` 补 `android` / `ios` 图标与文案（上游 CLI 新增平台分类），并新增 `platform.test.tsx`；移动端 build 元数据仍不进 CUST-010 隐私白名单。
     其它核对：`_journal.json` 上游新增 0227–0230，fork `9000/9001` 仍在队尾，`db:fork:reconcile --check` 通过（上游 0–230 /fork 9000、9001）；`device-gateway-client` 的 fork 字段 `tfsGitConfig` 经 lint 排序后保留；Dockerfile NTLM curl 块、`release-cli.yml` 的 Fork 条件、`/admin` 路由与 proxy matcher、TFS sandbox / SSO /deployResume 接点均未丢。
     上游新增工作区包 `@lobechat/mcp-elicitation` 等，执行 `pnpm install` 后类型检查通过。质量门：`tsrs --noEmit -p tsconfig.type-check.json` 退出码 0（首次失败仅因新包未安装）；改动范围 oxlint 0 error（19 warning 全在未改动的上游文件）；相关测试 657 项通过（agent 61、admin console / 模型 / 设置 / 设备 224、business-server 42、数据库 18、Labs 与频道 45、TFS+SSO+deployResume 184 等）。未执行：真实页面验收、Docker 镜像构建、目标服务器升级。

- 上游同步（2026-11-27，第二次）：合并 `upstream/canary 414a96048f`（5 个提交 / 63 个文件：Lobot 内嵌登录页、agent 文件中途发现、任务分组样式、首页与订阅文案）。备份分支 `backup/canary-pre-upstream-20261127b`（合并前 `10e4eacaa3`）。Git 冲突 1 处：`apps/server/src/services/toolExecution/serverRuntimes/localSystem.ts` —— 上游在设备调用结果后追加 `collectAgentFileScan()`（agent 文件扫描回填 `state`），Fork 在同一位置把 TFS 项目初始化的 checkout 报告前置进 `content`。两者互不覆盖（前者只改 `state`、后者只改 `content`），合并为「先扫描后前置报告」；无迁移变化（仍 0–230 + fork 9000/9001，`db:fork:reconcile --check` 通过）。质量门：`tsrs` 0 错误；改动范围 oxlint 0 error（3 warning 均为上游新增文件）；`localSystem` 四组测试 66 项、agent 默认层 / TFS /deployResume 152 项全部通过。未执行：真实页面验收、镜像构建与服务器升级。

- 上游同步（2026-11-30）：合并 `upstream/canary f9d808ccda`（80 个提交，merge-base `c8e0e1a782`；本地起点 `e3ca78597f`），备份分支 `backup/canary-pre-upstream-20261130`。Git 冲突 5 处，均按「二开语义优先、同时接受上游重构」逐块合并：
  1. `apps/server/src/services/aiAgent/pipeline/heteroDispatch/device.ts`：上游给设备异构上下文新增 `...uncommittedContext`（未提交改动提示），Fork 的 TFS 初始化上下文使用 `initializedSystemContext`（含工作目录提示与 checkout 报告）。两处 `buildRemoteDeviceHeteroContext` 调用同时保留二者。
  2. `src/features/AgentTasks/features/TaskExecutionControls.tsx`：上游新增 `chipClassName`，Fork 新增 `projectId`（任务跟随 Agent 时解析项目目录）。props 取并集，`TaskExecutionConfig` 的 `projectId` 传入不变。
  3. `src/features/Settings/hooks/useCategory.tsx`：上游删除 `showAdvanced`，Fork 的 CUST-009 `showLabs` 可见性依赖必须保留；依赖数组只保留 `showLabs`，不恢复已不存在的 `showAdvanced`。
  4. `src/instrumentation.ts`：上游把 MCP recovery 移入 Agent runtime（删除启动块），Fork 的 CUST-002 部署中断恢复块保留；合并后为「部署恢复块 + 上游说明注释」。
  5. `packages/database/migrations/meta/_journal.json`：上游新增 `0232_bot_provider_last_active_at`，Fork `9000–9002` 保持在队尾；合并后跑 `tsx scripts/fork/reconcileMigrations.ts`，把 9000–9002 的 `when` 调到 0232 之后（+1/+2/+3ms）并重建 `9002_snapshot.json`。
     语义核对：62 个双方都改过的文件逐一检查，二开关键接点仍在（Labs resolver / `readDeviceList` / `sharedByAdmin` / company provider / `getDeploymentDefaultAgentConfig` / TFS checkout /deployResume）。上游大改动集中在 Gateway Mode 部署级开关、Agent-only Home、OpenAPI agent runs、设备 MCP elicitation /hetero 设备优先、聊天会话模式重构；未发现与 CUST-008/009/010/011/012 的直接语义重叠。上游 `happy-dom` 升到 21 后类型字段改名，本地 `node_modules` 仍是 20.11.15，已用 bun 1.4.5 按 `bun.lock`（gitignore）重装依赖；该类型错误随依赖同步消失。
     质量门：`tsrs --noEmit -p tsconfig.type-check.json` 退出码 0；改动 / 冲突文件 oxlint 0 warning / 0 error；相关测试 155（前端 Labs/Admin/ 默认模型）+ 354（服务端 TFS / 网关 / 模型 / Labs 读取点，7 个 PGlite `beforeEach` 超时项以 `--maxWorkers=2` 重跑后 146 项全过）+ 293（记忆 / 验收 /agent 默认层）+ 46（business-server）+ 28（database）+ 7（types）+ 21（CLI agentRun）+ 58（device-gateway-client）通过；`bash -n scripts/deploy-custom-image.sh` 与 Python 部署测试 26 项通过。未执行：真实页面验收、Docker 镜像构建、目标服务器升级。

- 上游同步（2026-11-30，第二次）：合并 `upstream/canary 45387f4ffd`（22 个提交 / 601 个文件，merge-base `387b105468`；本地起点 `292bb32c69`，ahead 203 /behind 22）。分支 `chore/t138-upstream-merge`，工作树 `/root/lobehub/.worktrees/t138-upstream-merge`。Git 冲突 3 处，各 1 块，处理原则「接受上游结构、把二开语义叠回去」：
  1. `packages/database/migrations/meta/_journal.json`：上游新增 `0233_agent_interventions_resolution_id_index`、`0234_agent_account_pools`。取上游 0233/0234，把 Fork `9000/9001/9002` 追加到队尾，`when` 顺延为 `1796039260420/421/422`（0234 之后 +1/+2/+3ms）。随后跑 `tsx scripts/fork/reconcileMigrations.ts`：脚本按「上游最新快照（0234）+ `FORK_TABLES`」重建 `9002_snapshot.json` 并把 `public.devices` 的 `share_origin` / `shared_by_user_id` 两列与 `devices_shared_by_user_id_users_id_fk` 外键叠回（`FORK_TABLE_DELTAS`），`--check` 通过（upstream 0–234 /fork 9000、9001、9002，基准 9002）。
  2. `packages/database/src/models/taskTopic.ts`：上游新增任务日历视图（`TaskCalendarRun` 类型、`resolveRunNote` / `RUN_NOTE_MAX_LENGTH=80`、`countScheduleRunsSince`、`findRunsInRange`，及 `topic.agentId` / `completedAt`）。全部保留；Fork 的 `TaskRunTrigger` 联合类型替换继续生效 ——`publish` 参数 `trigger?: TaskRunTrigger`、`countByTask` 的 `triggers?: TaskRunTrigger[]`，不回退成字面量联合。
  3. `src/features/Settings/hooks/useCategory.tsx`：上游把设置侧边栏仅在 workspace settings 拆分（`systemItems` 移到分组末尾，account /space 拆开）。采用上游结构，叠加 Fork 定制：`import { GitBranchIcon }`、`import { useLabsSettingsVisible }`、`const showLabs = useLabsSettingsVisible()`；`connectionItems` 保留 `SettingsTabs.Tfs` 条目（注释改为「TFS is always offered」）；`systemItems` 的 Labs 项为 `showLabs && {...}`，effect 依赖数组补 `showLabs`。
     语义 / 接点核对（`CUSTOMIZATIONS.md` 总表逐项过）：CUST-001 发布工作流与 Dockerfile NTLM curl、CUST-002 部署脚本与 `deployResume`（`src/instrumentation.ts` 启动块、`9000`/`9001` 迁移）、CUST-003 Onlyboxes 探测、CUST-004 六份工作流的 Fork 执行条件、CUST-005 TFS（`src/features/Tfs/SettingsPage.tsx`、侧栏入口）、CUST-006 `release-cli.yml`、CUST-007 SSO 插件、CUST-008/010/011/012 的 AdminConsole /companyProvider/labs/workspace 读取点均仍在，未发现被上游改写覆盖。
     上游本次改动主题：agent account pool 表与 `agent_account_pools`（#24095 / 迁移 0234）、干预按 resolution id 建索引（#24075 / 0233）、定时任务日历视图（#24024）、设置侧边栏只在 workspace settings 拆分（#24131）、`workspace_unified_plans` 运行时快照 flag（#24151）、桌面窗口隐藏时停轮询并放缓空闲轮询（#24152）、hetero harness 代码按 harness 目录重组（#24140）、Claude Code 网关模式延迟优化与 bench（#24076 / #24143）、运行花费归因到 root agent（#23847）、云端沙盒临时文件进入工作面板（#24019）、任务详情缓存秒开（#24098）、trpc `ctx.clientGeo` 可覆盖请求位置（#24062）、技能商店 borrowed skill 行支持工作区授权（#24139）等。

- 上游同步（2026-12-01）：合并 `upstream/canary 27fdb2f060`（14 个提交 / 297 个文件，merge-base `f3289689a1`；本地起点 `effa4fe842`，ahead 213 /behind 14）。分支 `chore/t147-upstream-merge`，工作树 `/root/lobehub/.worktrees/t147-upstream-merge`，合并提交 `b4f1b035f2`。Git 冲突 7 处、各 1 块，处理原则「保留二开字段 / 语义、接受上游结构」：
  1. 五处协议字段：`apps/cli/src/commands/connect/handlers.ts`、`apps/cli/src/device/agentRun.ts`、`apps/server/src/services/deviceGateway/agents.ts`、`packages/device-gateway-client/src/http.ts`、`packages/device-gateway-client/src/types.ts` —— 上游 #24073 新增 `systemPrompt`（Claude Code 核心指令，按 CLI 能力传递），Fork 的 `tfsGitConfig`（TFS Git 临时配置）与之互不相干，两个字段并存；`agentRun` 的 `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` 注入路径未变。
  2. `src/features/Settings/provider/ProviderMenu/Item.tsx`：上游 #24159 新建共享组件 `@/components/ProviderLogo`，该文件取上游版本；同时把 CUST-013 的「logo 优先」语义下沉进 `ProviderLogo`（判定由 `source === Custom && logo` 放宽为 `logo`），内置服务商（tellhow）仍优先自有 logo，而不是 `@lobehub/icons` 的灰色兜底图形。**`src/components/ProviderLogo/index.tsx` 从此是 CUST-013 的维护位置之一**；模型切换面板的 provider rail 同时受益。
  3. `src/store/chat/utils/snapshotAgentModel.ts`：上游新增 `takeNewTopicModel`（需要 `ChatStore` 类型），Fork 保留 CUST-011 的部署级默认模型回退（`settingsSelectors.defaultAgentConfig` + `getUserStoreState`），两处 import 并存；上游 `takeNewTopicModel` 内部仍调用 `snapshotAgentModel`，新话题携带模型与管理员默认层同时生效。
     语义核对：双方都改过的 21 个文件用脚本逐行比对 —— 上游新增行缺失 0；我方新增行除 `Item.tsx` 那 16 行内联图标逻辑（按设计迁入 `ProviderLogo`）外全部保留；CUST-001/002/003/004/005/006/007/008/009/010/011/012/013 接点（Dockerfile NTLM curl、`release-cli.yml` Fork 条件、`deployResume` 启动块、`getDeploymentDefaultAgentConfig`、`showsOwnTitle`、AdminConsole `readDeviceList`、`SettingsTabs.Tfs`、`useLabsSettingsVisible`）逐项 grep 仍在。
     上游本次改动主题：Claude Code 异种 agent 核心指令（#24073）、account pool 拖拽排序成员优先级（#24179）、模型切换面板灰掉套餐外模型（#24184）、MCP 工具不可用引导到连接设置（#24172）、chat-input 直选云沙盒（#24181）、模型切换面板 provider rail 取代分组模式（#24159）、OpenAPI run 工具结果图片与模型覆盖（#24125）、升级开发工具链并移除 code inspector（#24146）、任务日历折叠常用计划（#24174）、异种 agent 改为共享 harness runtime（#24170）、删除文件读取不再丢历史（#24171）、云设备唤醒被拒给出原因（#24153）、模型 / 工具切换前提示长会话重读（#24148）、同一 surfaceId 卡片重绘只发一次（#24168）。
     迁移车道无变化：上游未新增迁移（仍 0–234），Fork `9000/9001/9002` 在队尾，`tsx scripts/fork/reconcileMigrations.ts --check` 通过。
     质量门：`tsrs --noEmit -p tsconfig.type-check.json` 退出码 0；冲突解决文件 oxlint 0 warning / 0 error；相关测试通过 —— 前端 26 项（`snapshotAgentModel` 19 + `action.pendingNewTopicModel` 4 + 设置服务商页 3）、`apps/cli` `agentRun` 22 项、`packages/device-gateway-client` `http` 58 项、异构 agent 包 791/800。异构包 9 项失败均为环境所致、与合并无关：本机以 root 运行，Claude Code 不能 `bypassPermissions`，实际回退 `acceptEdits` + `--allowed-tools`，而 argv 快照按非 root 生成；另有 `amp: fresh` 与 2 项 `cliSpawn` 用例原生进程超过 5s 超时。另修复一处环境缺陷：本地 `node_modules`（根与 10 个包的 `model-bank` 链接）曾指向 `.claude/worktrees/admin-device-group/packages/model-bank`，导致 `logo` 字段读不到、类型检查假失败，已改回本仓 `packages/model-bank`（gitignore 内，未进提交）。
     未执行：真实页面验收、Docker 镜像构建、目标服务器升级、`origin` 推送。

- 上游同步（2026-12-02）：合并 `upstream/canary fd1db4a534`（14 个提交 / 174 个文件，`+3596 −767`，merge-base `f7091bee43ccc1b961d9cd4b51a203a7d9ea85ec`；本地起点 `8c89add59b`）。分支 `chore/t165-upstream-merge`，工作树 `/root/lobehub/.worktrees/t165-upstream-merge`，合并提交 `8e34ba5999`；备份分支 `backup/canary-pre-upstream-20261202`（合并前 `8c89add59b`）。Git 冲突 13 处，**无一处整文件选 ours /theirs**，归为「双留 / 并集 /fork 为底追加」三类：
  1. `apps/cli/src/commands/connect/index.ts`（双留）：上游 `createCodexLoginReporter` 导入与登录上报 / 停止调用（`info()` 内 `:705/:724/:759/:796`、`:1104`）保留；Fork 的 `wsClient.connectAndWaitForAuth()`（`:863`，含 try/catch 回滚）保留。`info()` 仍定义在 `runConnect` 内（`:379`），`isDaemonChild` 走 `appendLog` 的分支不变。
  2. `apps/server/src/services/deviceGateway/agents.ts`（双留）：`:82` 上游 `antigravityQuota`、`:204` Fork `tfsGitConfig` 并存。
  3. `apps/server/src/services/deviceGateway/index.ts`（**Fork 为干 + 上游 4 行插入**）：以 Fork 的 `DeviceListRead` / `toDeviceAttachments` / `readDeviceList`（`:47/61/171/186/202`）为主干，仅插入上游 `:372`；不要整体取上游，否则 CUST-010 的 `readDeviceList` 会丢。
  4. `apps/server/src/routers/lambda/device/index.procedures.test.ts`（**Fork 全量 pin 为底**）：补上游 Antigravity schema 断言；中间件长度按新骨架取 `addGitWorktree` 13 / `addWorkspaceDeviceWorkingDir` 14 / `copyAssetForPublish` 16。
  5. `.github/workflows/release-desktop-canary.yml`（双留）：`:54` `NODE_VERSION: '24.16.0'`、`:62` 仓库门禁 `github.repository == 'lobehub/lobehub' || vars.ENABLE_UPSTREAM_PUBLISH_WORKFLOWS == 'true'`。
  6. `package.json`（双留）：`:68` Fork `db:fork:reconcile`；`:539/:612/:627` 上游 `@lobehub/*-config ^4.0.0`、`oxlint 1.96.0`、`stylelint ^18.1.0`（上游已删 `stylelint-config-clean-order`，不要补回）。
  7. `src/store/projectWorkingDirectory/index.ts`（双留）：上游 `:6-10/364/368`（`liveRefreshInterval`、`useRealtimeTopic(ANY_RUN)`）与 Fork `:103-109/231-242`（`attachEnvironment` / `attachRepository`）并存。
  8. `locales/{en-US,zh-CN}/{chat,setting}.json` 与 `packages/locales/src/default/{chat,setting}.ts`（按 key / 对象字面量并集）：en-US /zh-CN 与 default 源三处同 PR 手写，未走 `bun run i18n`。
     语义冲突（git 不报）1 处：`packages/device-control` 的 `QuotaMenu.tsx` —— Fork 增量（导出 `CompactQuotaItem`、新增 `getCompactItems?` / `renderBody?` props、`compactItems` 三元回退、body 区 `<Flexbox gap={10}>` 条件渲染）按上游新 props 重写；同目录上游新增 `AntigravityQuotaMenu.tsx`、`antigravityQuotaView.ts`、`index.ts`。`getAntigravityQuota` 中间件计 **13 层**（上游 12 + Fork `wsCompatProcedure` 1），是 CUST-012 成员校验边界的守卫，不要为过测试改回 12。
     上游本次改动主题：A 异种 Agent（`60ee0a7851` Antigravity quota 31 文件 +1018、`8cf6c26a08` Codex 登录上报 + Team seats 26 文件 +1052、`c701f9af04` builtin tools 派发、`ebbdc44a9a` tool prompts 纠正）；B 设备 / 实时（`395d6e1654` 附件 URL 改 1 天签名、`cf4fee8c25` 唤醒 spinner、`ef39f82dfd` realtime 生命周期跟随 10 文件 +359）；C OAuth（`fd1db4a534` run 归属 OAuth client + 1h token，新增 `workspace.auditLog.actions.oauth_app.*`）；D 工具链（`b51cbeb010` lint configs 4.0.0 删 251 行、`06a1b77c25` 去 stylelint pin、`c1c0a51b59` 删静态 prompt 测试 −343）；E UI（`077faa45a4` Button `type` → `variant`、`ff885f21b5` sidebar 头像、`3bf5c3dfa3` OpenAPI token 用量）。
     迁移车道无变化：上游 14 个提交未新增 drizzle 迁移，Fork `9000/9001/9002` 仍在保留区队尾，`bun run db:fork:reconcile -- --check` 退出码 0，无需改 `FORK_TABLES` / `FORK_TABLE_DELTAS`。
     二开接点逐项核对：CUST-010 **已迁移（本轮核心）** —— `adminConsole/devices.ts:166 readDeviceList`、`:138/:264` 降级 `{channelCount:0, online:'unknown'}`、`database/.../adminConsole.ts:1057 shareOrigin='admin'` / `:174 online:'unknown'`、三态源 `GoalService/recovery.ts:504`；CUST-009 `labs/resolver.ts:36/39/53`、`ALL_LAB_FEATURES:68`、`updateSettingsConfig({labs}):367`；CUST-011 `lambda/config/index.ts:8/60`、`services/agent/index.ts:34/246/434 serverDefault`、`companyProvider.ts` 无 diff；CUST-013 `ProviderGrid/showsOwnTitle.ts:22`、`components/ProviderLogo/index.tsx`、`providerCard.ts logo`；CUST-012 `wsCompatProcedure` 9 处消费方；CUST-008 `src/features/AdminConsole/` 全目录在；CUST-001/002 `publish-custom-image.yml` + `deploy-custom-image.{sh,test.py}`；CUST-004/005 TFS `apps/server/src/services/tfs/*` + `src/services/tfs/agentContext.ts`；CUST-006 `@lichao0223/lobehub-cli` 0.0.78；CUST-003 无代码接点；CUST-007 待联调（历史遗留）。汇总：已迁移 1 / 未受影响 11 / 待联调 1。
     质量门：`tsrs --noEmit -p tsconfig.type-check.json --checkers 4` 退出码 0（183.40s，0 错误）；`bun run check --lint` 144 文件 / 250 规则退出码 0（8 warning / 0 error，**全为 `react(refs)` 且集中在 `QuotaMenu.tsx` 408/412/670/677/684/687/690/706**，该文件与 `origin/canary` 差异 0 字节，属上游既有基线，不计本轮引入）；`bun run db:fork:reconcile -- --check` 退出码 0；`bash -n scripts/deploy-custom-image.sh` 通过；`python3 scripts/deploy-custom-image.test.py` 27 项通过（7.114s）；冲突标记 `grep -rIn '^<<<<<<< \|^>>>>>>> '` 计数 0。
     测试：`apps/server` 35 文件 741 项通过（89.78s）；`packages/device-control` 19 项；`src/libs/realtime` 18 项；`apps/desktop` `GatewayConnectionCtr.test.ts` 156 项（补装 `fetch-socks@1.3.3` 后生效）；`src/libs/oidc-provider/provider.test.ts` 8 项；`apps/cli src/commands` 154 文件 / 2051 用例。CLI 27 例失败已归因为环境、非合并缺陷：24 例由环境变量泄漏 `LOBEHUB_OPERATION_ID` / `LOBEHUB_DAEMON=1` 走进「agent run 内运行」分支，`env -u LOBEHUB_OPERATION_ID -u LOBEHUB_DAEMON` 重跑全通过；3 例 `connect.integration.test.ts` 并发超时抖动，单独跑 8/8 通过（76.41s）。`packages/device-control/dispatch.test.ts` 4 例为 `git worktree list --porcelain -z` 在 git 2.34.1 上不支持（该测试由上游 `60ee0a7851` 引入，与 Fork 无关），需 git ≥ 2.36 环境复跑。
     依赖环境：worktree 原无 `node_modules`；`pnpm install --frozen-lockfile` 因 `.bunfig.toml` `save = false` 报 `ERR_PNPM_NO_LOCKFILE`，改用 `bun install`（3774 包 / 98s）并手工把 `node_modules/@achaos/*` 软链到 `../../packages/achaos/*`；本轮补 `boxide-js@0.1.1`、`fetch-socks@1.3.3`（`bun add` 对 `package.json` 的改动已 `git checkout` 还原，未进提交）。
     未执行：真实页面验收（CUST-010 UI 截图与 `unknown` 真机证据、CUST-007 真实认证中心联调）、Docker 镜像构建、目标服务器升级；主树 `/root/lobehub` 未触碰（无 checkout /stash/force push）。

## CUST-012：自部署工作区（成员侧只读）

- **差异**：云版工作区包含计费 / 套餐与前台工作区切换器；自部署只保留「管理台建工作区 + 加人 / 移人」与「设备共享、工作区筛选、工作区感知导航、URL 作用域」，不含计费与套餐。不做云版全量切换器（`ShellTopBar` 只显示当前工作区），成员经设置侧栏「我的工作区」进入。

- **读取链路**：`workspace.list`（`authedProcedure`，不是 `adminProcedure`）→ `WorkspaceModel.listUserWorkspaces()`，按 `workspace_members.user_id = ctx.userId AND deleted_at IS NULL` 取工作区 + 成员角色，按 `workspaces.updated_at` 倒序。管理台 `createWorkspace` 会同时插入 owner 成员行，所以创建者本人也能读到。

- **前端**：`src/services/workspace.ts` 封装 `workspace.list`；`useWorkspaces()` 读 `src/business/client/workspace-list.ts` 的用户级模块缓存（每个会话一次请求，未登录可 `{ enabled: false }` 跳过），返回 `WorkspaceListItem[]`，无数据为 `[]`。**刻意不走 SWR**：SWR 缓存按 `userId:workspaceId` 分区，进入工作区时会把「用于解析工作区的成员列表」清掉，导致作用域与 `X-Workspace-Id` 一起消失（实测过这个回环）。

- **作用域（T-157）**：`src/business/client/workspace-scope.ts` 把「URL 首段 slug + 成员列表」解析成当前工作区（`/admin`、`/settings` 等根段用 `features/Workspace/rootSegments` 排除）；`WorkspaceContextSlot` 全局同步路径并挂载成员列表请求，`getBusinessTrpcHeaders()` 因此能在 `/{slug}/...` 下发送 `X-Workspace-Id`（个人上下文不发）。`useActiveWorkspace*` 由同一快照同步派生，不在渲染期发请求；服务端仍以成员校验为准。成员端 403 `NOT_A_WORKSPACE_MEMBER` 由 `AsyncError` 转成「无权访问该工作区」并隐藏重试。

- **入口**：设置侧栏（`features/Workspace/WorkspaceDirectory.tsx`）列出「我的工作区」，每行跳到 `/{slug}/settings/devices`；无成员关系时显示空态「还没有被加入任何工作区」。客户端内跳转可用；工作区 URL 的整页刷新受 Next 代理 matcher 限制（未知根段 307 回 `/`），见「已知限制」。

- **空态**：设备共享弹窗保留 `setting:devices.share.empty`，新增 `setting:devices.share.emptyHint`：中「请联系管理员在 管理控制台 → 工作区 创建并把你加入。」/ 英「Ask an administrator to create a workspace in Admin Console → Workspaces and add you to it.」

- **测试**：`packages/business-server/src/lambda-routers/workspace.test.ts` 用真实 PGlite 迁移覆盖「成员可见（含角色）/ 非成员为空 / 软删成员不可见 / 未登录 401」；`src/services/workspace.test.ts`、`src/business/client/hooks/useWorkspaces.test.ts` 覆盖 service 调用与 hook 映射；`workspace-scope.test.ts` / `trpc-headers.test.ts` 覆盖 slug → header（个人上下文、未知 slug、列表未加载），`useActiveWorkspace.test.ts` 覆盖同步派生，设置侧栏现有组件测试覆盖「我的工作区」渲染与空态。

- **上游合并检查点**：`packages/business-server/src/lambda-routers/workspace.ts` 的 `list` 原来是返回 `[]` 的契约桩，合并上游后确认没有被改回桩。云版若在 `apps/server/src/routers/lambda/workspace.ts` 覆盖同一路径，本 Fork 保持「按成员关系读取」语义，不要引入计费字段。

- **已知限制**：Next 代理 `src/proxy.ts` 的 matcher 只列了已知根段，`/{workspaceSlug}/...` 的**整页刷新**会被 Next 兜底 307 回 `/`（客户端内点击「我的工作区」不受影响）。补 matcher 需要与保留根段表同步，避免误吞静态资源；留待工作区深链需求确认后单独处理。

- **不改变的部分**：`adminProcedure` 语义与云版计费 / 套餐代码均未修改；管理台设备详情共享卡片仍走 `adminConsole.listWorkspaces`（管理员视角），本次只补齐普通成员的读取能力。

- **成员端可见性与引导（T-153c，2026-12-01）**：成员进入 `/{slug}/settings/devices` 时，`device.listDevices` 按 `X-Workspace-Id` 返回工作区 public 设备（含 `shareOrigin='admin'` 行），卡片渲染「由管理员共享」标签、enroller 与在线三态。个人设备页始终只列个人池，因此新增 `src/features/Settings/devices/WorkspaceDevicesHint.tsx`（逻辑在同目录 `useWorkspaceDeviceLinks.ts`）：有工作区时在列表上方给出「工作区设备在对应工作区内查看」+ 每个工作区的「在「{{name}}」中查看」按钮，跳 `/{slug}/settings/devices`；没有工作区则不渲染。
  - 回归：`apps/server/src/routers/lambda/device/workspaceScope.test.ts` 覆盖「成员能看到 admin 共享行且 `sharedByAdmin=true`」「成员与工作区 owner 均不能 hide /remove/rename 该行且数据未变」；`useCanEditDevice.test.ts` 覆盖 admin 共享只读（owner 也是 false）但仍可操作（terminal /run），`useWorkspaceDeviceLinks.test.ts` 覆盖空列表、slug → 路径与名称兜底。
  - 已知限制：本机开发环境无 device gateway 时卡片显示离线；在线设备与双账号 docker 实测由 T-149e 统一执行。

- **工作区作用域鉴权（T-153a，2026-12-01；T-153d 收口 2026-12-02）**：`X-Workspace-Id` 只是**声明**。真校验 `lobeWorkspaceAuth`（`packages/business-server/src/trpc-middlewares/workspaceAuth.ts`）：`ctx.workspaceId` 非空时查 `workspace_members`（`deleted_at IS NULL`），非成员 / 已移除成员 / 工作区不存在 → 403 `FORBIDDEN` + `message = NOT_A_WORKSPACE_MEMBER`（结构化码 `error.data.errorData.code`）；通过则把 `ctx.workspaceRole`（`owner | admin | member | viewer`，`owner` 以 `workspaces.primary_owner_id` 为准，遗留 co-owner 标签降级 `admin`）写回上下文。
  - 接入点：`wsCompatProcedure`（**T-153d 起**，即 `agent` / `file` / `topic` / `session` / `sandboxStorage` / `dashboard` / `aiModel` 等全部内容 router）→ 校验先于任何 model /service 构造；`deviceProcedure`（`apps/server/src/routers/lambda/device/procedures.ts`，覆盖 `device.listDevices` 等全部设备读 / 写链路，经 `wsCompatProcedure` 继承，不再单独链）；`wsProcedure`（`device.workspace.*`、`deviceWorkspaceWorkingDirs`、workspace 契约桩的 `getSettings` / `getMyStatistics` / `getById`）；`wsAdminProcedure` / `wsOwnerProcedure` 再叠角色门。
  - `requireWorkspaceRole` 与 `requireWorkspaceRoleWhenScoped` 都是真实现（viewer 写 → 403 `INSUFFICIENT_WORKSPACE_ROLE`，`errorData.requiredRole` 给出所需角色）。后者的 10 个消费方（`dashboard` / `verify` / `asr` / `webBrowsing` / `mcpElicitation` / `aiModel` / `inboundWebhook` / `tools.{market,mcp,composio}`）全部挂在 `wsCompatProcedure` 上，因此收口后自动生效；个人作用域（无头）仍直接放行。
  - 语义不变项：`wsProcedure` 缺头仍是 400 `workspaceId is required`；compat 链路缺头仍走个人作用域（个人设备页永远看不到工作区设备，属 T-153c 的可见性引导范围）。
  - `market.creds.*` 的「不通过则降级」契约：新增 `lobeWorkspaceAuthOrPersonal`（同文件），校验失败把 `workspaceId` 降级为 `undefined` 而不是 403，`credsProcedure` 在 `cloudWorkspaceAuth` 之后链上它 —— 云版仍由 `cloudWorkspaceAuth` 负责同一语义。**只有 DB 报错不降级**（直接抛出），避免一次查询故障把工作区写入悄悄改到个人作用域。其余任何读写工作区数据的链路都不许用降级版。
  - **成员关系查询按请求记忆**：`membershipByRequest` 以请求级 `resHeaders` 实例为键（`createCaller` 场景回退到 ctx 对象本身，因为 tRPC 每个中间件都会浅合并出新的 ctx 对象），一个 batch 里多个内容 procedure 只查一次 `workspace_members`；失败结果不入缓存。
  - **测试约定**：不验证成员关系的单测（手写 ctx + mock 数据库）统一 `vi.mock('@/business/server/trpc-middlewares/workspaceAuth', ...)` 把 `wsCompatProcedure` 换成 `authedProcedure`、`lobeWorkspaceAuth` / `requireWorkspaceRoleWhenScoped` 换成透传；真实校验由 `workspaceAuth.test.ts` 与 `workspaceScope.content.test.ts`（真实 PGlite，覆盖 agent、sessionGroup、verify、inboundWebhook 四条链路）负责。链长度断言文件里 compat 过程的中间件数 +1 是这条边界的守卫。
  - **上游合并检查点**：ⓐ 上游若重写 `workspaceAuth.ts`，必须保留 `lobeWorkspaceAuth` 的真校验、`lobeWorkspaceAuthOrPersonal` 的降级语义与 `ctx.workspaceRole` 填充，否则自部署重新退化为「裸头可信」；ⓑ `packages/trpc/src/lambda/context.ts` 的 `AuthContext.workspaceRole` 是下游所有角色门（`canEditWorkspaceDevice`、`assertWorkspaceRowManageable`、`projectRights`）的类型来源；ⓒ `wsCompatProcedure` 必须保持 `authedProcedure.use(cloudWorkspaceAuth).use(lobeWorkspaceAuth)` 的顺序与成分（`cloudWorkspaceAuth` 只提供 `workspaceSlug` 形状，校验由 `lobeWorkspaceAuth` 拒绝而非降级）；ⓓ `apps/server/src/routers/lambda/device/index.procedures.test.ts` 与 11 个内容 router 的 `index.procedures.test.ts` 里 procedure 链长度是「链路必须校验成员」的守卫，不要为了过测试改回旧值；ⓔ `device/workspaceScope.test.ts` 与 `__tests__/workspaceScope.content.test.ts` 是越权回归（非成员带他人 `X-Workspace-Id` → 403 且不触达数据），删了等于放弃这条边界。
  - **已知边界**：服务端内部 `createCaller({ userId, workspaceId })`（agent 运行时工具、定时 / 自动化运行、OpenAPI 工作区密钥）现在同样受校验：调用方若不是该工作区成员会得到 403。这是有意的 fail-closed，但若某个后台任务以工作区发起人之外的身份代跑，需要在上游改用真实成员身份而不是放宽这道校验。cloud 版 `cloudWorkspaceAuth` 仍负责云侧 slug / 外部联系人语义，本 Fork 不改其契约。

## CUST-013：内置服务商自定义品牌（Tellhow AI）

- **问题**：`tellhow` 是内置服务商，但 `@lobehub/icons` 里没有泰豪的 mark。卡片走 `ProviderCombine` 时会退化成灰色齿轮占位图形、且不显示名称，而紧邻的左侧服务商菜单显示「Tellhow AI」—— 同一页面两处对不上（T-136 用户反馈）。
- **做法**：`ModelProviderCard` 新增可选 `logo?: string`，`tellhow.ts` 指向 `/avatars/tellhow-ai.png`；新增 `showsOwnTitle(id, source, logo)` 判定「有 logo / 非内置 / 与其它厂商共用图形（`chatgpt`、`doubaospeech`）」时按「图标 + 名称」渲染，其余仍保留上游 wordmark 行为。`logo` 经 aiInfra 查询与 store 映射透传到前端。四处渲染点统一：`ProviderGrid/Card.tsx`（24px, 圆角 6）、`ProviderMenu/Item.tsx`（22px, 圆角 4）、`ProviderConfig/index.tsx` 头部、`ProviderMenu/SortProviderModal/GroupItem.tsx`。
- **图标来源**：官方 logo `https://home.tellhowsoft.com/page/resource/userfile/image/zhishichanquan/tellhowlogo5.png`。横排 wordmark 缩到 24px 必糊，书法「泰豪」也不可辨，因此只取 logo 中唯一的独立品牌符号 —— 图形化红色 **e**（官方色 `#C21823`），做红底白 e 的 512×512 RGBA 圆角方板（e 宽占 71%、圆角 18%），实测 24px 下轮廓仍连得住。
- **上游合并检查点**：⓪ 2026-12-01 起左侧菜单与模型切换面板共用 `src/components/ProviderLogo/index.tsx`，「logo 优先」判定在该组件里（不是 `Item.tsx`）—— 上游若重写它，要确认 `logo` 仍先于 `isCustomBranding` 与 `ProviderIcon` 生效；① `packages/model-bank/src/types/providerCard.ts` 的 `logo` 字段与 `tellhow.ts` 的 `logo` 取值不得被上游改动覆盖；② `showsOwnTitle` 是「是否忽略 `@lobehub/icons` wordmark」的唯一判定，上游若重写 `Card.tsx` / `Item.tsx` / `ProviderConfig` 的渲染分支，需把这些分支重新接上，否则 Tellhow 会退回灰色齿轮；③ `AiInfraRepos.getAiProviderList()` 与 `aiInfra` store 的 `logo` 透传（`action.ts`）任一被删都会让前端拿不到 logo，退化成无名称占位；④ `public/avatars/tellhow-ai.png` 必须随镜像发布。
- **不改变的部分**：`source !== 'builtin'` 的自定义服务商原本就走「图标 + 名称」，行为不变；`ProviderCombine` 组件本身未改。
- **验证**：`showsOwnTitle.test.ts`、`modelProviders/tellhow.test.ts`、`aiInfra/__tests__/getAiProviderList.test.ts`；3210 实测四处渲染 + 浅 / 深色截图（2026-11-30，T-136）。
