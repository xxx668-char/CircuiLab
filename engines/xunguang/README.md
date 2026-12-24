# 循光工坊

在 Windows 上从一句话开始设计光电循迹小车。把一份设计规格用于机械装配、C 控制器、STM32 目标固件、虚拟赛道和离线制作指导书。项目独立运行，不读写 CircuiLab 或其他 PCB 项目。

**当前版本为 1.5.0-rc.1，本机软件候选版。** 本地规则可离线运行。两类在线模型的正式验收和干净 Windows 部署尚未通过，实车、加工、供电及传感器标定未核实。[查看本机实测记录](docs/verification.md)


## 第一次使用

1. 保留完整程序文件夹，在本机双击 `dist/XunGuang-win32-x64/XunGuang.exe`。本机构建依赖现有开发工具。工程和对话保存在本机。
2. 在「本地规则」和「自动验证」下输入“从零做一辆光电循迹小车，预算 300 元”。未给出的约束沿用首车假设，选型、报价和加工条件需要复核。Enter 发送，Shift + Enter 换行。
3. 打开「机械装配」，点击部件查看尺寸，切换俯视或拆解。输入“把探头前移 10 mm”会生成新版。顶部版本菜单可以回到原设计。
4. 在「仿真验证」切换桌面算法与目标固件，查看光电信号、横向偏差、速度和轮指令。试跑展示计算过程，回放读取记录。默认 250 mm/s 才执行正式的 54 次验收。
5. 在桌面算法下点击「自动调参」。系统在独立标定赛道上比较原值和最多三个候选。接受建议会另存版本。运行两套验证后输入“比较版本”，助手只列出本项目同尺寸、同速度且验证文件仍可复核的记录。
6. 打开「制作指导书」查看物料、结构、接线、程序与排障。点击「导出工程」得到 ZIP。用可信工作台源码执行下面的严格复测。若只完成部分验证，导出的资料仍可用来审阅，不能通过整套验收。


## 开发与复测

本机使用 Node.js 24、Python 3.13 x64、Chrome、CadQuery 2.8.0、Zig 0.14.1 和 Unicorn 2.1.4。浏览器服务只监听回环地址。首次配置按 [CAD 环境](cad/README.md) 和 [固件工具链](docs/firmware.md) 准备，浏览器模式的 PDF 需要 Chrome。

```powershell
npm.cmd ci --ignore-scripts
python -I -B scripts/prepare-fw.py --check
npm.cmd start
```

浏览器访问 http://127.0.0.1:4386 。测试使用独立临时项目。测试输出默认在 `.local` 与 `dist/Acceptance`。重复运行验收会更新该目录内同名交付件。

```powershell
npm.cmd test
npm.cmd run test:ui
npm.cmd run test:accept
$sha = (Get-Content dist/Acceptance/metrics.json -Raw -Encoding utf8 | ConvertFrom-Json).zipSha256
python -I -B scripts/reproduce.py dist/Acceptance/XunGuang-Follower.zip --sha256 $sha --strict
npm.cmd run desktop:pack
npm.cmd run desktop:smoke -- --full
```

### 规划与权限

- 本地规则解析有限的中文需求，允许轮距、轮径、探头位置、速度、控制增益、预算和打印条件。当前仅支持双轮差速循迹小车这一结构族。未知模块和实物操作不会自动执行。
- Codex CLI、Gemini Neon 和 HTTPS 兼容 API 均是可选适配器，实际可用性见测试记录。CLI 使用本机登录，Codex 型号可通过 `XG_CODEX_MODEL` 指定。兼容服务从进程环境读取 `XG_API_BASE`、`XG_MODEL`、`XG_API_KEY`。本应用没有凭据保存页。
- 选在线模型后，输入、当前参数和最近最多四条消息摘要会发送至对应服务。请先去除隐私信息。自动遮盖仅覆盖常见凭据和路径。回复必须符合规格，模型没有直接写工程的接口。系统不代购、烧录或上电。明确的“继续”和“比较版本”直接查询本地记录。
- `npm.cmd run test:live -- codex agy` 会实际调用已选模型并消耗额度。每个模型需要通过 12 条固定需求和至少 2 条陌生需求。连续两次服务错误后停止该通道。

### 工程结构

| 目录 | 职责 |
| --- | --- |
| `web/`、`desktop.cjs` | 工作台、参数化预览、仿真与回放、交互式指导书 |
| `server.js`、`core/` | 模型意图、规则校验、版本、断点、报告对比和离线导出 |
| `cad/` | 参数、零件、装配、STEP 和 STL 回读 |
| `firmware/` | 共享 C 控制器、ARM 目标、虚拟 GPIO 与定时器 |
| `sim/` | 传感器、动力学、独立裁判、扰动和反例 |
| `scripts/`、`test/` | 构建与证据校验、UI、桌面及软件集成测试 |

进一步阅读 [桌面程序](docs/desktop.md)、[复测与校验](docs/reproduce.md)、[仿真模型和冻结规则](sim/README.md)、[固件外设覆盖](docs/firmware.md)。
