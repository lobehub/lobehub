# LOG — 经验日志

> 格式与约束见 [README.md](README.md)。每条一个 \`\`\`learning 块；由 `node scripts/check-learnings.mjs` 校验。
> 新条目追加在末尾；复发时不要改旧条目，新开一条并填 `occurrences` / `previous_layer`。

## LRN-20261014-01・视觉打磨时仍被架构规范占用注意力

```learning
id: LRN-20261014-01
date: 2026-10-14
status: landed
symptom: 调视觉细节时还在大量考虑项目架构是否符合 LobeUI 规范
source: user-correction
scenario: product-polish
stage: 50-visual
occurrences: 2
previous_layer: rule
root_cause: 旧 03-polish 的加载清单包含 C-08（组件选型），SKILL.md 把「硬性前提」声明为任何阶段都成立
layer: structure
layer_reason: 之前只在提示里写「专注视觉」（rule），复发；改为加载白名单写进 pipeline.json，由 check-structure.mjs 的 isolation:* 校验，架构硬规则交给 lint 兜底
artifacts: scripts/pipeline.json, scripts/check-structure.mjs, stages/50-visual.md, LOBE-ANTD-IMPORT
regression: scripts/check-structure.mjs isolation:50-visual
version: 2.0.0
```

## LRN-20261014-02・components.md 引用了未定义的 K-16

```learning
id: LRN-20261014-02
date: 2026-10-14
status: landed
symptom: 规则引用了一个不存在的编号 K-16，读者找不到规则
source: system-scan
scenario: -
stage: 30-structure
occurrences: 1
root_cause: 规则编号没有一致性校验
layer: structure
layer_reason: 文档级一致性可以完全机械判断，放进 check-structure.mjs 的 no-dangling-ids
artifacts: scripts/check-structure.mjs, references/components.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 2.0.0
```

## LRN-20261014-03・豁免注释被当成万能开关

```learning
id: LRN-20261014-03
date: 2026-10-14
status: landed
symptom: 代码里出现不带理由的 lobe-design-ignore，审查时无法判断豁免是否合理
source: review
scenario: -
stage: 80-review
occurrences: 1
root_cause: 旧版 lint 只要同行出现 ignore + ID 就跳过，理由是可选的
layer: lint
layer_reason: 「ignore 后面有没有 `: 理由`」可以用正则确定性判断；没有理由的豁免不生效并报 FAIL
artifacts: LOBE-IGNORE-NO-REASON, scripts/lint-lobe.mjs
regression: tests/fixtures/bad-visual.tsx
version: 2.1.0
```

## LRN-20261014-04・字阶挤在一起、字距加宽，页面一眼像模板

```learning
id: LRN-20261014-04
date: 2026-10-14
status: landed
symptom: 标题用 16/18/20/22/24/28 六档相邻字号，小标签 letter-spacing 0.2em，看起来像 AI 模板
source: review
scenario: launch-visual
stage: 50-visual
occurrences: 2
previous_layer: rule
root_cause: A-02 只写了「≤ 5 档、相邻 ≥ 1.25 倍」的文字判据，打磨时没人数
layer: lint
layer_reason: 档位数和相邻比值、字距数值都可以从样式源码里数出来
artifacts: LOBE-FONT-SIZE-SCALE, LOBE-LETTER-SPACING, A-02
regression: tests/fixtures/bad-visual.tsx
version: 2.1.0
```

## LRN-20261014-05・异步动作静默、危险操作没确认

```learning
id: LRN-20261014-05
date: 2026-10-14
status: landed
symptom: 导出 / 删除点了之后没有任何结果提示，删除密钥也没有二次确认
source: review
scenario: operate-build
stage: 70-detail
occurrences: 1
root_cause: X-3.2 / X-3.3 只能人工读代码（R），70 stage 时间紧时被跳过
layer: lint
layer_reason: 「有 async handler 却没有 toast / setError」「有 handleDelete 却没有 Popconfirm / confirm / 撤销」是共现关系，check-detail 可以确定性判断（WARN，允许父组件处理时写理由豁免）
artifacts: DETAIL-NO-RESULT-FEEDBACK, DETAIL-DANGER-NO-CONFIRM, X-3.2, X-3.3
regression: tests/fixtures/detail-bad.tsx
version: 2.1.0
```

## LRN-20261014-06・方向卡写得像任何一家公司

```learning
id: LRN-20261014-06
date: 2026-10-14
status: open
symptom: 20 产出的方向卡换掉 Logo 后对竞品同样成立
source: review
scenario: launch-visual
stage: 20-direction
occurrences: 1
root_cause: 竞品替换测试依赖主观判断
layer: style
layer_reason: 暂无可数的量；先保留在 A-01 的人工判据里，观察是否复发
why_not_code: 「方向是否只属于这个主体」需要理解业务语义，无法用正则或计数判断；复发时考虑把方向卡改成必填「主体名词」字段的结构化模板（structure 层）
artifacts: A-01
regression: -
```

## LRN-20261014-07・在真实代码上跑出误报与截断

```learning
id: LRN-20261014-07
date: 2026-10-14
status: landed
symptom: 在 lobehub/src/features 上跑 lint，LOBE-FIXED-WIDTH 命中 matchMedia('(min-width: 768px)') 和测试文件里的 { width: 1000 }；check-detail --json 经管道输出被截断成非法 JSON
source: system-scan
scenario: system-unify
stage: 60-system
occurrences: 1
root_cause: 规则只在自造 fixture 上验证过；脚本用 process.exit 结束导致管道缓冲未刷新
layer: lint
layer_reason: 误报模式可以确定性排除（media query、非 px 值、测试文件），并用 good fixture 锁住不再复发
artifacts: LOBE-FIXED-WIDTH, scripts/lint-lobe.mjs, scripts/check-detail.mjs
regression: tests/fixtures/bad-visual.tsx (命中) + tests/fixtures/good-visual.tsx (误报反例)
version: 2.1.0
```

## LRN-20261014-08・工作区只有一个入口，git 提交里却仍有 6 个

```learning
id: LRN-20261014-08
date: 2026-10-14
status: landed
symptom: 端到端验收发现 projects/*/SKILL.md × 5 只在工作区删除、从未提交；git HEAD 仍跟踪 6 个 SKILL.md，新 clone 出来就是 6 个 skill
source: review
scenario: -
stage: 30-structure
occurrences: 1
root_cause: single-entry 只扫描文件系统，不看 git 索引；工作区状态掩盖了提交状态
layer: structure
layer_reason: 「提交树中只有一个 SKILL.md」可以用 git ls-files 机械判断，放进 check-structure.mjs 的 single-entry-git，并提交删除
artifacts: scripts/check-structure.mjs
regression: scripts/check-structure.mjs single-entry-git
version: 2.1.2
```

## LRN-20261014-09・组件约束过死：业务组合件被硬套通用组件

```learning
id: LRN-20261014-09
date: 2026-10-14
status: landed
symptom: 「必须用 base-ui」被当成全局铁律，chat 这类业务组合件也去套库里的通用组件，再打一堆覆盖补丁；同时有人在项目里重写 Button / Table
source: user-correction
scenario: operate-build
stage: 30-structure
occurrences: 2
previous_layer: rule
root_cause: C-01 把「原子层必须取用」写成了没有边界的硬性规则，没有声明组合层该自建；模型只能两个方向都错
layer: lint
layer_reason: 「重新实现了原子层」可以用声明形态确定性识别（`(export )?(const|function) Button|Modal|Table|Input…`），实现为 WARN 并附 good fixture 反例；分层判据本身留在 C-11
artifacts: LOBE-REIMPLEMENT-ATOM, C-11, C-01, C-02, scripts/lint-lobe.mjs
regression: tests/fixtures/bad-composite.tsx (命中) + tests/fixtures/good-composite.tsx (组合层自建不报)
version: 3.0.0
```

## LRN-20261014-10・抽象指令（体验不好 / 丑 / 难用）没有可执行内容就动手

```learning
id: LRN-20261014-10
date: 2026-10-14
status: landed
symptom: 用户说「体验不好」「丑」，Agent 直接开始改，改完双方都不知道算不算改好
source: user-correction
scenario: product-polish
stage: 40-flow
occurrences: 2
previous_layer: style
root_cause: 提示里只有「先理解业务」，没有把抽象说法归一化成「改哪里 + 看到什么算改好了」的机制
layer: structure
layer_reason: 归一化表可以放进 pipeline.json 的 intentSignals，由 route.mjs 在路由阶段执行，并新增 clarify 颗粒度强制追问——结构性保证，不依赖模型自觉
artifacts: scripts/intent.mjs, scripts/pipeline.json, stages/40-flow.md
regression: tests/run.mjs intent 小节（归一化 + clarify）
version: 3.0.0
```

## LRN-20261014-11・reference 整份加载挤占注意力

```learning
id: LRN-20261014-11
date: 2026-10-14
status: landed
symptom: 只改一个间距，也要把 48KB 的 components.md 读进上下文；当前场景无关的条目占据注意力
source: user-correction
scenario: -
stage: 50-visual
occurrences: 1
root_cause: stage 的「只加载」只声明到文件级，没有声明到条目级
layer: structure
layer_reason: tidier 的做法是把加载粒度写进文件自身的 refs:meta 块（tier + entries + triggers），由 refs.mjs 解析、check-structure.mjs 校验，属于结构层
artifacts: scripts/refs.mjs, references/*.md, scripts/check-structure.mjs, SKILL.md
regression: scripts/check-structure.mjs refs-meta + tests/run.mjs refs 小节
version: 3.0.0
```

## LRN-20261014-12・新项目每次会话都要重新解释纪律

```learning
id: LRN-20261014-12
date: 2026-10-14
status: landed
symptom: 消费方项目没有 AGENTS.md，每个新会话都要重新交代入口、加载纪律和纠正往哪记；纠正只活在当次对话里
source: user-correction
scenario: -
stage: 05-init
occurrences: 2
previous_layer: rule
root_cause: skill 只描述了「进入某个 stage 之后怎么做」，没有定义「怎么被这个项目发现」
layer: structure
layer_reason: 新增 05-init stage + bootstrap 场景 + scripts/bootstrap.mjs，用托管块做幂等块级写入，块外内容不变由 tests 锁住
artifacts: stages/05-init.md, references/init.md, scripts/bootstrap.mjs, scripts/pipeline.json
regression: tests/run.mjs bootstrap 小节（块外内容不变 + 幂等 + --check）
version: 3.0.0
```

## LRN-20261014-13・通用经验回流会带进品牌印记与小众场景

```learning
id: LRN-20261014-13
date: 2026-10-14
status: landed
symptom: 消费方把自己的项目级经验直接提给上游仓库，里面混着内部代号和只对本项目成立的场景
source: user-correction
scenario: -
stage: 80-review
occurrences: 1
root_cause: 「回流」只有口头约定，没有机械判据，也没有筛掉品牌印记的手段
layer: structure
layer_reason: 五条回流判据（landed + 版本 / 层在前三层 / occurrences ≥ 2 / 无品牌词 / 字段齐全）都是机械判断，但落地物是一个筛选脚本 + 契约文档（不是 lint 规则本身），所以落在 structure 层：让不合格的条目不可能被提出来
artifacts: scripts/upstream.mjs, CONTRIBUTING.md
regression: tests/run.mjs upstream 小节（品牌词条目被挡、通用条目放行）
version: 3.0.0
```

## LRN-20261014-14・会话页（LobeHub 核心页面类型）没有场景可接

```learning
id: LRN-20261014-14
date: 2026-10-14
status: landed
symptom: 「做一个 Agent 会话页」落到模糊指令，给不出 pipeline；而它和后台列表页一样是有主任务区的构建型页面
source: review
scenario: operate-build
stage: 40-flow
occurrences: 1
root_cause: operate-build 的信号词只覆盖后台 / 看板 / 表单 / 工作流，漏了对话类；agent / 会话 / 消息流这些词当时只在 components.md 的 C-04 里出现，没有进路由
layer: structure
layer_reason: 场景信号表在 pipeline.json，属于结构层的输入；补词 + 配 route-case 是唯一能保证可复现的做法
artifacts: scripts/pipeline.json, tests/route-cases.json, stages/40-flow.md
regression: tests/route-cases.json（做一个 Agent 会话页 / 开发一个对话页面）
version: 3.0.1
```

## LRN-20261014-15・模型词挂在 stage keywords 上导致双重与不可达

```learning
id: LRN-20261014-15
date: 2026-10-14
status: landed
symptom: 「双钻」和「格式塔」都进不了正确的 stage：前者同时挂 00/40 命中两个、落成 medium；后者（只归 00）永远解析不到，落成模糊指令。点名 00 自己的规则时还会排出一个多余的 @selfcheck
source: user-correction
scenario: -
stage: 00-brief
occurrences: 2
previous_layer: rule
root_cause: 把模型的口语说法当成普通关注点关键词塞进了 stage.keywords，但（a）00-brief 被排除在 concernTable 之外，（b）一个模型可以挂多个 stage，关键字通道天然是一对多的
layer: structure
layer_reason: 新增 modelSignals（词 → 规则 id）由路由器第 1 步解析，归属唯一仍由 ruleOwners 决定；check-structure.mjs 增加 model-signals / model-signals-dual 两条校验，从结构上排除「模型词又混回 keywords」和「指向无归属 id」
artifacts: scripts/pipeline.json, scripts/route.mjs, scripts/check-structure.mjs, tests/route-cases.json
regression: tests/route-cases.json（8 个模型词各一条 + 双钻只归 00）
version: 3.0.1
```

## LRN-20261014-16・备份与临时验证脚本会随仓库一起腐化

```learning
id: LRN-20261014-16
date: 2026-10-14
status: landed
symptom: 仓库根堆了 786MB 的 temp/ 参考 clone、已被 git tag 覆盖的 .backup/ 归档、12 个 .verify-*.sh|.out.txt 临时脚本；README 是开发者笔记，新用户不知道从哪开始
source: user-correction
scenario: -
stage: 05-init
occurrences: 1
root_cause: 没有仓库级的 .gitignore 和安装入口，验证脚本靠「先写一个再删」的临时习惯维护，没人负责收口
layer: structure
layer_reason: 删掉冗余 + 加 .gitignore/install.sh/CI，把 bootstrap 的文件系统级验收折进 tests/run.mjs —— 让验证成为回归的一部分而不是外部脚本
artifacts: .gitignore, install.sh, .github/workflows/ci.yml, tests/run.mjs
regression: tests/run.mjs bootstrap 小节（落盘 + 块外逐字保留 + 幂等 + --check 三种语义）
version: 3.0.1
```

## LRN-20261014-17・消费方回流（3.1.0）

```learning
id: LRN-20261014-17
date: 2026-10-14
status: landed
symptom: 图标按钮、开关、下拉写了 aria-label，读屏里仍是无名控件或名字读两遍
source: review
scenario: -
stage: 30-structure
occurrences: 4
root_cause: 部分原子件只解构固定 props，aria-* 被静默丢掉；规则里只说了要写 aria-label，没说写在哪里才生效
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/components.md, C-12
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-18・消费方回流（3.1.0）（4.0.0 移除 C-13：非设计，改 rejected）

```learning
id: LRN-20261014-18
date: 2026-10-14
status: rejected
symptom: Alert 只剩一句通用标题，这次的具体内容不见了
source: review
scenario: -
stage: 30-structure
occurrences: 4
root_cause: 废弃 prop 与新 prop 同时传时组件只认新 prop，规则没有提到迁移期的覆盖关系
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/components.md, C-13
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-19・消费方回流（3.1.0）（5.0.0 移除 C-14：组件问题，归 lobe-ui，改 rejected）

```learning
id: LRN-20261014-19
date: 2026-10-14
status: rejected
symptom: 下拉选中后触发器空白、搜索下拉服务端有结果却显示未找到、小数显示成 0
source: review
scenario: -
stage: 30-structure
occurrences: 4
root_cause: Select 空值语义、AutoComplete 只按 value 过滤、InputNumber 默认精度都没有写进选型规则
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/components.md, C-14
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-20・消费方回流（3.1.0）（5.0.0 精简 C-15：组件接线部分移除，只留设计判据）

```learning
id: LRN-20261014-20
date: 2026-10-14
status: landed
symptom: 命令式确认弹窗调用后没有界面、按钮是英文 OK、请求未完成弹窗就关闭；面板里的二级菜单一按就关掉父面板
source: review
scenario: -
stage: 30-structure
occurrences: 4
root_cause: 命令式弹窗需要 Host、onOk 等待 Promise、浮层 portal 冒泡与嵌套关闭这些接线规则缺失
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/components.md, C-15
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-21・消费方回流（3.1.0）（5.0.0 移除 C-16：组件问题，归 lobe-ui，改 rejected）

```learning
id: LRN-20261014-21
date: 2026-10-14
status: rejected
symptom: 工具栏控件各占一行、Grid 列数不对、一句话被拆成几行、页签贴着下方内容
source: review
scenario: -
stage: 30-structure
occurrences: 4
root_cause: 原子件的默认宽度、Grid rows 含义、Text 默认块级、Tabs 无外边距没有成文
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/components.md, C-16
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-22・消费方回流（3.1.0）（5.0.0 精简 C-17：组件接线部分移除，只留设计判据）

```learning
id: LRN-20261014-22
date: 2026-10-14
status: landed
symptom: 独立字段报缺少 Form 上下文，重置后控件仍显示旧值
source: review
scenario: -
stage: 30-structure
occurrences: 4
root_cause: 选型表只写了 Form 骨架，没有区分独立字段与非受控控件的重置方式
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/components.md, C-17
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-23・消费方回流（3.1.0）

```learning
id: LRN-20261014-23
date: 2026-10-14
status: landed
symptom: 想要命令面板时找不到组件，或把 SearchBar 的 mod+k 当成打开弹层
source: review
scenario: -
stage: 30-structure
occurrences: 4
root_cause: 选型表把 SearchBar 写成带 spotlight 的搜索，C-05 没有列命令面板
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/components.md, C-02, C-05
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-24・消费方回流（3.1.0）

```learning
id: LRN-20261014-24
date: 2026-10-14
status: landed
symptom: 加载失败显示成 0 条或空态，加载中同时写着没有数据，同一个失败既画在区块上又弹 toast
source: review
scenario: -
stage: 70-detail
occurrences: 4
root_cause: K-05 只列了四种状态要回答的问题，没有写实现时最常见的三种伪装
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/craft.md, K-05, stages/70-detail.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-25・消费方回流（3.1.0）

```learning
id: LRN-20261014-25
date: 2026-10-14
status: landed
symptom: 面板里的卡片或代码块高度被压成 0，列不再滚动
source: review
scenario: -
stage: 30-structure
occurrences: 4
root_cause: K-10 没有覆盖定高纵向 flex 对 overflow 非 visible 子项的压缩
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/craft.md, K-10
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-26・消费方回流（3.1.0）

```learning
id: LRN-20261014-26
date: 2026-10-14
status: landed
symptom: 中文界面的空图表显示英文 No Data，厂商徽标是灰色插头或换成别的品牌
source: review
scenario: -
stage: 30-structure
occurrences: 4
root_cause: E-01 已知坑缺 NoData 默认文案与 loading；E-03 没写业务 id 要先折成映射关键字
layer: rule
layer_reason: 需要结合场景判断组件用法，无法用单行正则确定性识别，先落在 references 编号规则并挂进所属 stage 的症状表
artifacts: references/ecosystem.md, E-01, E-03
regression: scripts/check-structure.mjs no-dangling-ids
version: 3.1.0
```

## LRN-20261014-27・重排回流：不工作的控件与审核队列顺序（5.0.0）

```learning
id: LRN-20261014-27
date: 2026-10-14
status: landed
symptom: 切换后画面不变的控件、没接数据的占位图、重复出现的同一个数留在页面上；审核队列按创建时间倒序，最早的提交沉到最后一页
source: review
scenario: archetype
stage: 40-flow
occurrences: 2
root_cause: W-07 只问「服务哪个决定」，没有点名不工作的界面元素；P-06 只写「按提交时间或优先级」，没有写方向
layer: rule
layer_reason: 需要结合页面目的判断，无法用正则确定性识别；落在 W-07 / P-06 并由 40-flow 处理
artifacts: references/copy.md, W-07, references/admin-archetypes.md, P-06
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.0.0
```

## LRN-20261014-28・重排回流：部分失败只重试失败的查询（5.0.0）

```learning
id: LRN-20261014-28
date: 2026-10-14
status: landed
symptom: 多查询拼成的页面里一个查询失败，整页显示红字或整页重刷，已成功的数据也被清掉
source: review
scenario: -
stage: 70-detail
occurrences: 2
root_cause: K-05 讲了整块失败与已有数据的刷新失败，没有讲同一页多个查询的部分失败
layer: rule
layer_reason: 是否部分失败取决于数据来源的拆分，无法用正则确定性识别；落在 K-05
artifacts: references/craft.md, K-05
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.0.0
```

## LRN-20261014-29・lint 误报：token 字体与不可聚焦 SVG 的 outline（5.0.0）

```learning
id: LRN-20261014-29
date: 2026-10-14
status: landed
symptom: fontFamily 写 inherit 或 cssVar 三元时被报 LOBE-FONT-FAMILY；地图 SVG path 上的 outline: none 被报 LOBE-OUTLINE-NONE
source: review
scenario: -
stage: 70-detail
occurrences: 2
root_cause: LOBE-FONT-FAMILY 只认紧跟冒号的 cssVar；LOBE-OUTLINE-NONE 逐行匹配，不看元素是否可聚焦、是否已有 :focus-visible 替代
layer: lint
layer_reason: 取值来源与所在样式块都能机械判断：按值分支判断 token / 继承，按样式块判断 SVG 图形与替代指示
artifacts: LOBE-FONT-FAMILY, LOBE-OUTLINE-NONE, scripts/lint-lobe.mjs
regression: tests/fixtures/bad-focus.tsx（good-fp-copyable.tsx / good-fp-model.tsx / good-outline.tsx 锁误报）
version: 5.0.0
```

## LRN-20261015-01・比较画面只给差值或只给两个值，评测控制台缺原型（5.1.0）

```learning
id: LRN-20261015-01
date: 2026-10-15
status: landed
symptom: 比较两次结果的画面只给差值或只给两个数，不写对齐口径；评测 / 实验控制台没有对应原型，计数、矩阵、失败归因各页各画
source: review
scenario: operate-build
stage: 50-visual
occurrences: 1
previous_layer:
root_cause: 规则缺失：K-08 只管图表本身，P-01 只管看板的基准，没有通用的比较判据，也没有评测类控制台的原型
layer: rule
layer_reason: 是否给了基准、口径和差异筛选要读页面结构判断，无法用正则确定性识别；通用部分落 K-11，评测专属部分落 P-09
artifacts: references/craft.md, K-11, references/admin-archetypes.md, P-09
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.1.0
```

## LRN-20261016-01・规则仍按 lobe-ui 5.x 的导入入口与主题写法（5.3.0）

```learning
id: LRN-20261016-01
date: 2026-10-16
status: landed
symptom: 规则、示例和 lint 仍要求从 @lobehub/ui/base-ui 导入、用 antd-style 写样式、用 ThemeProvider 定主色与外观，lint 只拦 --ant-* 覆盖，看不到 --lobe-* 覆盖和 antd-style 导入
source: system-scan
scenario: product-polish
stage: 30-structure
occurrences: 1
previous_layer:
root_cause: lobe-ui 6 只有 @lobehub/ui 根入口（另有 /form、/pro-table），样式 API 与主题都在 lobe-ui 内部，主题变量前缀是 --lobe-；规则与 lint 的入口判断没有跟上
layer: lint
layer_reason: 导入来源与 !important 覆盖变量都能按源码机械判断：LOBE-ANTD-IMPORT 改为拦任何 antd / antd-style 导入，LOBE-FORM-ENTRY 只认 @lobehub/ui/form，LOBE-ANT-VAR-OVERRIDE 同时覆盖 --lobe-*
artifacts: LOBE-ANTD-IMPORT, LOBE-FORM-ENTRY, LOBE-ANT-VAR-OVERRIDE, scripts/lint-lobe.mjs, references/components.md, references/design.md
regression: tests/fixtures/bad.tsx
version: 5.3.0
```

## LRN-20261016-02・界面文案没有按产品类型分口吻，中文排版无人负责（5.4.0）

```learning
id: LRN-20261016-02
date: 2026-10-16
status: landed
symptom: 后台、开发者平台和 C 端聊天用同一套口吻改文案；中英文之间缺空格、中文里夹半角标点没人检查；文案只在 40 / 70 顺带处理
source: user-correction
scenario: product-polish
stage: 75-copy
occurrences: 1
previous_layer:
root_cause: W- 只规定文案要素，没有按产品类型区分语气、人称、术语与密度，也没有 zh-CN 排版规则与机械检查；把四套口吻塞进 40 又会每次整份加载
layer: structure
layer_reason: 新增 75-copy stage 与 tier profile（只加载选中的一份），由 pipeline.json、check-structure 的 refs-profile-owner 与 route-cases 锁住；排版中可正则判断的两条另落 lint（WARN）
artifacts: stages/75-copy.md, scripts/pipeline.json, scripts/refs.mjs, scripts/check-structure.mjs, references/copy-core.md, LOBE-CJK-LATIN-SPACE, LOBE-HALFWIDTH-PUNCT
regression: tests/route-cases.json, tests/fixtures/bad-copy.tsx
version: 5.4.0
```

## LRN-20261016-03・init 识别出 mobile，lint 与托管块仍按 Web 执行（5.5.0）

```learning
id: LRN-20261016-03
date: 2026-10-16
status: landed
symptom: React Native / Expo 项目跑完 05-init 后，lint 仍报 603 FAIL（cssVar、createStaticStyles、把 @lobehub/ui-rn 当成重写原子层）；托管块「冲突时以 skill 为准」让 product.md 的「不适用」失效；Round 2 分类要求整个 RN 组件库改用 @lobehub/ui
source: user-correction
scenario: bootstrap
stage: 05-init
occurrences: 1
previous_layer:
root_cause: 平台只写进 product.md 的文字，脚本与托管块都不读它；lint 规则没有平台作用域，项目层适用性也没有机读入口；优先级一句话把项目层的裁剪压回通用规则
layer: lint
layer_reason: 平台与适用性都能机械读取（product.md 的平台行 / 不适用行 / lint-off、package.json 依赖），由 scripts/platform.mjs 统一解析，lint 规则声明 platforms，托管块与 project-scan 按平台输出；RN fixture 项目锁住 0 web-only FAIL
artifacts: LOBE-RN-DOM-UI, scripts/platform.mjs, scripts/lint-lobe.mjs, scripts/bootstrap.mjs, scripts/project-scan.mjs, references/init.md
regression: tests/fixtures/bad-rn.tsx
version: 5.5.0
```

## LRN-20261019-01・RN 宿主里工具函数被当成 DOM 组件，托管块篇幅与语言不贴宿主（5.6.0）

```learning
id: LRN-20261019-01
date: 2026-10-19
status: landed
symptom: 5.5.0 在 RN 项目里把 @lobehub/ui/es 下的 Markdown 插件、hooks、颜色种子报成 LOBE-RN-DOM-UI（9 处）；托管块 88 行中文写进英文 AGENTS.md，每次会话都加载；SKILL.md 描述与 50-visual 仍把 @lobehub/ui / cssVar 写成通用做法；RN 上的图标按钮提示还提 aria-label
source: user-correction
scenario: bootstrap
stage: 05-init
occurrences: 1
previous_layer:
root_cause: LOBE-RN-DOM-UI 按导入来源判断而不是按导入的是不是组件；托管块只有一种完整中文写法；入口文档的 web 写法没有标平台作用域
layer: lint
layer_reason: 组件导入可按来源子路径 + PascalCase 名字机械判断，路径放行由 product.md 的 lint-allow 声明；托管块模式与语言写进块内模式行，由 bootstrap 测试锁住幂等与旧块迁移；措辞由测试断言
artifacts: LOBE-RN-DOM-UI, scripts/lint-lobe.mjs, scripts/platform.mjs, scripts/bootstrap.mjs, SKILL.md, stages/50-visual.md
regression: tests/fixtures/bad-rn.tsx
version: 5.6.0
```

## LRN-20261022-01・按环境配置的凭证平铺成一张表，看不出归属（5.7.0）

```learning
id: LRN-20261022-01
date: 2026-10-22
status: landed
symptom: 轮换 Vercel / QStash / Redis 这类按环境配置的 token 时，凭证页是一张平铺的表，env 只是其中一列，同名 token 一行一行排下来，看不出哪个 token 属于哪个环境
source: user-correction
scenario: operate-build
stage: 30-structure
occurrences: 1
previous_layer:
root_cause: 规则缺失：C-08 只管表格选型，P-05 只说按影响范围分组，没有「环境 / 作用域是顶层分组」的判据
layer: rule
layer_reason: 是否按环境分组、同名 key 是否在各环境下分别列出要读页面结构判断，无法用正则确定性识别；落 C-18 并在 30-structure 症状表登记
artifacts: references/components.md, C-18, stages/30-structure.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.7.0
```

## LRN-20261023-01・从现有页面和组件清单出发修补（5.8.0）

```learning
id: LRN-20261023-01
date: 2026-10-23
status: landed
symptom: 改界面时先在现有页面或组件清单上改几处，说不出用户要理解或决定什么
source: user-correction
scenario: product-polish
stage: 00-brief
occurrences: 1
previous_layer:
root_cause: 规则太模糊：M-01 没讲「问题 → 呈现 → 组件」的先后
layer: rule
layer_reason: 起点对不对要读方案判断；合并进 M-01 判据 3
artifacts: references/models.md, M-01
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.8.0
```

## LRN-20261023-02・示意图画整个应用、密度高（5.8.0）

```learning
id: LRN-20261023-02
date: 2026-10-23
status: landed
symptom: 给用户看的示意图画整个 app，信息密，设计理由靠猜
source: user-correction
scenario: product-polish
stage: 40-flow
occurrences: 1
previous_layer:
root_cause: 规则缺失：输出契约没讲讲方案用的示意图
layer: structure
layer_reason: 示意图是各 stage 都会交付的产物，放进 SKILL.md 输出契约，wording 测试锁住约定存在
artifacts: SKILL.md
regression: tests/run.mjs wording: SKILL.md 输出契约有示意图约定
version: 5.8.0
```

## LRN-20261023-03・设置页用 badge 和额外按钮复述状态（5.8.0）

```learning
id: LRN-20261023-03
date: 2026-10-23
status: landed
symptom: 设置项旁挂复述值的 badge、另加开关或恢复按钮；按默认值而非功能分组；布局和其他设置页不一致
source: user-correction
scenario: product-polish
stage: 30-structure
occurrences: 1
previous_layer:
root_cause: 规则缺失：C-17 只讲就地编辑和回显
layer: rule
layer_reason: 是否复述状态要读结构判断；合并进 C-17
artifacts: references/components.md, C-17
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.8.0
```

## LRN-20261023-04・滚动边缘的模糊吃进正文；移动端被实底栏框住（5.8.0）

```learning
id: LRN-20261023-04
date: 2026-10-23
status: landed
symptom: 模糊带压进正文、用黑色或硬切遮罩、半透明盖在文字上；移动端上下两条实底栏占掉屏幕
source: user-correction
scenario: product-polish
stage: 30-structure
occurrences: 1
previous_layer:
root_cause: 规则缺失：没有滚动边缘与移动端悬浮框架的判据
layer: rule
layer_reason: 要看渲染与结构判断；落 C-19（web 用 ProgressiveBlur）与 C-20（仅 mobile）
artifacts: references/components.md, C-19, C-20, C-02, stages/30-structure.md
regression: tests/run.mjs wording: C-19 / C-20
version: 5.8.0
```

## LRN-20261024-01・记录列表用 div 网格手拼（5.9.0）

```learning
id: LRN-20261024-01
date: 2026-10-24
status: landed
symptom: 内容后台重做时，博文、用户等记录列表是 div 网格手拼的表头和行，没有分页、刷新、列宽和批量选择的统一行为，用户问「为啥不用 ProTable」
source: user-correction
scenario: product-polish
stage: 30-structure
occurrences: 2
previous_layer: rule
root_cause: C-08 已写「请求驱动的列表用 ProTable」，但只在 30 选型时靠自觉对照；重做时为了「自定义行样式」绕开了它，没有任何检查报出来
layer: lint
layer_reason: 手拼表格必有表头，role="columnheader" / "rowheader" 能直接识别（只认表头，主从页列表栏的 grid / row 不算）；规则层已经被绕过一次，按 L-01 升到 lint
artifacts: LOBE-HANDROLLED-TABLE, C-08, references/components.md, stages/30-structure.md
regression: tests/fixtures/bad.tsx:38
version: 5.9.0
```

## LRN-20261024-02・后台刷新给表格盖遮罩（5.9.0）

```learning
id: LRN-20261024-02
date: 2026-10-24
status: landed
symptom: 列表每隔一会儿整块变暗一下：轮询、窗口聚焦和写操作后的重取都触发了表格的 loading 遮罩
source: system-scan
scenario: product-polish
stage: 70-detail
occurrences: 1
root_cause: K-05 只写了「整块骨架只给第一次加载」，没写遮罩该在什么时候出现；常见写法 loading={isFetching && !isLoading} 排除了首屏，却把所有后台刷新都算进去了，同一写法在 5 个列表页出现
layer: lint
layer_reason: 写法固定（loading 绑 isFetching 并用 && ! 排除首屏，且没有 isPlaceholderData），单行正则可以识别；只查非按钮组件，Button / ActionIcon 上刷新按钮自己的 loading 不报
artifacts: LOBE-REFETCH-OVERLAY, K-05, references/craft.md, stages/70-detail.md
regression: tests/fixtures/bad.tsx:40
version: 5.9.0
```

## LRN-20261024-03・双层留白让滚动条内缩（5.9.0）

```learning
id: LRN-20261024-03
date: 2026-10-24
status: landed
symptom: 控制台每个页面的滚动条离窗口右边缘缩进一截，内容两侧留白翻倍，用户指出「右侧容器内有一层没必要的 padding，所有页面都有」
source: user-correction
scenario: product-polish
stage: 30-structure
occurrences: 1
root_cause: 外壳内容区自带内边距，页面组件又自己加了一层；内边距写在滚动容器的父级上，滚动条被夹在里面。K-10 只覆盖了定高 flex 的压缩，没写留白该由哪一层负责
layer: rule
layer_reason: 是否双层留白取决于外壳和页面组件的组合，要看渲染结果（滚动条位置、父级 padding 计算值），单文件正则看不出来；判据是数值，写进 K-10 并待浏览器检查脚本
artifacts: references/craft.md, K-10, stages/30-structure.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.9.0
```

## LRN-20261024-04・列表工具栏换行、单元格铺标签、同一标题重复 N 行（5.9.0）

```learning
id: LRN-20261024-04
date: 2026-10-24
status: landed
symptom: 覆盖矩阵的语言列在一格里铺了 17 个标签，行高被撑成几倍；筛选下拉独占一行把表格往下推；一篇文章的 16 种译文平铺成 16 行同一标题；窄列的表头被挤成竖排
source: user-correction
scenario: product-polish
stage: 40-flow
occurrences: 1
root_cause: P-02 只写了列优先级和状态，没有写单元格里集合怎么汇总、同一对象的多行怎么分组、工具栏在一行里怎么分配宽度
layer: rule
layer_reason: 「集合超过 3 项」「同一对象多行」要结合数据形状和渲染结果判断，代码里是 map 出来的，正则不能确定性识别；落 P-02 的工具栏 / 单元格 / 分组三行，并在 40-flow 症状表登记
artifacts: references/admin-archetypes.md, P-02, stages/40-flow.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.9.0
```

## LRN-20261024-05・委托产出的页面没打开看就放行（5.9.0）

```learning
id: LRN-20261024-05
date: 2026-10-24
status: landed
symptom: 并行子代理改完的 AI 概览和任务页，类型检查和单测都过了，交付后用户一眼看到标签墙、工具栏换行和竖排表头：「这就是你设计的页面？」
source: user-correction
scenario: product-polish
stage: 80-review
occurrences: 1
root_cause: 80 的证据要求只写了「明暗各一张截图」，没有要求覆盖每个改动路由；委托出去的页面以对方的完成自述代替了界面证据
layer: structure
layer_reason: 能让漏项不可能发生：80 的输出模板必须逐路由列「截图 | 证据缺失」并点名委托产出的页面，check-structure 校验模板里有这一行；是否真的截了图仍要人核对
artifacts: stages/80-review.md, references/evaluator.md, scripts/check-structure.mjs
regression: scripts/check-structure.mjs review-coverage
version: 5.9.0
```

## LRN-20261024-06・设置页一功能一卡、主从页空两栏（5.9.0）

```learning
id: LRN-20261024-06
date: 2026-10-24
status: landed
symptom: AI 设置里每个功能一张卡、卡里第一行是开关，关闭的功能也铺满配置项；每个字段下一行「恢复默认」文字链接；Webhook 一条都没有时画出空列表和空详情两栏
source: review
scenario: product-polish
stage: 40-flow
occurrences: 1
root_cause: P-05 只区分了开关和保存表单，没写功能开关放在哪、关闭时配置项是否出现；P-03 没写主从两栏在零记录时的画面
layer: rule
layer_reason: 是否属于「一个功能一个开关」、是否零记录，要读页面结构和数据状态判断，正则不能确定性识别；落 P-05「功能开关」与 P-03「主从两栏」；恢复默认交互与 C-17 对齐
artifacts: references/admin-archetypes.md, P-03, P-05, stages/40-flow.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.9.0
```

## LRN-20261024-07・未配置被写成「已齐」，指标标签缺对象（5.9.0）

```learning
id: LRN-20261024-07
date: 2026-10-24
status: landed
symptom: 没有配置任何目标语言时，覆盖矩阵显示「已齐」「0 缺口」；指标标签只有「缺口」，仪表盘计数只有一个「72」
source: review
scenario: product-polish
stage: 75-copy
occurrences: 1
root_cause: T-31 只规定了状态词的词形，没有要求状态词区分「未配置 / 已完成 / 待生成」三种下一步不同的情况，也没要求计数带对象
layer: rule
layer_reason: 「是否未配置」取决于数据语义，文案字符串本身无法判断；落 T-31 并在 75-copy 症状表登记
artifacts: references/copy-admin.md, T-31, stages/75-copy.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 5.9.0
```

## LRN-20261024-08・业务描述里的「停用」关掉了原型规则（5.9.0）

```learning
id: LRN-20261024-08
date: 2026-10-24
status: landed
symptom: lint 报告头显示「项目层不适用：P-02, P-05」，而这两个原型恰是项目要强调的；起因是页面地图里一行写着「邀请或停用账号」
source: system-scan
scenario: -
stage: 05-init
occurrences: 1
root_cause: 适用性解析把整行里出现的「停用」「关闭」都当成不适用标记，后台产品的页面地图和对象表里这两个词是常见业务动作
layer: structure
layer_reason: 解析规则写进 platform.mjs：表格行必须有一格整格是标记，散文行只认「不适用 / N/A」，误关不会再发生；tests/run.mjs 用业务行做回归
artifacts: scripts/platform.mjs, tests/run.mjs
regression: tests/run.mjs platform: 业务描述里的「停用」不关规则
version: 5.9.0
```

## LRN-20261203-01・宿主项目的规则文件无法回流（6.4.0）

```learning
id: LRN-20261203-01
date: 2026-12-03
status: landed
symptom: 宿主项目按指南把纠正写进 .agents/ux/lobe-design-rules.md，跑 upstream.mjs 永远是 0 条候选；只纠正过一次、但去掉项目名仍成立的规则也被 occurrences ≥ 2 挡下
source: review
scenario: -
stage: 05-init
occurrences: 1
root_cause: I-03 与托管块让宿主项目只写散文式的项目规则、不写 LOG，upstream.mjs 却只解析 learning 块；项目规则没有可机械读取的通用性与层级字段，复发次数也不是它的通用性证据
layer: structure
layer_reason: 让规则文件可以被机械筛选：字段约定写进 I-03 与托管块模板，upstream.mjs 自动识别格式并按 Scope / Layer / Source 判定，tests/run.mjs 用规则文件样例锁住每条判据；Scope 本身仍是记录者的判断，脚本只核对它写了 generic
artifacts: scripts/upstream.mjs, scripts/bootstrap.mjs, references/init.md, CONTRIBUTING.md, learnings/README.md, SKILL.md, tests/fixtures/project-rules.md, tests/run.mjs
regression: tests/run.mjs upstream rules: Scope generic + Layer rule 放行（不看 occurrences）
version: 6.4.0
```

## LRN-20261222-01・原生 mobile 项目被当成 React Native（6.5.0）

```learning
id: LRN-20261222-01
date: 2026-12-22
status: landed
symptom: UIKit + Compose 的原生 App 接入后，托管块写「平台：mobile（React Native）」，要求用 @lobehub/ui-rn、useTheme() 并按 RN 规则跑 lint-lobe.mjs，宿主只能在块外再写一段「这几条不适用」
source: user-correction
scenario: -
stage: 05-init
occurrences: 1
root_cause: platform.mjs 与 bootstrap.mjs 只有 web / desktop / mobile 三值，mobile 的唯一模板是 RN；原生工程没有 JS 依赖信号，也没有地方声明「原生」
layer: structure
layer_reason: 平台判定与托管块模板都是脚本：platform.mjs 读「平台：」行的原生声明和 Xcode / Gradle 工程标记，bootstrap.mjs 按 native 选模板，tests/run.mjs 用原生工程样例锁住判定与三种托管块
artifacts: scripts/platform.mjs, scripts/bootstrap.mjs, scripts/project-scan.mjs, references/init.md, stages/05-init.md, SKILL.md, tests/run.mjs
regression: tests/run.mjs native: 无 JS 平台依赖 + 原生工程 → mobile 且 native
version: 6.5.0
```

## LRN-20261222-02・触屏与窄屏的交互判据（6.6.0）

```learning
id: LRN-20261222-02
date: 2026-12-22
status: landed
symptom: 手机上靠悬停出现的浮层点不出来，点过的行一直高亮；下拉和列筛选在行中间弹浮层挡住内容；数据表被改成卡片
source: user-correction
scenario: product-polish
stage: 70-detail
occurrences: 1
root_cause: web 规则默认有鼠标，响应式只检查了横向溢出和安全区，没有触屏交互和窄屏控件呈现的判据
layer: rule
layer_reason: 需要在触屏模拟下看渲染和交互，正则只能抓到 `:hover` 写法、判断不了有没有替代入口，落编号规则并登记到所属 stage 的症状表
artifacts: X-6.6, X-6.7, X-6.8, X-6.9, C-21, C-22, references/detail-checklist.md, references/components.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 6.6.0
```

## LRN-20261222-03・分布图默认单色相（6.6.0）

```learning
id: LRN-20261222-03
date: 2026-12-22
status: landed
symptom: 分布条每个类别一个色相「颜色太花」；平行坐标线叠在一起看不出分布；卡片换主色后底色和柱状图还是旧色调
source: user-correction
scenario: product-polish
stage: 50-visual
occurrences: 1
root_cause: K-08 只规定了图表语义色，没规定分布类图表默认单色相、强调色只给有语义的元素
layer: rule
layer_reason: 颜色是否承担语义要读业务含义，色值本身无法判定，落编号规则并登记到所属 stage 的症状表
artifacts: K-12, K-13, A-10, references/craft.md, references/aesthetics.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 6.6.0
```

## LRN-20261222-04・检查器、行菜单与计数选项（6.6.0）

```learning
id: LRN-20261222-04
date: 2026-12-22
status: landed
symptom: 详情用内嵌卡片 / 抽屉、不能上下键切换和拖宽；「…」菜单顺序乱且没有图标；选项写成「名称（4）」；次要入口用 primary
source: user-correction
scenario: product-polish
stage: 30-structure
occurrences: 1
root_cause: components.md 只有选型表，没有检查器、行菜单、计数选项这几种组合件的约定
layer: rule
layer_reason: 组合件的结构和顺序要读组件树和菜单配置，lint 无法确定性判断，落编号规则并登记到所属 stage 的症状表
artifacts: C-23, C-24, C-25, C-26, references/components.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 6.6.0
```

## LRN-20261222-05・中性提示色、版心与吸顶（6.6.0）

```learning
id: LRN-20261222-05
date: 2026-12-22
status: landed
symptom: 非告警提示用蓝色、草稿是彩色 tag；限了最大宽度却整列靠左；吸顶表头和顶栏之间漏缝；下拉和菜单只有文字
source: user-correction
scenario: product-polish
stage: 50-visual
occurrences: 1
root_cause: D-03 管状态色派生，没规定次要信息用中性色；K-10 只管留白层级，没管版心居中和吸顶对齐
layer: rule
layer_reason: `max-width` 缺 `margin-inline` 可以做 lint 候选，但要先在真实代码上验证误报，本次先落 rule，落编号规则并登记到所属 stage 的症状表
artifacts: K-14, K-15, K-16, references/craft.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 6.6.0
```

## LRN-20261222-06・Agent 产品的空态与默认不打扰（6.6.0）

```learning
id: LRN-20261222-06
date: 2026-12-22
status: landed
symptom: Agent 操作型产品的空态罗列数据类别；没有筛选也挂「分析全部」提示，全部导入都显示「覆盖 0%」；授权成功页刷新回到旧表单
source: user-correction
scenario: product-polish
stage: 40-flow
occurrences: 1
root_cause: W-04 只规定空态要素，没覆盖由 Agent 写入的产品形态和「偏离默认才提示」的判据
layer: rule
layer_reason: 是否偏离默认、是否该交给 Agent 取决于产品语义，落编号规则并登记到所属 stage 的症状表
artifacts: W-08, W-09, W-10, references/flow-patterns.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 6.6.0
```

## LRN-20261222-07・命名与说明语气（6.6.0）

```learning
id: LRN-20261222-07
date: 2026-12-22
status: landed
symptom: 名称里写条数、标题显示内部 ID、写「中文名」；读图说明口语化，成功页文案口语、玩梗
source: user-correction
scenario: product-polish
stage: 75-copy
occurrences: 1
root_cause: T-05 管术语原样，没有覆盖对象命名、ID 外露和鼓励文案的语气
layer: rule
layer_reason: 是否会过时、是否口语需要读语义，落编号规则并登记到所属 stage 的症状表
artifacts: T-50, T-51, references/copy-core.md
regression: scripts/check-structure.mjs no-dangling-ids
version: 6.6.0
```

## LRN-20261224-01・列表里的对象显示成 ID（6.7.0）

```learning
id: LRN-20261224-01
date: 2026-12-24
status: landed
symptom: 运行明细的助手列一屏 10 行里 4 行显示 agt_… 而不是名称和头像；全量扫描发现 19 个文件有同样的「没标题就显示 ID」
source: user-correction
scenario: operate-build
stage: 30-structure
occurrences: 2
previous_layer: rule
root_cause: T-50 已规定不露内部 ID，但落在 75-copy，做结构时读不到；P-02 的身份列还写着要带 ID；没有机械检查，每页各写一次退回逻辑
layer: lint
layer_reason: 「名称为空时退回 ID」有固定写法，正则能认；四种无名称情况和重名的处理要读语义，写进 C-27
artifacts: LOBE-RAW-ID-FALLBACK, C-27, references/components.md, references/admin-archetypes.md, references/copy-core.md, stages/30-structure.md
regression: tests/fixtures/bad.tsx:40
version: 6.7.0
```

## LRN-20261224-02・从没查过名称的列直接打印 ID（6.8.0）

```learning
id: LRN-20261224-02
date: 2026-12-24
status: landed
symptom: 网关连接、任务、系统 Bot 报错等十几张表直接显示 user_…，6.7.0 的 lint 一条没报；改成名称后表头还写着「用户 ID」
source: user-correction
scenario: operate-build
stage: 30-structure
occurrences: 1
previous_layer:
root_cause: 和 LRN-20261224-01 同源、写法不同：LOBE-RAW-ID-FALLBACK 只认「名称为空时退回」，没覆盖 JSX 直接打印 ID 和没有 render 的 ID 列；C-27 没写表头、占位名和没有注册记录的 ID
layer: lint
layer_reason: 直接打印和无 render 列都有固定写法，正则能认；占位名和系统账号要读语义，写进 C-27
artifacts: LOBE-RAW-ID-PRINTED, LOBE-RAW-ID-FALLBACK, C-27, references/components.md, stages/30-structure.md
regression: tests/fixtures/bad.tsx:42
version: 6.8.0
```

## LRN-20261230-01・用户在频道里逐条提过的界面细节没有进规则（6.9.0）

```learning
id: LRN-20261230-01
date: 2026-12-30
status: landed
symptom: 用户两个月里在 Cloud 频道对 Agent 反复说「没对齐」「不要加 border」「in use 换成绿点」「圈圈 loading 全都改掉」「这个 UI 太丑了，用 lobe-design」，同类问题在不同页面一再出现
source: user-correction
scenario: product-polish
stage: 50-visual
occurrences: 1
previous_layer:
root_cause: 这些反馈只停留在单次派活的对话里，skill 里没有对应的具体做法；已有规则偏通用判据，没有「正常状态不打标」「一排最多 4」「全站不用转圈 loading」这类可直接照做的条目
layer: rule
layer_reason: 多数要看截图和上下文判断（对齐、该放哪、是不是噪音），写成带原话的编号规则并进 50 / 40 / 70 的白名单；转圈 loading、border 这类等出现第二次再升 lint
artifacts: K-17, K-18, K-19, K-20, K-21, K-22, K-23, K-24, K-25, K-26, references/feedback-ui.md, scripts/pipeline.json, stages/50-visual.md, stages/40-flow.md, stages/70-detail.md
regression: scripts/check-structure.mjs isolation:50-visual
version: 6.9.0
```

## LRN-20261230-02・Lobot 频道里逐条提过的 IM 界面细节没有进规则（6.9.0）

```learning
id: LRN-20261230-02
date: 2026-12-30
status: landed
symptom: 用户在 Lobot 频道对 Agent 反复说「参考微信」「照 discord」「AI tag 太丑」「ack 不要发通知」「审批卡片太难看」「这个线没有贯通」，同一类问题在桌面端和移动端各出现一遍
source: user-correction
scenario: product-polish
stage: 50-visual
occurrences: 1
previous_layer:
root_cause: skill 没有 IM 产品的具体做法（会话列表、消息合并、卡片、名片、移动端手势），通用规则答不出「该照微信还是照原生」
layer: rule
layer_reason: 都要看截图和场景判断，写成带原话的编号规则并进 50 / 40 白名单；ack 通知、AI 标识这类可机械识别的等复发再升 lint
artifacts: K-27, K-28, K-29, K-30, K-31, K-32, K-33, K-34, K-35, K-36, references/feedback-product.md, scripts/pipeline.json, stages/50-visual.md, stages/40-flow.md
regression: scripts/check-structure.mjs isolation:40-flow
version: 6.9.0
```

## LRN-20261230-03・Lobot 频道只收了界面，漏了产品体验（6.10.0）

```learning
id: LRN-20261230-03
date: 2026-12-30
status: landed
symptom: 6.9.0 只把 Lobot 频道里的 IM 界面细节写进规则，用户指出「不仅仅是 IM，应该是所有的产品体验方面的都有」：引导、弹窗与汇报频率、长任务过程感、失败恢复、权限默认值、Agent 代发这些反馈都漏了
source: user-correction
scenario: product-polish
stage: 40-flow
occurrences: 1
previous_layer:
root_cause: 筛反馈时按「界面长什么样」取舍，把流程、通知、权限、Agent 行为类的体验反馈当成非设计问题跳过
layer: rule
layer_reason: 都要结合场景判断，写成带原话的编号规则并进 40-flow 白名单
artifacts: K-37, K-38, K-39, K-40, K-41, K-42, K-43, references/feedback-product.md, references/feedback-im.md, scripts/pipeline.json, stages/40-flow.md
regression: scripts/check-structure.mjs isolation:40-flow
version: 6.10.0
```

## LRN-20261230-04・通用做法只摘了 15 条，Sheafing 没扫（6.11.0）

```learning
id: LRN-20261230-04
date: 2026-12-30
status: landed
symptom: K-43 只有 15 条一句话摘要；用户说「cloud 和 lobot，还有 sheafing 这里有这么多消息，才这么点」，Sheafing 频道也没有扫过
source: user-correction
scenario: product-polish
stage: 50-visual
occurrences: 1
previous_layer:
root_cause: 把通用做法当成目录来写，只列标题不列证据；扫频道时只扫了已经被拉进的两个，没有确认用户所有在用的频道
layer: rule
layer_reason: K-43 改成按七组组织、每条带频道 + 日期 + 原话；新频道单独成组（K-44），不并进摘要。格式暂无脚本校验
artifacts: K-43, K-44, references/feedback-product.md, scripts/pipeline.json, stages/50-visual.md, stages/40-flow.md
regression: scripts/check-structure.mjs isolation:50-visual
version: 6.11.0
```
