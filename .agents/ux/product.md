<!-- lobe-design-init: version=6.11.0 fingerprint=0c94e313327b -->

# 产品画像（lobe-design・Round 1）

> 由 lobe-design 05-init 生成。任何 UI 任务先读本文件与 [components.md](components.md)，再进 stage。重跑 init 时整份更新，不追加。
> 视觉 token 与品牌语气以仓库根的 `DESIGN.md` 为准；用户流程的设计价值（自然 / 意义感 / 确定性 / 成长）见 `ux` skill。三者冲突时：token 听 `DESIGN.md`，流程听 `ux`，其余按 lobe-design 的 stage。

## 一句话

LobeHub 是开源的 AI Agent 工作空间：用户创建和组织 Agent，与 Agent / Agent 群组对话，让 Agent 跑任务、产出文档与作品，并管理模型、插件、技能、知识库与记忆。

## 平台

| 平台    | 主次                  | 入口                                                                                          | 交互前提                                                 |
| ------- | --------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| web     | 主                    | `src/spa/router/desktopRouter.*`，路由段在 `src/routes/(main)`                                | 鼠标 + 键盘，宽屏，多面板（侧栏 / 主区 / 右侧面板）      |
| desktop | 主（与 web 共用页面） | `apps/desktop`（Electron），`src/routes/(desktop)`、`src/features/Electron`、`Desktop*Bridge` | 同 web，另有窗口标题栏、系统菜单、本地文件与设备、快捷键 |
| mobile  | 次                    | `src/spa/router/mobileRouter.config.tsx`，路由段在 `src/routes/(mobile)`                      | **触控为主**，窄屏单栏，以点按为主，不依赖悬停           |
| popup   | 辅                    | `src/routes/(popup)`                                                                          | 独立小窗：单个 Agent / 群组 / 进程，信息只保留当前任务   |

平台：web, desktop, mobile

`project-scan` 只识别到 web；desktop 与 mobile 来自上表的目录，判断时以本表为准。**mobile 是同一套 DOM SPA 的移动入口**（`src/spa/entry.mobile.tsx`，原子层同样取自 `@lobehub/ui`），不是 React Native：RN 专属规则不适用，web 的组件与 lint 规则照常适用；C-20 这类「仅 mobile」的规则指的就是这个入口。web 与 desktop 共用 `desktopRouter.shared.tsx`，平台差异只放在 `desktopRouter.config*.tsx`（见 `spa-routes` skill）。

## 产品类型

消费级 AI 聊天 + 个人 / 团队 Agent 工作空间。主体是对话与内容生产界面，设置、资源和用量页面接近 SaaS 工具。不是企业后台，也不是营销站（本仓库不含官网页面）。

## 用户

| 角色                | 权限边界                                                   | 使用频率       |
| ------------------- | ---------------------------------------------------------- | -------------- |
| 个人用户            | 自己的 Agent、话题、文档、资源、记忆与设置                 | 高频，每天多次 |
| 工作区成员 / 管理者 | 工作区内共享的 Agent、项目、资源；管理者另有成员与权限设置 | 中高频         |
| 自部署管理员        | 部署、环境变量与模型提供商配置                             | 低频           |
| 分享访客            | 只看或使用被分享的 Agent / 话题 / 页面                     | 偶发           |

## 核心任务

1. 与 Agent 或 Agent 群组对话，查看流式回复、工具调用与产出。
2. 创建、配置和发现 Agent（角色、模型、插件、技能、知识库）。
3. 给 Agent 派任务，跟踪进度、审批与结果。
4. 编写和管理文档 / 页面，整理资源与知识库。
5. 选择和配置模型与服务商。
6. 管理记忆、偏好与工作区设置。

## 适用性

**SPA 样式（web、desktop、mobile、popup）** — D-01、30-structure 和 lint 提示中的主题 token 要求适用，`createStaticStyles` 示例不适用于新代码。仓库的 `stylex-migration/no-emotion-styles` 会拦截新增的旧样式导入。新样式用 StyleX，动态值、存量文件和例外按 [react](../skills/react/SKILL.md#styling) 处理。

| 规则 / 原型                                                               | 结论           | 说明                                                                                                                                                                       |
| ------------------------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C-04 对话界面的组合顺序                                                   | 强调           | 对话是主路径；新对话类页面先对照 C-04                                                                                                                                      |
| E-02 `@lobehub/editor`、E-04 `@lobehub/icons`、E-06 `@lobehub/streamdown` | 强调           | 聊天输入与文档编辑、模型与厂商徽标、流式 markdown 是高频件                                                                                                                 |
| K-05 / X-1 状态与反馈                                                     | 强调           | 流式生成、工具运行、任务执行都有长时间中间态；加载 / 失败 / 空态要齐                                                                                                       |
| D-08 暗色模式、D-07 主题声明                                              | 强调           | 主色与中性色由用户配置（见 `DESIGN.md`），一律走 `cssVar`，不写死色值                                                                                                      |
| D-09 / X-6 响应式                                                         | 强调           | 同一功能常有 web 与 mobile 两套入口；改 web 页时确认 mobile 对应页是否受影响                                                                                               |
| X-5 / K-07 可访问性                                                       | 强调           | 键盘可达（desktop 快捷键重度使用，见 `hotkey` skill）、触控目标 ≥ 44px（mobile）                                                                                           |
| hover-only 交互（只在悬停时出现的操作、悬停展开的菜单、悬停才显示的说明） | mobile **N/A** | mobile 以点按为主：操作要常驻或放进点按打开的菜单；`Tooltip` 不能承载必要信息。web /desktop 可用悬停作为增强，但不能是唯一入口                                             |
| P-02 列表 / 搜索 / 筛选、P-03 详情、P-05 配置 / 设置                      | 适用           | 资源、Agent、任务、设置页                                                                                                                                                  |
| P-04 新建 / 编辑表单                                                      | 适用           | Agent 配置、模型服务商配置；就地编辑优先（C-17）                                                                                                                           |
| P-08 计费 / 用量                                                          | 部分适用       | 只有用量统计类页面；不新造计费后台                                                                                                                                         |
| P-01 总览看板、P-07 监控 / 日志                                           | 部分适用       | 仅 dashboard、任务与设备状态等少数页面；不是主形态                                                                                                                         |
| P-06 审批队列、P-09 评测对比                                              | 少量           | 工具调用审批是对话内组件，不做成独立队列页；评测页面向开发者，按 saas 处理                                                                                                 |
| C-07 / C-08 控制台套件、高密度后台（A-08 后台档）                         | 不作为默认     | 主界面按消费级密度；只有设置与资源类页面可取更高密度                                                                                                                       |
| 20 视觉方向 / 落地页类场景                                                | 少量           | 本仓库没有营销站；仅 onboarding、空态和分享页有「记忆点」需求                                                                                                              |
| mobile 外壳：桌面页面在 mobile 全屏打开                                   | 强调           | 页头左侧是返回（无历史时回首页）与侧栏抽屉（桌面 `NavPanelPortal` 的内容），不写死桌面的左栏开关；右侧面板在 mobile 是全屏抽屉，默认收起                                   |
| C-19 滚动边缘、C-20 mobile 浮动框架                                       | 待定           | 采用需要把各页的滚动容器改成从屏幕顶端开始（内容从框架后面滚过）；`@lobehub/ui` 已是 ^6.13（含 `ProgressiveBlur`）。在此之前 mobile 保持实底页头，新页面不要半套用胶囊样式 |
| LOBE-RN-DOM-UI 与 React Native 专属条目                                   | 不适用         | mobile 是 DOM SPA，不是 RN                                                                                                                                                 |

## 文案

copy-profile: consumer; /settings, /resource, /dashboard, /eval → saas

- 人称：**你**（现有 zh-CN 文案以「你」为主）；涉及企业采购、发票、合同的页面才用「您」，并在此登记。
- 用户的词优先：「对话」「助手 / Agent」「话题」「记忆」，不写实现词（会话实例、向量存储）。
- 可创建、命名、搜索、分享、迁移和删除的 Topic 实体统一称为 **topic /topics（话题）**；conversation（对话）仅用于聊天行为或消息内容，不作为 Topic 的同义名称。
- Channel 内承接某条消息的独立讨论统一称为 **thread（线程）**，不称「分支」或「分支讨论」；Git 分支、Topic 分支及其他产品概念不受此规则影响。
- i18n：默认文案写在 `packages/locales/src/default/*.ts`，手工同步 `locales/en-US` 与 `locales/zh-CN`，其余语言由 CI 翻译（见 `i18n` skill）。术语以已有 locale 为准。
