---
name: stm32-minsys
title: STM32 最小系统 / Minimum system
description: 核对供电、启动、时钟和下载接口。
tags: ["STM32","SWD","BOOT0"]
triggers: ["最小系统","NRST","STM32F103","HSE","晶振"]
---
### Supply / 供电
按具体料号与封装逐脚列出 VDD、VDDA、VBAT、VSS、VSSA。核对每组 VDD/VSS 就近的 100 nF 旁路，电源入口放 10 µF 储能。VDDA 单独就近放 100 nF，按手册核对模拟滤波、参考电压和备用电源接法。标明每颗电容对应的引脚，检查回地环路。

### Reset and boot / 复位与启动
核查 NRST 上拉和对地电容构成的 RC 复位，结合内部上拉、上电斜率和调试器复位能力核算时间常数。F103 从 Flash 启动时可用 10 kΩ 下拉 BOOT0，确认其他启动脚或选项字节。

### Clock and debug / 时钟与调试
使用 8 MHz 无源晶振时紧靠 OSC_IN、OSC_OUT，负载电容分别接地。用 CL ≈ C1×C2/(C1+C2) + Cstray 复核负载与起振裕量。外壳脚按封装图处理。SWD 四线引出 VTref、GND、SWDIO、SWCLK，另留 NRST 测点。核对排针方向和固件复用。

### Physical reference / 实物基准
- STM32F103C8T6 的芯片封装是 LQFP48，塑封本体 7 × 7 mm，引脚间距 0.5 mm。按原厂 §6.9 核对 1 脚与焊盘方向。开发板引出的 40 针属于模块接口。来源：[ST DS5319](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf#page=98)。
- 经典 Blue Pill 实物采用两侧各一排 20 针的排针、短边 Micro USB 和独立 4 针 SWD 接口。外接排针合计 44 针（20 + 20 + 4，不计 BOOT 跳帽或 USB 触点）；SWD 参考顺序为 3V3、SWDIO、SWCLK、GND。网表连通后，再按参考板的具体版本逐脚比对两侧顺序、电源与地、针距、排距和边缘位置。来源：[STM32-base 实物图和引脚表](https://stm32-base.org/boards/STM32F103C8T6-Blue-Pill)。
- 写有 DIP40 的新板先确认目标是自定义模块还是与指定开发板兼容。兼容设计以具体版本引脚图、实物与尺寸图为准。自定义 USB-C 方案单独记录接口、插拔净空、板框和 40 针映射。另一个版型可参考 [RobotDyn 机械尺寸图](https://stm32-base.org/assets/pdf/boards/original-dimensions-STM32F103C8T6-RobotDyn_Black_Pill.pdf)。
- 出图前用顶视图核对双排针位置、接口朝外、SWD 与复位可达、位号和 1 脚可读。原理图连通与 DRC、封装尺寸与方向、装配预览分别记录证据；缺少可靠尺寸或供应商模型时，将该项标为未验证。
