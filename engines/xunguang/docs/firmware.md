# 光电循迹车的控制程序与固件验证

首车把同一份 `firmware/control.c` 编译为桌面控制库和 STM32F407VG 裸机固件。桌面模式调用本机 C 函数。固件模式由 Unicorn 执行 ARM 指令，读取仿真的传感器信号，再从虚拟引脚的方向和脉冲计算左右轮命令。两种模式都使用同一套动力学和独立的赛道评测。

## 准备开发环境

在 Windows x64 项目源码根目录打开 PowerShell。已验证的 Python 版本为 3.13 x64。首次准备只写本仓库的 `.local/fw`，不改系统 Python、环境变量、注册表和原工程。可先运行只读检查。

```powershell
python -I -B scripts/prepare-fw.py --check
```

新电脑缺少工具时执行以下命令。程序通过 HTTPS 从 PyPI 文件站获取下表两个 wheel，核对固定 SHA-256 和大小后在临时目录展开，再核对运行文件并按包整体移入目标目录。已有包只校验。完整检查需遍历约 1.5 万个文件，请等到两个包都显示 `verified` 或 `installed`。

```powershell
python -I -B scripts/prepare-fw.py
```

离线电脑可把下列两个未改名的 wheel 放到单独的本机目录，再用 `python -I -B scripts/prepare-fw.py --wheels .\wheels`。若已有包校验失败，保留现场，先检查是否有更新、权限问题或安全软件隔离记录。工具不会自动覆盖异常文件。

| 项目和对应版本 | 必须使用的文件 | SHA-256 |
| --- | --- | --- |
| [Zig 0.14.1](https://pypi.org/project/ziglang/0.14.1/#files) | `ziglang-0.14.1-py3-none-win_amd64.whl` | `e4f7e089a44d5ce34181853a90cdb8456e63c6640f5d44b844a117055326c375` |
| [Unicorn 2.1.4](https://pypi.org/project/unicorn/2.1.4/#files) | `unicorn-2.1.4-cp37-abi3-win_amd64.whl` | `d7107500c64ce5c168fbff6bef9485b5db1350050036f4cea568650cf8bdbdf5` |

准备脚本固定使用本地工具目录。运行和构建支持 `XG_FW_ROOT` 指定单独的可信工具目录，其中 `tool/ziglang/zig.exe`、`arm/unicorn` 与可写的 `cache` 位置需保持一致。不要指向下载的未知工程。Python 绑定和底层模拟器的授权范围需分开检查，重新分发前核对 [Unicorn 引擎许可](https://github.com/unicorn-engine/unicorn/blob/2.1.4/COPYING) 及 Zig 附带的第三方组件许可。交付工程包不包含上述工具。

## 从源码复测

以下命令不会启动烧录器、连接开发板或控制实物。新建独立的输出目录，避免覆盖先前结果。

```powershell
$work = Join-Path '.local\fw' ([guid]::NewGuid().ToString('N'))
python -B -m firmware.build --out $work --speed 0.25 --gain 0.16
if ($LASTEXITCODE -ne 0) { throw '固件构建失败' }
python -B -m firmware.validate --directory $work --evidence (Join-Path $work 'waveforms.json') --fault-builds
if ($LASTEXITCODE -ne 0) { throw '波形回放失败' }
node --test --test-concurrency=1 test/firmware-controller.test.js
```

- `--speed` 使用 m/s，范围 0.12 至 0.34。软件界面使用 mm/s，正式赛道测试固定在 250 mm/s。`--gain` 允许 0.08 至 0.25，默认 0.16。
- `build.json` 记录构建命令、编译器版本、引脚、参数、输入文件及产物摘要。复用前比对当前源码、交付目录、可信编译缓存和二进制，失败即停止。当前缓存属于本机信任范围，摘要不能代替独立的发行者签名。
- `follower.elf` 和 `follower.bin` 使用同一内存布局。构建与回放核对 Flash 范围、初始栈、复位向量以及两个文件的对应关系。`control.dll` 是桌面对照版本。交付后在其他电脑复测时，按[离线复现说明](reproduce.md)重新编译。
- 波形回放含 54 个输入时帧，检查单侧探头、直行、左右差速、丢线降速、停车、恢复、周期和双通道 PWM。附加的三份异常映像分别验证引脚复用错误、分频错误、一路恒低另一路恒高。故障映像仅在临时目录编译，不修改项目源码或写入可信缓存。
- 54 个输入时帧与赛道的 9 次基准加 45 次扰动是两套独立验证。软件内选择目标固件后可重跑赛道。命令行离线重跑请使用 `scripts/reproduce.py`。

## 软件模型的引脚约定

| 逻辑功能 | 约定 |
| --- | --- |
| 左到右五路数字输入 | PD0、PD1、PD2、PD3、PD6，物理低电平对应黑色，传给算法的有效位为 1 |
| 左右轮方向 | PD8、PD9 为左轮，PD10、PD11 为右轮 |
| 左右轮 PWM | PB0 和 PB1，按 TIM3 CH3 与 CH4 的 AF2 复用模型运行 |
| 时钟与采样 | 16 MHz 时钟，SysTick 每 10 ms 运行一次，PWM 周期 1 ms |
| 链接范围 | 固件使用 1 MiB Flash、128 KiB 主 SRAM，不涉及其他存储区 |

## 证据边界

`arm.py` 执行交付 ELF 的复位程序和中断处理指令。项目仅建模所用的 GPIO、SysTick、RCC 使能位与 TIM3 配置。时间由固定步进推进，PWM 边沿按 compare 值与预装载时刻重建，使用每个 10 ms 周期最后 6 ms 的边沿求占空比。报告中的纳秒时间是虚拟时间。真实 CPU 周期、总线竞争、中断延迟、时钟误差和电平变化未实测。Renode 适配保留在单独入口，默认结果来自 Unicorn。

控制器按五路 10 mm 间距和 120 mm 参考轮距设计，速度换算使用估计的驱动特性。没有编码器速度闭环。轮距、电机或供电改变时须复测，不能从目标速度推断实车速度。支架和探头仍需核实供应商尺寸及反射特性。

表中映射只说明当前软件和虚拟环境。开发板修订与跳线占用、传感器极性和电平、驱动待机控制、堵转电流、制动与故障保护都需要另作实物核验。当前固件未完成独立硬件急停与安全上电验证。`verifiedOnHardware`、`hardwareVerified` 与 `cycleAccurate` 均保持 false。
