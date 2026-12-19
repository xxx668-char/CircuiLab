# CircuiLab Agent 架构调研

## 研究范围

本文以 CircuiLab 的 `c347f24` 为对照，讨论 2026 年 3 月 31 日 Claude Code 构建产物误发布后公开的架构分析。外部描述以对 `v2.1.88` 的社区文章及论文预印本为主，部分机制受版本、运行模式及功能开关影响。本次仅阅公开分析和独立项目的公开说明，未获取原始源码、source map、泄露镜像或原始提示词。文中改法是基于 CircuiLab 的建议，耗时为估算。 [事件报道及 Anthropic 回应](https://www.axios.com/2026/03/31/anthropic-leaked-source-code-ai) · [Liu 等人的架构预印本](https://arxiv.org/abs/2604.14228) · [Victor Dibia 的社区分析](https://newsletter.victordibia.com/p/inside-claude-code)

独立实现只用于交叉理解。Raschka 的 Mini Coding Agent 公开说明展示了轻量的工具与上下文管理。Liu 等人将 Claw Code 列为独立 Rust 重写，当前项目自述为展示用。本文仅参考其 README 和上述研究归类，未审计净室过程、实现相似度或授权，也无引入依赖的计划。 [Raschka 的说明](https://magazine.sebastianraschka.com/p/components-of-a-coding-agent) · [Mini Coding Agent README](https://github.com/rasbt/mini-coding-agent) · [论文附录 Community Reimplementations](https://arxiv.org/html/2604.14228v2) · [Claw Code README](https://github.com/ultraworkers/claw-code)

## 1. 工具注册、权限与危险操作审批

- **Claude Code 怎么做。** 内置与 MCP 工具汇入统一工具池，按运行模式和拒绝规则过滤，再去重。执行阶段对具体调用重新判定，结合前置检查、规则和用户确认处理。论文也描述了受模式与功能开关控制的自动判定。CircuiLab 最值得借鉴的是把“模型能看到的工具”和“这次请求能否执行”分别校验。 [Liu 等，§5 授权](https://arxiv.org/html/2604.14228v2#S5) · [§6 工具池与扩展](https://arxiv.org/html/2604.14228v2#S6)
- **CircuiLab 怎么做。** `pcb_inspect`、`pcb_verify` 可在只读模式使用，`pcb_apply_plan`、`pcb_rollback` 只在编辑模式开放。模型拿分页摘要和任务内引用。调用仍要检查作用域、参数与当前快照。修改在隔离副本上执行，通过三重门禁后才接纳候选。失败返回空提交差异。调度器另有可选的任务级审批，Harness 仅注册 `pcb_run_task`，服务端只接受 inspect 和 verify。 [工具注册与执行](../core/agent/pcb-tools.js) · [作用域检查](../core/agent/pcb-repairs.js) · [任务审批入口](../core/runtime/task-scheduler.js) · [Harness 后端](../server/pcb-harness.js)
- **差距。** 工具可见性和实际调用校验已有基础。现有任务级确认针对正在等待的任务，尚无绑定工程、精确范围、输入板哈希与规范化计划摘要的一次性确认。后续重新规划产生的新批次和此前看过的批次可以内容不同。工具的权限和参数规则目前分布在工具名单、模型说明和参数校验中。 [模型工具定义](../core/agent/react-loop.js) · [工具派发](../core/agent/pcb-tools.js) · [审批处理](../core/runtime/task-scheduler.js)
- **建议改法。** 维持四工具。后端把操作分为允许的只读、已授权作用域内的隔离写入、需要单次确认的高影响改动，例如扩大编辑范围或显式编辑电源、时钟、差分网。现有的工程越界禁止始终生效。审批时展示网络、目标、操作、预计影响范围，并将确认绑定到工程、基准哈希、范围、计划摘要和有效期，再在项目锁内核对并消耗该确认。任何变化都应重新评估，确认后仍须满足现有门禁。首周先覆盖一类高影响动作和已开启确认的编辑任务，在现有审批卡上复用交互。 [逐次调用判定](https://arxiv.org/html/2604.14228v2#S5) · [现有计划哈希](../core/agent/contracts.js) · [现有门禁](../core/agent/pcb-gate.js)

## 2. 上下文压缩与状态保留

- **Claude Code 怎么做。** 公开分析描述了分级压缩。先限制单次工具结果并用引用替换过大的正文，再裁剪较早或失效的结果，在上下文仍紧张时才做语义摘要。投影和压缩边界可让模型看到更短的历史，同时保留用于恢复的记录。分析中也标明了受开关控制的阶段。 [Liu 等，§4 执行前的上下文处理](https://arxiv.org/html/2604.14228v2#S4) · [§7 压缩与记忆](https://arxiv.org/html/2604.14228v2#S7) · [Raschka 的轻量实现说明](https://magazine.sebastianraschka.com/p/components-of-a-coding-agent)
- **CircuiLab 怎么做。** 门禁最多返回前 10 条结构化违规和总数，发现项有 `code`、`severity`、`target`、`actual`、`required`、`hint`。每轮模型输入另限最近两条工具观察、请求及附件摘要。`pcb_inspect` 每页最多 24 个目标。运行时持有当前候选与最近门禁，用于约束结果和交付。 [门禁结果构造](../core/agent/contracts.js) · [门禁数据来源](../core/agent/pcb-gate.js) · [分页和快照](../core/agent/pcb-tools.js) · [模型输入构造](../core/agent/react-loop.js)
- **差距。** “单份报告前 10 条”控制回包，“最近两条”控制上下文长度，两者都按现有顺序裁剪。连续 inspect、分页或验证后，较早的阻断原因、已试计划与失败次数可能离开模型输入。快照仍受后端校验，但模型会更难判断该如何继续或为何应停止。 [近两次观察](../core/agent/react-loop.js) · [任务内快照和尝试次数](../core/agent/pcb-tools.js)
- **已落地。** 模型输入先放后端任务摘要。摘要保留板层、尺寸、关键网络、当前快照、最近通过门禁的快照、阻断项和按次列出的计划结果。阻断项按 `code + target` 去重，对最近一次计划涉及的目标优先展示。“阻断总数”是已知的去重阻断项，“上游发现数”来自门禁原始计数，可能含提示项。每份摘要最多 4 KiB，PCB Agent 自组装输入最多 12 KiB。空间不足时先缩减附加内容，保留快照、预算和阻断统计。 `pcb.gate.v1` 仍最多返回十条。 [任务摘要实现](../core/agent/task-summary.js) · [快照与计划记录](../core/agent/pcb-tools.js) · [CircuiLab v1 契约](PCB_AGENT_CONTRACT.md)
- **画板失败续聊。** 嘉立创自动布局布线失败时，报告记录后端摘要。用户在同一工程的下一修订继续设计时，模型收到上次已用预算与本次预算两个独立字段。PA8 复现得到 `ROUTING_SEARCH_LIMIT`，从 `J4.2` 到 `U1.29`，上次 4/4 次尝试，剩余 0。前三次排针摆放失败保留在计划历史中，未验证草稿没有通过门禁的快照。 [失败报告](../core/eda/auto-board/index.js) · [续聊入口](../server/engineering.js) · [相关回归](../test/pcb-agent-contract.test.js)

## 3. 子 Agent 拆解、并行与结果汇总

- **Claude Code 怎么做。** 主代理可以用一个元工具把自包含任务交给探索、规划或通用角色。子代理有独立上下文和按角色过滤的工具，按场景同步或后台运行。需要隔离文件操作时可用单独 worktree。主代理通常收到结论，完整过程另存为子会话。 [Liu 等，§8 委派、隔离和子会话](https://arxiv.org/html/2604.14228v2#S8) · [Dibia 的子代理成本分析](https://newsletter.victordibia.com/p/inside-claude-code)
- **CircuiLab 怎么做。** 桌面调度器支持跨工程并行，默认执行并发 4，原生 EDA 并发 1。同一服务进程拒绝同一工程的并发任务。局部改板是单链路，首个 apply 后最多三轮局部修复，整段最多八轮模型工具循环，新板生成另有确定性的布局和布线重试。模型分工与故障切换已有入口，同一修复任务的并行子代理及结果合并尚未实现。 [并发与工程互斥](../core/runtime/task-scheduler.js) · [局部改板循环](../core/agent/react-loop.js) · [三轮预算](../core/agent/pcb-repairs.js) · [从零自动布局布线](../core/eda/auto-board/index.js)
- **差距。** 已有多个任务和多模型角色，缺少同一基准板上的只读任务拆分，以及对子结果过期、冲突、重复和落盘权限的统一收口。把同一 PCB 的写入并行化也会遇到共享焊盘、铜区与网络耦合，嘉立创原生检查仍受并发锁限制。 [工程互斥与 EDA 锁](../core/runtime/task-scheduler.js) · [作用域与铜箔变更检查](../core/agent/pcb-repairs.js) · [已验证候选接纳条件](../core/agent/pcb-tools.js)
- **建议改法。** 在确定性摘要稳定后，做最多两个只读工作的试点。一项核对电气与引脚证据，一项归纳布局或拥堵，并分别绑定同一基准哈希。每项只交回发现码、目标、证据引用与优先级。父任务丢弃过期结果、合并重复项，对冲突发现保留证据，由现有单写者生成一批计划并走门禁。无改善、任务过小或子任务超时则沿用单链路。新增子任务预算独立于三轮修复预算。 [角色隔离与摘要回传](https://arxiv.org/html/2604.14228v2#S8) · [现有执行与发布边界](../core/agent/pcb-tools.js)

## 4. 会话持久化、续跑与回滚

- **Claude Code 怎么做。** 公开论文描述了项目级、以追加为主的会话记录。消息、工具结果与压缩边界用于续接上下文，子代理有自己的记录。会话级授权在恢复时从当前规则重建。文件回退使用独立的文件历史，属于与会话恢复不同的机制。 [Liu 等，§9 会话持久化和恢复](https://arxiv.org/html/2604.14228v2#S9)
- **CircuiLab 怎么做。** 调度器保存脱敏对话、任务记录、`trace.json` 和修订报告。进程内的暂停可以从当前检查点继续，有补充说明时可保留草稿后重规划。进程重启后，符合条件的任务通过恢复卡取回需求再提交。任务内 rollback 只切换内存中的已知快照引用。工作台历史回滚从目标修订复制并创建新修订，保留哈希和检查证据。 [任务归档、暂停和恢复卡](../core/runtime/task-scheduler.js) · [恢复卡界面](../web/js/app.js) · [任务内快照](../core/agent/pcb-tools.js) · [工作台历史回滚](../server/index.js)
- **差距。** 历史记录和板文件快照能供回看，但步骤进度、待执行阶段与校验过的中间产物还没有形成可恢复的持久化记录。任务内的不透明引用和剩余修复预算存在内存中，重启后加载的是任务摘要而非仍可执行的调用。重新提交可能重复模型和嘉立创工作。 [调度器启动与恢复逻辑](../core/runtime/task-scheduler.js) · [修订列表对未完成产物的过滤](../core/eda/revision-diff.js) · [任务内状态](../core/agent/pcb-tools.js)
- **建议改法。** 首周只支持嘉立创设计任务的一个稳定检查点，即原理图导入并回读完成后，显式选择“继续布局布线”。原子写入小型清单，记录版本、工程和上次任务标识、阶段、已校验文件的相对引用与哈希、板层约束、剩余预算和前一次失败码。重启后默认只展示检查点，经用户触发后检查工作区、文件哈希、格式版本与 EDA 可用性，再创建新任务续跑。审批按当前策略重建，旧临时引用重新签发。损坏、过期或与当前项目不符时回落到现有恢复卡。已通过的快照仍由板图门禁与发布流程判断。 [分离会话恢复和文件回退的设计](https://arxiv.org/html/2604.14228v2#S9) · [可复用的转板检查点](../core/eda/auto-board/index.js) · [隔离和原子写入](../core/runtime/project-store.js)

## 按性价比排序的改进清单

以下按能减少的重复工作、对工程安全的收益和实现成本排序。第 1 项已完成。其余项目仍处于规划阶段，第 2、3 项合计预计 3–3.5 个工程日。

| 排名 | 改进与成本 | 验收标准 |
| --- | --- | --- |
| 1 | **确定性任务摘要，已完成。** 在现有模型输入前组装，复用门禁数据和已有计划哈希。 | 混合夹具覆盖 12 条不同阻断项与 4 次观察。两次无关查询后仍保留当前快照、PA8 阻断项、总数及预算。模型门禁仍至多 10 条。 [回归用例](../test/pcb-agent-contract.test.js) [压缩思路](https://arxiv.org/html/2604.14228v2#S7) · [现有入口](../core/agent/react-loop.js) |
| 2 | **原理图转板后的手动续跑，2 日。** 首周覆盖一个阶段，重用现有恢复卡与检查点。 | 用进程重启测试证明，受控续跑可从同一原理图哈希开始且省去一次模型规划。损坏文件、冲突修订或缺失证据均回落，应用启动时不自行续跑，未通过门禁的 PCB 仍不可交付。 [持久化设计](https://arxiv.org/html/2604.14228v2#S9) · [转板入口](../core/eda/auto-board/index.js) |
| 3 | **单批计划的审批绑定，1–1.5 日。** 首周在已有确认流程覆盖一类高影响编辑动作。 | 通过相同计划的正常、过期、重复确认，以及板哈希或作用域改变的测试。并发重复提交最多执行一次。门禁与回滚回归全绿。 [逐次授权设计](https://arxiv.org/html/2604.14228v2#S5) · [审批入口](../core/runtime/task-scheduler.js) · [计划摘要](../core/agent/contracts.js) |
| 4 | **只读双角色试点，后续迭代。** 同基准哈希并行收集电气与布局发现，仍由现有串行写入流程应用。 | 与单链路在现有三块基准板上对照，记录发现覆盖率、耗时、模型调用及费用。若未增加经验证的发现或明显增耗，则保持单链路。 [子代理设计](https://arxiv.org/html/2604.14228v2#S8) · [并发入口](../core/runtime/task-scheduler.js) |
| 5 | **分阶段会话日志，后续迭代。** 优先补失败摘要、审批状态和检查点记录。使用不同记录表示对话恢复与板图恢复。 | 回放可重建关键状态，重复事件不重复执行，最后一条截断时保留上一个完整检查点。日志和模型输入继续保持脱敏。 [会话与文件历史](https://arxiv.org/html/2604.14228v2#S9) · [当前项目记录](../core/runtime/project-store.js) |

第 1 项复跑了 USB-C 电源、STM32 最小系统与 TLV9001 运放采集三个基准，ERC 错误、嘉立创原生 DRC、未连通网络和飞线均为 0。后续仍以这些板回归续跑、审批和回滚。模型继续提供规格和修复意图，CircuiLab 后端继续负责几何、锁、门禁与交付。 [现有验收入口](PCB_AGENT_CONTRACT.md)
