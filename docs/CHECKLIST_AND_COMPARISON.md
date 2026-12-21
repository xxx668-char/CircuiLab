# 知识清单、选料和多方案验收

Windows x64，开发分支 `codex/circuilab-guided-routing`。以下为本机检查记录。所有板图均在隔离目录生成，嘉立创仅使用后台会话，禁止回退到前台。测试不涉及打样、下单或用户工程上传。

## 从知识到证据

- 选型、接线、读板、改板和制造各自使用一份清单。简要列表最多三项，实际清单优先保留关键检查和来源编号。总长上限 1800 字符，读板和改板仍受总输入字节预算约束。查看 `agent/checklist.json` 可区分专题匹配、组装的输入、截短和省略项。制造复核清单本身不能证明已执行 DFM。
- 本地模拟传输测试逐条对照了选型、接线、独立复核三个请求中的主控、USB-C、模拟前端、总线和制造检查。三块基准使用结构化网表，模型请求为零，工具测量单独记录。
- 同一订货号可能同时检索到插接模块和裸芯片。先筛掉已知型号的厂商、封装、引脚数和引脚功能冲突，再独立检查入选器件和同号焊盘。原厂资料索引见 [pin-review.js](../core/eda/auto-board/pin-review.js)。例如 [ST DS5319](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf#page=26) 和 [MAX3485 数据手册](https://www.analog.com/media/en/technical-documentation/data-sheets/MAX3483-MAX3491.pdf#page=7)。不把搜索结果标题当作引脚表。
- [KiCad 流程](https://docs.kicad.org/9.0/en/getting_started_in_kicad/getting_started_in_kicad.html)、[板厂能力表](https://jlcpcb.com/capabilities/pcb-capabilities)、[TI 开关电源布局](https://www.ti.com/lit/an/snva021c/snva021c.pdf)、[ADI 混合信号接地](https://www.analog.com/media/en/training-seminars/tutorials/MT-031.pdf) 和 [高速信号完整性](https://resources.altium.com/p/introduction-to-high-speed-signal-integrity-for-pcb-designers) 提供检查方向。实际规则取决于具体器件、工艺、叠层和订单。
- 原工程续作或补充需求引起器件、封装或接线变更时，审批绑定任务、修订和差异摘要。过期确认、重复提交和取消均不能发布新方案。模型接线被 ERC 拒绝后，在修订内保存 `agent/erc-rejected-*.json`。文件只供诊断，含网表、哈希和前十条错误，不能当作已验证的转板检查点。

## 三块固定基准

每块均一次完成，ERC 错误与警告、原生 DRC、飞线、本地未连通和引脚不匹配均为 0，工程回读一致。长度、线宽及距离单位均为 mm。

| 板 | 总线长 | 过孔（含缝合） | 各电源网络最窄线宽 | 供电脚至去耦焊盘 |
| --- | ---: | ---: | --- | --- |
| USB-C 电源 | 142.479 | 11（4） | VBUS 0.22，3V3 0.36，GND 0.25 | U1.1 3.131，U1.5 2.551 |
| STM32 最小系统 | 245.791 | 16（4） | 3V3 0.25，GND 0.22 | U1.9 2.732，U1.24 / 36 / 48 各 2.251 |
| 运放采集 | 109.820 | 3（0） | 3V3 0.36，GND 0.36 | U1.5 2.056 |

USB-C 的 U1.1 超过现有 3 mm 提醒值，仍需核对回流。CC 下拉电阻与对应接口焊盘距离为 5.680 和 5.197 mm。距离是焊盘中心直线测量，不能代替回路电感或温升分析。

## 复杂板和恢复边界

原自然语言任务在接线阶段中断，最后可见阻断为 F1 跨接 5V 和 VBUS。未保存可验证的完整模型网表。没有重复调用模型，未把后续独立重建计为原任务恢复成功。原有电源轨检查仍会拦截该接法。是否允许串联保护件，需要结合具体器件、方向、额定值和电源拓扑另行验证。

独立验证规格使用 USB-C 受电、AP2112K-3.3、内部时钟和 MAX3485，VBUS 直供稳压器，未复原原尝试中的 F1。该规格只用于验收生成与检查链路，不能据此直接投产。PA0、PA1 分别接两组 RC 采样通道，PA2 接脉冲输入，PA9 和 PA10 对应收发器 DI 和 RO，PA8 控制收发方向，PA13 和 PA14 引出到独立 SWD。收发器端接按总线末端假设。计数、采样范围和源阻抗、RS-485 方向时序、供电保护、EMC 和装配均未做实物验证。

### 同网表四层板实测

使用嘉立创专业版 4.1.126。在首版发现，即使 DRC 为零，USB-C 插口也可能朝内。将信号脚与固定脚相对板边的方向检查从部分布局扩展至自动旋转的各候选，尊重用户锁定的方向。复测三份原生 PCB，J1 的 A5、B5 均距左板边 6.268 mm，外侧固定脚 2 距板边 1.320 mm。未核验实际插拔空间。

| 同一网表选中方案 | 板框 mm | 最大空白区域占比估计 | 线长 mm | 过孔 | U2.1 至 C1 mm |
| --- | --- | ---: | ---: | ---: | ---: |
| 方向修正前 | 50 × 37 | 24.2% | 640.819 | 50 | 3.951 |
| 修正并重新布局布线 | 50 × 33 | 15.5% | 599.575 | 46 | 2.200 |

修正后的比较结果如下。32 个器件，三份布局共用转板输入，每份都实际布线、重开并回读。每份均为 ERC 0、原生 DRC 0、飞线 0、未连通 0，监测到的主画布网络覆盖了每份回读报告中的全部有线段网络。

| 候选 | 尺寸 mm | 线长 mm | 过孔 | 画布网络 | 只读 3D |
| --- | --- | ---: | ---: | --- | --- |
| L1，选中 | 50 × 33 | 599.575 | 46 | 21/21 | 通过 |
| L2 | 50 × 44 | 647.440 | 47 | 21/21 | 通过 |
| L3 | 50 × 44 | 643.531 | 51 | 21/21 | 通过 |

单独核对候选内容哈希、选中版本哈希与弹窗显示，切换预览时无写请求、无页面错误。最终 U1 的四个电源脚到对应去耦焊盘均为 2.251 mm，U3.8 为 2.146 mm。板上记录到 28 个模型链接，明确高度数为 0。3D 通过仅说明预览可用，尺寸、装壳、阻抗与参考平面连续性仍需复核。

## 交互与 PA8

- 在 39 器件四层板的已校验转板副本中，观察到开始布线时的真实画布帧。第一个后台进程暂停并封存，第二个进程恢复，剩余 20 个网络。无效指令返回 `GUIDE_INVALID`，恢复前后的原 PCB 与原理图哈希一致，重复提交被拒绝。
- 从 U1.29（PA8）到 U4.3 的 RS485_DIR 保留 1 段手绘线和 1 个手工过孔，底层强制区域内走线实测 0.7071 mm。原生回读匹配，ERC、DRC、飞线和未连通均为 0。另有独立浏览器手势测试，使用合成检查点。
- 另一块 33 器件四层板使用封存网表再次实测。17 个实际布线网络均在主画布高亮，含 USB_CC1。U2.1 至 C2 从 3.953 mm 缩至 2.259 mm，ERC、DRC、飞线和未连通均为 0，工程回读与 3D 预览通过。此板与双通道新板的电容位号不同。

## 本机回归

- Windows 全量测试 245/245。覆盖原始 KiCad 方案换件审批，确认前后核对移除和新增位号，拒绝过期哈希，完成后验证回滚。
- Chromium 源码版与便携版各 15/15，1024、1440、1600 px 横向溢出均为 0，页面错误为 0。单独的布线编辑器手势用例 1/1。
- v0.9.2 桌面开发版与打包版启动检查均通过，沙箱和桌面桥接可用。随包两块板的免密钥 DFM 和报告导出测试通过。未做全新系统安装或打样验证。

## 复验入口

在独立 Windows 开发副本中运行，原生验收要求本机已安装嘉立创专业版并可后台访问器件库。浏览器验收要求 Chrome。以下命令以 CMD 为例，原生任务串行执行。便携包测试不会上传工程。

```bat
npm.cmd test
npm.cmd run test:ui
node --test test/routing-editor-ui.mjs
npm.cmd run test:desktop
npm.cmd run desktop:pack
node scripts/desktop-smoke.mjs --packed
set "CIRCUILAB_TEST_PACKED_DEMO=1"
node --test test/portable-demo.test.js
set "CIRCUILAB_PACKED_WEB=1"
npm.cmd run test:ui
node benchmarks/run.mjs verify
```

涉及本机任务的命令需要自行生成相应输入。原始工程、网表、历史封存数据及本地配置均未发布。下列命令中 `run-...` 用本机实际测试目录名替换。使用 `--local-spec` 时，先在本地 `tmp/` 下准备 JSON 文件，含 `prompt` 和 `design`，后者需包含器件料号、逐脚网络和板层。测试工具会生成新目录并打开真实主画布，无需模型。使用 `--same-netlist` 时，输入必须是含原始转板检查点的已完成首次修订。

```bat
set "CIRCUILAB_LAYOUT_POLICY=compare"
node test/live-guided-design.mjs --local-spec dual-sensor.json
node test/live-guided-design.mjs --same-netlist run-...
node test/live-candidate-preview.mjs run-...
node test/live-routing-handoff.mjs --pa8 run-... --canvas
```
