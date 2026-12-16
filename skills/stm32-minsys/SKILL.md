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
