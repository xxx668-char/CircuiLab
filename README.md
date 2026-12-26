# CircuiLab

> **整车集成开发版** · 在首页进入循光工坊，或从已有 PCB 核对光电接口。首次启动前依次运行 `npm ci`、`npm ci --prefix engines/xunguang --ignore-scripts`、`npm start`。机械建模和固件仿真另有[本地工具要求](engines/xunguang/README.md)。板级检查、仿真与实车测试分别记录。[五路光电循迹车的操作与验收](docs/VEHICLE_AUTOMATION.md)覆盖板卡关联、断点续跑、双端仿真和离线复现。实车尚未验证。

[![Windows CI](https://github.com/xxx668-char/CircuiLab/actions/workflows/ci.yml/badge.svg)](https://github.com/xxx668-char/CircuiLab/actions/workflows/ci.yml)

CircuiLab is a local-first AI PCB design workstation for JLCEDA Pro and KiCad.

- Generate schematics and 2-layer or 4-layer PCB layouts from a design brief.
- Inspect boards with interactive 2D and 3D views, routing tools, and revision history.
- Check clearance and manufacturing rules, run native DRC when the backend is available, and export local manufacturing packages.
- Run local board inspection without an AI provider, or connect your own model when you need one.

## Quick start

**Windows x64 portable** — extract the [public v0.9.2 ZIP](https://github.com/xxx668-char/CircuiLab/releases/tag/v0.9.2) and run `CircuiLab.exe`. No Node.js or model key is required for local DFM. Keep the folder intact. The two KiCad practice boards and guide are in `examples/circuilab-kicad-demo/`.

**Engineering Mentor is in development.** In this checkout, open the narrow practice board, choose **工程导师**, locate the highlighted segment and review a change from 0.10 to 0.15 mm. Save a copy and reopen the project to see what still needs native verification. [Walkthrough and limits](docs/ENGINEERING_MENTOR.md) · [Local verification](docs/MENTOR_VERIFICATION.md) · [Contributing](CONTRIBUTING.md) · [Private reporting](SECURITY.md).

[Preview notes and maintenance evidence · 工程导师试用说明与维护记录](docs/MENTOR_PREVIEW.md)

See the [v0.7.7 clean Windows verification](docs/V077_CLEAN_WINDOWS_VERIFICATION.md) for the anonymous download, checksum, and offline demo results.

**From source:** install Node.js 22.18 or later and run these commands from the repository root.

~~~powershell
npm.cmd ci
npm.cmd ci --prefix engines/xunguang --ignore-scripts
npm.cmd start
~~~

Open [http://127.0.0.1:4317](http://127.0.0.1:4317).

To try it without an API key, open the [KiCad demo](examples/circuilab-kicad-demo/) in the workbench. Open AI Copilot (AI 副驾), select Local Geometry Check (本地几何检查) and read-only diagnosis (只读诊断), then enter a request such as “Inspect the DEMO_NET trace” and run it.

Generated design preview of a four-layer USB-C 5 V to 3.3 V power board. The 3D view uses approximate package shapes.

![Generated board in CircuiLab: four-layer USB-C 5 V to 3.3 V PCB with component designators and routed traces](docs/images/usb-c-generated-board-2d.png)

![Generated board in CircuiLab: isometric 3D preview of the four-layer USB-C power PCB](docs/images/usb-c-generated-board-3d.png)

## Agent architecture

The model emits a specification and scoped repair instructions. CircuiLab computes geometry and checks the result before accepting a revision.

```mermaid
flowchart LR
  W[CircuiLab workbench] --> A[PCB Agent]
  K[Stage-specific checks and source IDs] --> A
  M[Model] -->|Specification and opaque references| A
  A -->|Approved specification| P[Rank layout candidates]
  P -->|One layout or up to three in comparison mode| B
  A -->|Four PCB tools| B[Existing edit and routing backend]
  B --> G[Format, geometry and native EDA checks]
  G --> S[Verified revision or retained snapshot]
  S -->|Bounded evidence and diff| A
  H[Harness scaffold] -->|pcb_run_task on loopback| A
```

| PCB tool | Contract |
| --- | --- |
| `pcb_inspect` | Returns a `pcb.task.v1` summary, snapshot reference, counts and paged target references. |
| `pcb_apply_plan` | Applies a scoped JSON instruction array as a batch and returns `pcb.gate.v1` plus a compact diff. |
| `pcb_verify` | Checks a snapshot and returns `pcb.gate.v1`, with up to 10 findings and the total count. |
| `pcb_rollback` | Restores an earlier snapshot in the current task and returns `pcb.rollback.v1`. |

See the [v1 schemas and examples](docs/PCB_AGENT_CONTRACT.md) and [Harness scaffold](adapters/harness/README.md).

## Status

The development branch combines chat history and input on the home page. Press **Enter** to send and **Shift + Enter** for a new line. The assistant supports adaptive reasoning effort and selective wiring review. See the [Windows verification report](docs/home-agent/verification.zh-CN.md) for test results and remaining hardware checks.

The development build supports a placement checkpoint before routing, a locked handoff to the router and a local comparison history. The history only prioritizes previously checked strategies. Every candidate still needs a fresh check. [Workflow and test scope](docs/PCB_COMPLEX_ROUTING_PLAN.zh-CN.md).

The development branch adds stage-specific hardware checklists, review of electrical changes and a JLCEDA Pro layout comparison mode. [Verification notes](docs/CHECKLIST_AND_COMPARISON.md) distinguish real native checks from offline tests and list unresolved checks.

**Development branch 1.0.0-rc.2.** Engineering Mentor runs locally on supported KiCad and JLCEDA geometry. The optional online tutor explains general concepts on request. The [layout and routing verification report](docs/LAYOUT_AND_HANDOFF_VERIFICATION.md) covers earlier tests. The public v0.9.2 ZIP predates Engineering Mentor.

For AI-generated JLCEDA designs, public research is on by default. It searches public catalog identifiers using manufacturer sites, LCSC, Bing, GitHub and Electronics Stack Exchange. Turn off **检索公开资料** to disable these lookups. The model and EDA library have separate network requirements. Search matches alone cannot verify a pinout.

CircuiLab is under active development. The public release (v0.9.2) covers
module design, schematic and PCB generation for JLCEDA Pro and KiCad,
manual-edit diff and rollback, 3D enclosure fit checks, and DFM delivery packs.

**Known limits.** Generated boards still need native ERC and DRC review before
fabrication. 3D package shapes are approximate, and some geometry checks use
estimates. The [verification report](V07_VERIFICATION.md) records the tests
that ran and lists what remains unverified.

The current development branch uses the four-tool PCB Agent contract and
a maximum of three local repair rounds after the initial attempt. The
Harness scaffold has loopback tests. Loading it in a real Harness host
remains unverified.

**Roadmap.** Broader component library coverage, more routing strategies,
first-run testing by new users on clean Windows machines, and a demo video.

### PCB quality benchmarks

Baseline to current main on Windows with JLCEDA Pro 4.1.126. The ERC column reports the application check. DRC is native. These measurements track development after the v0.7.6 tag.

| Board | ERC / DRC / opens | Track length (mm) | Vias | Minimum rail widths (mm) | Max bypass distance (mm) |
| --- | --- | ---: | ---: | --- | ---: |
| USB-C 5 V → 3.3 V | 0 / 0 / 0 → 0 / 0 / 0 | 154.952 → 145.053 | 9 → 9 | VBUS 0.160 → 0.250<br>3V3 0.360 → 0.360<br>GND 0.160 → 0.250 | 2.666 → 2.666 |
| STM32F103C8T6 | 0 / 0 / 0 → 0 / 0 / 0 | 275.469 → 275.469 | 20 → 20 | 3V3 0.160 → 0.200<br>GND 0.160 → 0.250 | 5.314 → 5.314 |
| TLV9001 acquisition | 0 / 0 / 0 → 0 / 0 / 0 | 107.145 → 107.145 | 7 → 7 | 3V3 0.360 → 0.360<br>GND 0.360 → 0.360 | 2.151 → 2.151 |

See the [full benchmark report](benchmarks/RESULTS.md) for per-pin distances, validation details, and limits.

---

## 中文说明

[从命令行启动 AI 画板、观看进度与检查交付](CLI.md)

## 试用公开版与工程导师开发版

工程导师在当前开发分支提供逐段定位、离线讲解、修复预览、保存独立副本、撤销与原生补验。公开版 v0.9.2 可用于练习 DFM。体验导师请使用当前源码或本地候选包。[上手指南](docs/ENGINEERING_MENTOR.md) · [验收范围](docs/MENTOR_VERIFICATION.md) · [反馈与贡献](CONTRIBUTING.md)。

DeepSeek 官方配置只保留最新 Flash，使用官方模型 ID `deepseek-flash`。已保存的官方配置在读取时自动更新。拉取模型只查询列表，测试连接会发送一条简短请求。

[原理图操作与 0.7.2 验证报告](V072_VERIFICATION.md)

- **Windows x64 便携版**可从 [v0.9.2 Release](https://github.com/xxx668-char/CircuiLab/releases/tag/v0.9.2) 下载。完整解压后双击 `CircuiLab.exe`，不需要安装 Node.js。EXE 旁的 `examples/circuilab-kicad-demo/` 自带两份免密钥练习板和操作说明。
- **源码版**需要 Node.js 22.18 或更高版本。在仓库根目录依次运行 `npm.cmd ci`、`npm.cmd ci --prefix engines/xunguang --ignore-scripts`、`npm.cmd run desktop:start`。
- **免密钥试跑**：分别打开两份示例板，在「交付与 DFM」中检查线宽：正常板 0.20 mm 通过，偏细板 0.10 mm 不通过。关闭原生 Gerber 和 STEP 选项后可以导出本地报告。详见[示例说明](examples/circuilab-kicad-demo/)。

[v0.7.7 干净 Windows 验收报告](docs/V077_CLEAN_WINDOWS_VERIFICATION.md)记录公开 ZIP 的下载和校验、两块示例板的 DFM 结果与免密钥报告导出。

开发版首页将聊天记录和输入框放在一起。首页和 AI 副驾均可用 **Enter 发送**、**Shift + Enter 换行**。中文输入法选词不会发送。详情见[工程助手与验收记录](docs/home-agent/verification.zh-CN.md)。

从启动台发起「模块设计」会自动切换到工作台。任务中按「暂停画板」，等当前安全步骤结束后可留空继续，或输入补充要求重新规划。重画保留草稿，新增模型调用可能消耗额度。若进程中断，请从失败任务「取回需求并修改」后核对附件及设置再提交。

「器件依据」将 PDF 摘要中识别的完整型号与选型关联。「布线与装配」列出各网络的长度、最窄线宽、过孔和电源脚附近的电容。距离提示只用于辅助审图。完整步骤及已知限制见[试用与验证报告](V07_VERIFICATION.md)。

## 从需求到工程修订

选择「模块设计」并输入器件、供电、接口、层数与固定尺寸。明确选用嘉立创时，后台不可用会中止任务。勾选「另请审图模型复核」会额外调用快速审图模型，并等待确认。审批时追加要求会重新规划，结构化固定输入需要重新提交。

嘉立创绘制时，工作台接收逐器件原理图画面和已完成布线搜索的网络画面。临时画面不代表验收通过。原理图中可滚轮缩放、拖动平移、选择引脚或搜索网络，利用引脚面板定位 PCB 或向副驾提出修改。KiCad 连接视图由板上焊盘重建。单端网络提示需要结合器件功能判断。

| PCB 快捷键 | 操作 |
|---|---|
| W | 点击两个同网焊盘，中途按 V 可放置一个换层过孔 |
| G | 拖动水平或垂直线段形成折线，也能移动有端点连接的普通过孔 |
| Shift + G 模式下拖动 | 尝试推挤最多三条相邻走线，锁定或碰撞则拒绝 |
| D | 移动器件，可在图层面板关闭端点跟线 |
| Ctrl+Z / Ctrl+Y | 后退或重做并新建修订，保留历史 |
| Esc | 退出当前工具 |

四层工程支持 MCU、USB、模拟采集和电源控制四类规划策略。USB 策略对第二根差分线增加相邻通道偏好。报告提供长度差、过孔数、同层最小间距和回流风险提示。阻抗和参考平面连续性需要按实际叠层另行核查。遇到复杂分支或不支持的几何请使用原生编辑和检查。

新建任务的工程资料位于各自的 `revisions/rev-*/`。原生项目、BOM、网表、预览与校验证据随修订保存。没有对应原生检查的局部修改显示为未验证草稿。导出的清单标识板图摘要和检查状态。软件不会代为下单。

[本版验证记录](V07_VERIFICATION.md)


## 板层结构与模型分工

在启动台或 AI 副驾选择“模块设计”，可在设计后端旁选择板层结构。默认生成 2 层板。选择 4 层板后，嘉立创专业版和 KiCad 设计流程支持顶层、GND 内电层、PWR 内电层和底层。请在任务中说明电源网络，制板前复核内层铺铜、网络归属和回流路径。工作台板图指标显示层数，四层板的 3D 视图会标注“4 层内电栈”。

在“设置 → 供应商与模型”添加配置后，可在“多模型分工与自动容灾”中按任务分配模型。同一供应商的不同模型可用“复制”分别设置。

| 分工 | 用途 | 留空时 |
| --- | --- | --- |
| 规划 | 模块设计、局部改板 | 跟随当前启用的供应商 |
| 快速 | 常规审图与工具调用 | 跟随规划模型 |
| 备选 | 请求超时、限流、服务端故障或 CLI 异常退出时切换 | 不启用自动切换 |

备选与本次请求使用相同配置时不会重复调用。认证失败或用户取消不会触发切换。任务卡和步骤记录会显示模型返回的路由信息与切换记录。选择“本地几何检查”进行只读检查时无需模型。

Windows 下，有密钥的供应商配置在下次保存时由当前系统账户的 DPAPI 和 AES-GCM 保护。已存在的旧文件在重新保存之前仍可能是明文。非 Windows 部署须自行保护数据目录。浏览器缓存仅保留配置及密钥状态。复制配置或更换接口时请重新填写密钥。不要分享数据目录。

## 3D 视图与装壳干涉检查

启动台提供 STM32F103 最小系统、USB-C 5V→3.3V 稳压、电源热评估与审板、3D 装壳干涉校验四个工程模板。点击后填入可编辑的任务描述并设置模式，确认后再点“运行”。

1. 打开板图，选择“3D 视图”。左键拖动旋转，右键拖动平移，滚轮缩放。点击器件可选中位号并同步到 PCB 2D。可选五种阻焊颜色、等轴测、顶视、底视和侧视。Z 剖面以 PCB 顶面为零，向上为正。Three.js 由本机服务提供，WebGL 不可用时自动使用 Canvas 预览。
2. 在本地工程的 3D 工具栏导入不超过 20 MiB 的 `.stl`、`.step` 或 `.stp`，坐标单位为毫米。STL 显示半透明网格，按顶盖三角面检查器件净空。STEP 显示估算内腔线框，根据几何点和可识别的安装柱预检。压力板没有工程目录，仅支持预览。
3. 默认将 PCB 与外壳水平居中，板厚 1.6 mm，壁厚 1.5 mm，器件最小净空 0.5 mm。X 向右、Y 向下，正 Z 将板抬离腔底。修改偏移后点击“重新检测”复用已上传的外壳。源文件和预检报告分别保存在工程的 `uploads/` 和 `agent/enclosure-fit.json`。
4. 结果面板显示板边最小余量、干涉位号与超高量。红色标记表示干涉，点击位号可定位。点击“将装壳冲突发给 AI 副驾”仅填入草稿。
5. 3D 视图和装配预检优先使用器件自身的高度，再按位号、料号、封装依次匹配工程 BOM 中的云端高度。缺少有效高度时按封装估算。结果面板统计整板匹配到云端高度的器件数。STEP 未做完整实体相交分析，投产前须用实际模型复核尺寸、开孔和装配公差。

## 手动改板与修订对比

打开本地 KiCad 或嘉立创板图，在 PCB 2D 工作台使用以下嘉立创 EDA 风格快捷键。输入文字、选择下拉选项或打开对话框时，画布快捷键暂停。

| 快捷键 | 操作 |
| --- | --- |
| V / B / M | 选择对象 / 框选区域 / 两点测距 |
| D | 拖拽器件。琥珀色虚线预览器件和焊盘，顶部显示 ΔX、ΔY。默认吸附 0.25 mm，按住 Alt 微调至 0.05 mm，松开鼠标提交 |
| R 或轻点空格 | 选中位号后旋转 90°。也可点击工具栏的“旋转 90°” |
| 按住空格拖动 / 中键或右键拖动 | 平移画布 |
| K 或 F / Shift+S | 适应画幅 / 切换单层聚焦 |
| Esc | 取消拖动、清除对比与聚焦，返回选择工具 |

- 成功移动或旋转后，工作台保留视角并选中该位号。锁定、越界或碰撞会提示原因。移动后请复核相关网络和走线，必要时重新布线。150 器件压力板仅供检查。
- 修订栏选择目标版本后点击“对比 Diff”，在当前板图上叠加原图与所选版本的差异。绿色表示新增，红色虚线表示删除，天蓝色虚线表示线宽变化，琥珀色虚线和箭头表示器件原位与移动方向。再次点击或点击图例可结束对比。
- 选择旧版并点击“回滚到此版”会复制该版本生成新的修订，保留原图和中间版本。下拉框只选择对比与回滚目标。手动编辑、工作台副驾、DFM 和交付使用工程最新板图。

## 本地打样交付与 JLCPCB DFM

1. 点击“交付与 DFM”自动检查板框、层数、网络、最小线宽、间距、过孔孔径与孔环、板边间距及器件重叠。可点击“运行 DFM 体检”复查。BOM 按基础库、扩展库和未分配分类。替换建议来自本地静态表，不会更改料号。实际库存、封装与生产能力需另行核实。
2. 点击“生成本地交付包”保存到当前工程的 `exports/pack-…/`。包含 `BOM_JLCPCB.csv`、`CPL_JLCPCB.csv`、`Assembly_Top.svg`、`DFM_Report.json`、`DFM_Report.md` 和 `manifest.json`。可核对 SHA-256 前缀，选择近期交付包并打开目录。程序不会自动上传或下单。
3. 默认勾选嘉立创原生 Gerber 和钻孔导出。具备嘉立创专业版 CLI 和可用的原生工程时，另生成 `Gerber_JLCEDA.zip`、`BOM_JLCEDA.csv` 和 `CPL_JLCEDA.csv`。取消勾选、条件不满足或原生导出失败时，界面显示原因，仍可查看本地清单与报告。投产前须复核原生 DRC、连通性、贴装方向与加工文件。
4. 可单独勾选“包含嘉立创原生 3D STEP 模型”或与 Gerber 一起导出。默认不勾选。具备可用的嘉立创专业版 CLI 和原生工程时，成功生成的 `Board_3D.step` 会列入文件清单并记录 SHA-256。

## 工程知识与工具扩展

- 在“设置 → EDA 与扩展 → 预置硬件 MCP 套件”点击“一键启用”安装本地只读 `circuilab-ee-calc`。自动测试后显示延迟与六个工具名，可计算 IPC-2221 载流线宽、差分阻抗、E24 分压、RC 滤波、LDO 温升和查询常用基础库料号。

- 在“设置 → EDA 与扩展”查看和启停八项内置 Hardware Skills，包括 STM32 最小系统、USB-C 电源树、运放调理与 ADC 前端、CAN 与 RS485 工业总线、电机驱动与 H 桥、嘉立创生产与贴片、竞赛硬件审板、PCB 布局布线与手焊成本预审。可用 Markdown 新建 Skill，保存在当前工程总目录的 `.circuilab/skills/<id>/SKILL.md`。简要列表保留前三项，展开“知识依据”可查看各阶段匹配、装入、缩短和省略的条目。检查清单只提供参考，工程验收以工具实测为准。
- 嘉立创转板并通过原生检查和回读后，在任务详情点击「核算采购与手焊成本」。默认 5 块，按料号合并用量，填写工艺、日期和库存后再录入报价。未知项留空，已包含的费用填 0。几何推荐、人工复核与成本排名各自独立。[手焊预审与使用限制](docs/PCB_COST_PLAN.zh-CN.md)
- 在“模块设计”选择「布局后等我接手」，可在第一条线前拖动器件，按 R 旋转，按住 Alt 精调。板边接口沿边移动，原锁定器件不可改动。「预检」核对封装和受影响网络。「锁定后手绘」先保存到新修订，再选同网焊盘手绘或指定区域。「交还 AI」继续自动布线。交还时保留整份已审布局，手动调整或锁定的位号也写入嘉立创原生锁定属性。
- 多方案按通过校验的真实关键线路比较。复用记录仅保留在本机，可选「多方案 · 停用经验」跳过本次读写。详见[常规复杂板接管与验收](docs/PCB_COMPLEX_ROUTING_PLAN.zh-CN.md)。
- 在“模块设计”选择嘉立创专业版。默认综合选优，可选工程质量优先、紧凑优先或多方案。多方案共用一次转板结果，最多补搜两轮，串行验证至多三个不同布局，额外重试共用三次。通过后可以分开查看候选的只读 3D。详见[验收记录](docs/CHECKLIST_AND_COMPARISON.md)。
- 在同一页面添加本地 stdio MCP 服务，填写启动命令、参数和可选环境变量，点击“测试连接”发现工具并测量耗时。默认按只读服务处理。测试和调用会启动本机进程，只添加可信命令。配置与环境变量以明文存入数据目录的 `mcp-servers.json`。
- 模块设计任务会按报告显示差分对、缝合过孔和 DRC 自修复次数。嘉立创布局布线初次检查失败后最多重试三次，过程记录在 `agent/drc-repair-log.json`。

## 运行

- 源码仓库的桌面入口为 start-circuilab.bat。打包后便携版位于 dist 下的版本目录，启动时读取 dist/active.txt。请保留整个版本目录，单独复制 EXE 无法加载 Chromium 和应用资源。
- 备用入口为 start-web.bat。需要 Node.js 22.18 或更新版本。在浏览器内打开 http://127.0.0.1:4317 即可使用。关闭命令行窗口或按 Ctrl+C 停止服务。
- 源码运行使用 npm.cmd start。桌面开发使用 npm.cmd run desktop:start。打包使用 npm.cmd run desktop:pack。
- 本机服务只监听 127.0.0.1。桌面版首次启动自动选择空闲端口，以后优先复用此端口。端口已被占用时，临时窗口仍从同一数据目录读取供应商配置。浏览器模式和源码桌面模式的项目记录位于 data，便携版记录位于 dist/data。请勿将这些数据随应用分发。

## 操作

1. 从启动台选择工程或拖入文件。桌面版可直接选择 .eprj3 目录。浏览器选择目录时读取其中第一个 .epcb2 文件。压缩工程在内存中读取。没有板框时按图元估算边界。压力板仅用于性能与交互检查，包含刻意密集的布线，不应投产。
2. 滚轮以光标为中心缩放。搜索完整网络名或位号可限定任务范围。精细视图中单击走线查看线宽与最小间距。拖拽、旋转和修订操作见上方快捷键表。
3. 本地几何检查无需模型。它按选区执行固定检查，任务描述用于命名。需要理解自然语言、局部修改或设计模块时，在“设置 → 供应商与模型”添加并启用配置。启动台与 AI 副驾同步选择模型。模型会收到任务描述、作用域、工程统计、物料和检查结果。不要向未经授权的服务发送工程数据。
4. 账号直连依赖本机命令行工具和已有登录。检测到凭据文件只说明凭据存在。测试连接会向模型实际发起请求，可能计费。可拉取接口模型或填写自定义模型 ID，预设不保证账号有访问权限。复制配置不携带密钥。启用备选前，请确认该供应商也有权接收任务中的工程数据。
5. 任务舱显示完整状态和工具日志。点击“查看工作台”切换任务。局部改板只生成隔离副本。指定网络及目标线宽，或指定最小间距。间距调整仅支持保持中心线并减小线宽，默认最小线宽 0.12 mm。失败时不发布修改。可要求移动、旋转未锁定器件，或在选区内对指定网络重新布线。移动器件后应重布相关网络并核对连通性。模型最多执行八轮工具调用。输出位置见任务卡。
6. “器件库”支持按立创编号或型号检索。只列出有制造商型号、供应商、符号和封装标识的器件。封装几何缺失时显示引脚示意，不能用示意图估算焊盘尺寸。点击“引用到指令”会把选型写回输入框。
7. 选择“模块设计”后可指定嘉立创或 KiCad。嘉立创流程使用独立的无界面 CLI 会话，按库引脚检查连接、转板、布局布线、铺铜、复查 DRC、飞线和图元。设置 `JLCEDA_CLI_PATH` 或 `KICAD_CLI_PATH` 可指定可执行文件。CLI 无法启动时，请查看任务错误或选择 KiCad。未安装嘉立创时，自动选择 KiCad。
8. 有原理图预览时，工作台可在 PCB 2D、3D 视图与原理图之间切换。原理图支持缩放、拖动和点击位号定位。嘉立创使用原生 SVG，KiCad 显示根据板图焊盘和网络重建的连接示意。

## 工程与工作目录

- 新工程保存到工作台显示的工程目录。可在「设置 → 工程与工作目录」查看和修改，保存后只影响新工程与新任务。启动时，环境变量 CIRCUILAB_PROJECTS_DIR 优先于已保存的设置。冒烟测试使用隔离数据目录。
- 启动台和 AI 副驾均可选择“上传文件”或拖入输入框。最多 8 个文件，每个最多 20 MiB。用附件上的“载入画布”切换当前电路板。未载入的附件仅提供参考资料，不会替换当前板。
- 默认“规划后自动执行”。选择“先规划后确认”可在任务舱、启动台队列或副驾检查步骤和作用域，补充说明后确认或取消。等待确认时可新建并行任务。模块设计在审批前可能调用模型和器件库以准备 BOM 与封装预览，确认后才写入板图。等待中的任务可刷新网页继续查看，关闭服务后无法恢复执行。
- 从启动台提交可创建独立目录。工作台副驾优先继续当前任务所属工程，未选任务时继续画布上的本地工程。“并行新任务”会清除任务选择。点击副驾修订号可查看会话。首轮附件放在 `uploads`，首轮板图放在 `board`。后续附件和改板副本按顺序写入 `revisions/rev-NNN`，脱敏会话记录保存在 `agent/conversation.json`。只读任务也会占用修订号，修订栏只列出含板图的版本。任务的规划、报告、执行记录和清单位于 `agent`。请妥善保管原始附件和板文件，它们保留原始内容。
- PDF、BOM 与图片解析结果显示在执行规划中。PDF 提取可读文本中的料号、封装和电压，扫描件或加密文件可能无法提取。CSV、TSV 和 JSON 物料表显示行数与摘要，PNG 和 JPEG 显示尺寸。作为任务附件的三维模型仅记录文件信息，装配预检请用 3D 视图中的“导入外壳”。
- 选用模型时，补充说明、匹配的 Skill 正文、附件摘录和电路板统计可能发送给模型。有效且不超过 4 MiB 的图片可随请求发送给支持视觉输入的接口。未选择模型且没有活动板时，仅在本地整理附件摘要。

## 校验边界

- 编辑以打开时的源码快照为基准。程序对修改前后内容做 SHA-256 校验，复核目标线宽和几何提示。原始工程不会被覆盖。
- 读取线段、焊盘、过孔、板框等主要图元。KiCad 多边形、矩形及直线板框受支持。嘉立创记录使用双 JSON 和 mil 单位。多板压缩工程优先按清单匹配，否则读取首个 PCB。缺少封装库时无法还原全部封装焊盘。
- 器件边界可能由焊盘或封装范围估算。铜分布是走线长度乘以线宽的累计值。圆弧、铜区、异形焊盘和完整电气连通性不在完整校验范围内。嘉立创生成结果需通过原生门禁，检查报告在 `agent/drc-report.json`。KiCad 支持本地封装源码、明确焊盘规格和部分两端贴片封装，也可检查模型提供的 KiCad 文件。缺少 kicad-cli 时只检查结构，无法证明原生 DRC 通过。制造前须在原生 EDA 中复核原理图、网络、封装、ERC 和 DRC。
- Altium 入口要求由宿主传入兼容的无界面转换器。未提供转换器时会拒绝导入，禁止回退到可见窗口。不会关闭用户会话。
- Electron 使用沙箱渲染器。如 Windows 在应用启动前报告 install_dir_access.cc，请使用备用入口。不要禁用渲染器沙箱。

## 测试

先运行 `npm test`，再运行 `npm run test:ui` 或 `node test/ui-e2e.mjs`。后者用已安装的 Chrome 执行 Playwright 测试，覆盖双主题布局、Skill 管理、模拟 MCP 服务发现和任务流程。测试用 SSE 服务只监听回环地址。设置 CIRCUILAB_PACKED_WEB=1 可复测打包资源。截图位于 tmp/ui-screenshots。

v0.6.0 浏览器用例覆盖两个任务入口的板层选择、四层板状态、云端高度计数、七项内置 Skill、供应商迁移与清空浏览器存储后的模型分工恢复。双主题截图 `v06-routing-dark-1440.png` 和 `v06-routing-light-1440.png` 同时写入 `tmp/ui-screenshots/` 和 `artifacts/`。

v0.5.0 浏览器用例覆盖工程模板、内置 MCP 启用和工具发现、三维交互、STL 干涉、STEP 内腔、回滚刷新与 Canvas 回退。截图为 `v05-3d-dark-1440.png` 和 `v05-enclosure-light-1440.png`。单独运行 `node test/live-jlc-3d-v05.mjs` 可用真实嘉立创专业版 CLI 与云端器件库生成 RC 板，验证原生 STEP、Gerber、清单哈希和源文件完整性。输出位于 `tmp/verify-v05`。

v0.4.0 浏览器用例还覆盖 KiCad 拖拽与旋转、Diff 像素、回滚、离线交付和副驾续接，生成 `v04-diff-dark-1440.png` 与 `v04-delivery-light-1440.png`。单独运行 `node test/live-jlc-export-v04.mjs` 可使用真实嘉立创 CLI 和云端器件库构建 RC 板，核对原生 Gerber 压缩包、BOM、CPL 和清单哈希。输出位于 `tmp/verify-v04`。

真实嘉立创验收需要专业版 CLI 和云端器件库。运行 `node test/live-jlc-v02.mjs` 验证基础查库和制板流程，运行 `node test/live-jlc-stm32-v03.mjs` 验证 STM32F103 USB-C 模块的差分对、原生 DRC、飞线和板图读回。输出分别位于 `tmp/verify-v02` 和 `tmp/verify-v03`。普通单元测试、浏览器测试无需云端。嘉立创无界面服务启动失败时，构建不会回退到可见窗口。

运行 npm.cmd run test:desktop 和 npm.cmd run test:desktop -- --packed 分别验证源码和打包版桌面窗口。只有 CIRCUILAB_SMOKE_JSON 中 ok 为 true 且 pageErrors 为空数组才表示通过。

## v0.7 实机验收入口

常规回归使用 `npm.cmd test`、`npm.cmd run test:ui` 和 `npm.cmd run test:desktop`。桌面构建使用 `npm.cmd run desktop:pack`，随后执行 `npm.cmd run test:desktop -- --packed`。设置环境变量 `CIRCUILAB_PACKED_WEB=1` 可针对打包资源运行浏览器验收。

以下命令仅按需手动执行。它们会使用本机账号额度、查询云端器件并创建新的隔离工程，需要安装嘉立创专业版。请逐条运行，避免多个任务竞争后台会话。

```powershell
node test/live-agent-v07.mjs codex-cli
node test/live-agent-v07.mjs agy-cli
node test/live-design-v07.mjs codex-cli 1
node test/live-design-v07.mjs agy-cli 2
```

前两条通过任务服务验证实时图像、修订、原生检查和回读。后两条直接验证模型选型和画板内核。编号 1 至 6 分别对应双层与四层的供电、主控、驱动任务。可用逗号组合编号。核查通过只覆盖软件实际执行的检查，生产前仍需核对器件参数、热设计和功能正确性。
