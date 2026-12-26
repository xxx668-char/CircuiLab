# Engineering Mentor · 双端原生检查与 Windows 试用验收

2026-12-26 · Windows x64 · Node.js 24.16.0 · CircuiLab 1.0.0-rc.2

**Scope.** Seven repair categories passed both KiCad and JLCEDA Pro native DRC on controlled fixtures. The [17 individual records](mentor-native-results.json) include extra via and practice-board checks. KiCad ERC was not run. Native checks on these fixtures do not establish circuit function, mechanical fit or fabrication readiness.

[试用说明](MENTOR_TRIAL.txt) · [导师操作指南](ENGINEERING_MENTOR.md) · [原生检查明细](mentor-native-results.json) · [Windows CI](https://github.com/xxx668-char/CircuiLab/actions/workflows/ci.yml)

## 七类修复

每格依次记录实测尺寸变化（mm）和原生 DRC 条数变化。两个工具分别使用适合各自格式的受控板图，起始几何不同。全部修复后，原生 DRC 条数与未连接数均为 0。只统计最后一轮完整复验，不累计调试重跑次数。

| 修复与测量项 | KiCad CLI 10.0.9 | 嘉立创专业版 4.1.126 |
| --- | --- | --- |
| 加宽走线，最小线宽 | 0.10 → 0.15，1 → 0 | 0.10 → 0.15，1 → 0 |
| 调整走线，铜间距 | 0.07 → 0.22，3 → 0 | 0.078 → 0.228，4 → 0 |
| 避开板边，铜到边距离 | 0.08 → 0.38，3 → 0 | 0.18 → 0.33，5 → 0 |
| 扩大过孔铜环，单侧环宽 | 0.06 → 0.13，2 → 0 | 0.06 → 0.13，1 → 0 |
| 移动器件，估算重叠深度 | 0.10 → 0，1 → 0 | 0.70 → 0，2 → 0 |
| 移近去耦电容，供电焊盘中心距离 | 7.30 → 1.75，0 → 0 | 3.95288 → 2.90，2 → 0 |
| 局部绕线，目标处铜间距 | −0.20 → 0.80，1 → 0 | −0.10 → 0.468，3 → 0 |

负间距表示几何重叠。去耦距离是本地布局建议，器件重叠量按边界估算。嘉立创修复前的计数可能包含移动图元后旧铺铜产生的冲突。不能据此推断原生 DRC 直接检查了去耦距离或完整机械外形。上表是本次运行记录，规则、库与工具版本变化都可能影响计数。

### 对照与保护

- KiCad 使用独立双层夹具和随附的 `.kicad_pro` 规则。另验移动过孔，避开锁线的净距从 0.08 到 0.23 mm，DRC 从 2 到 0，孔径、外径保持不变。随包练习板原生检查中，对照板 0 项，窄线板 1 项，保存修复副本后 0 项。仅有 PCB 输入，未运行 ERC。
- 嘉立创在自动生成的双层运放采集板副本上逐项引入问题。每次重启服务后，先在隔离副本中重铺铜，仅将通过核对的填充记录合入候选，随后另起后台会话对候选做原生检查与回读。七例各重建两块铜区。另用四层 USB-C 电源板验证普通补验，CC1 仅一段从 0.10 到 0.15 mm，另 7 段同网走线和锁定状态保持不变。8 例均用当前原生默认规则，ERC 返回 0 错误、0 警告。共创建 22 个无界面会话，剩余 0 个。
- 17 例均检查重启、回读、撤销和原件哈希。原生结果绑定具体板图与规则，导出制造资料前仍须按项目约束、器件手册和板厂工艺复核。

### 实际修复的问题

首次嘉立创复验时，铜间距、板边、器件重叠、去耦四例被旧填充拦下。界面保留普通只读检查，增加明确的“重铺铜并补验原生 DRC”操作。遇到缺少工程、图元不符或原生检查失败，禁止把未经核实的铺铜结果写入副本。补充读取器件库中的标称值，并处理焊盘中心的坐标舍入差异。四例单独复跑和七例整组复跑均通过。

## 软件回归

| 本机测试 | 结果 |
| --- | --- |
| `npm.cmd test`（启用便携包用例） | 396/396，0 跳过，含工程导师 81 项 |
| `npm.cmd run test:ui` | 15/15 |
| `npm.cmd run test:studio` | 10/10 |
| `npm.cmd run test:mentor` | 3/3，源码 Chrome 与打包资源 Edge 各一次，计一次 |
| 四套去重合计 | **424/424** |
| 整车界面 | 另有 48 个检查，0 失败，未复跑固件联合仿真 |
| Electron | 开发版和打包版冒烟通过，页面错误 0 |

离线回归包含各类锁定拒绝、过期预览、工程与规则变化、重铺铜写回保护及失败撤销。浏览器覆盖导师侧栏、逐段定位、差异预览、历史记录、脱敏反馈和撤销，在 760、1024、1280、1440、1600、1842 px 及明暗主题下未发现页面横向溢出。工具缺失和在线追问的界面测试使用模拟返回。未用私人板图、实际付费模型或实物样机验收。

## Windows 便携版

本轮试用包 `CircuiLab-Mentor-Windows-x64.zip` 共 167,855,939 字节。校验值仅适用于本次构建。

~~~text
64a043ff44520f17b3ec4f79f61272d39c3a4b12ca740da2bcec694ea41d5803
~~~

1. 打包时检查敏感文件名、练习板白名单和可读文本中的密钥及本机路径模式。宿主机解压后比对 2,097 个文件的哈希，逐项一致。
2. 宿主机用空配置与受限 PATH 两次启动解压出的 EXE。对照板本地 DFM 失败 0 项，窄线板 1 项。两份报告均写出并读回，修复副本从 0.10 到 0.15 mm。重启后找到同一份待验证副本，页面错误 0。
3. 断网 Windows 11 Enterprise LTSC 评估版来宾（26100.1742，普通权限）用本机 tar 解压只读介质中的同一 ZIP。来宾核对了 ZIP 的字节数、SHA-256、主程序及两块板。未挂接网卡，非回环活动接口为 0。PATH、已安装应用清单未发现所查的 Node、Git、开发和 EDA 工具，未发现所查的 AI 密钥环境变量。来宾与宿主机的 EXE 哈希一致。
4. 在来宾内用全新配置启动解压后的 EXE，第一次完成两板 DFM，导出 2 份 JSON 和 2 份 Markdown 报告，保存窄线修复副本。第二次由最近工程进入修复历史，只有 1 条记录，状态仍为待验证，修复线宽 0.15 mm，板图哈希与第一次相同。两次退出码均为 0，页面错误 0，两个原始练习板哈希均未改变。
5. 使用已有的 Windows 测试镜像和独立可写盘，桌面显示评估许可已过期。首次预热卡在系统启动阶段，最终使用 2 个虚拟 CPU 与 4 GB 内存，完整流程在同一轮新启动中重跑。未更改许可或系统时间。没有重装 Windows，也未覆盖联网下载、SmartScreen、手工双击启动或其他 Windows 版本。试用版未做代码签名。

来宾、宿主机和 KiCad 原生检查中的修复板图 SHA-256 均为 `5330d5942a9b4e3fe98f2283c207c15618236e506d071cf5f4fc0616e98fdcb5`。原生 DRC 在有 EDA 工具的宿主机独立执行。无工具时只保存待验证副本。该版本未作为公开 Release 发布，也未统计真实同学的试用结果。

## 复现

在独立 Windows 工作副本中安装锁文件依赖。下列本机命令按顺序运行，浏览器测试需要 Chrome 和 Edge。

~~~powershell
npm.cmd ci
npm.cmd run desktop:pack -- --fresh
$env:CIRCUILAB_TEST_PACKED_DEMO = '1'
npm.cmd test
npm.cmd run test:ui
npm.cmd run test:studio
npm.cmd run test:mentor
npm.cmd run test:vehicle-ui
npm.cmd run test:desktop
npm.cmd run test:desktop -- --packed
$env:CIRCUILAB_PACKED_WEB = '1'
$env:CIRCUILAB_MENTOR_BROWSER = 'msedge'
npm.cmd run test:mentor
npm.cmd run test:portable
# 原封不动复验上次生成的 ZIP 和旁边的校验文件
npm.cmd run test:portable -- --recheck
~~~

原生验收需要相应的 CLI，必要时设置 `KICAD_CLI_PATH` 或 `JLCEDA_CLI_PATH`。嘉立创需要可用的后台运行环境。首次生成基准板可能需要联网查询器件库。下面的生成命令可省略并改用本地已有的对应基准运行目录，勿传入个人工程。

~~~powershell
node test/live-mentor-kicad.mjs
node test/live-mentor-kicad-matrix.mjs
node benchmarks/run.mjs mentor-opamp opamp-acquisition
$analog = Get-ChildItem tmp/benchmarks -Filter 'mentor-opamp-*' -Directory |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
node test/live-mentor-jlc-matrix.mjs (Join-Path $analog.FullName 'opamp-acquisition/board')
node benchmarks/run.mjs mentor-usb usb-c-power
$power = Get-ChildItem tmp/benchmarks -Filter 'mentor-usb-*' -Directory |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
node test/live-mentor-native.mjs (Join-Path $power.FullName 'usb-c-power/board')
~~~
