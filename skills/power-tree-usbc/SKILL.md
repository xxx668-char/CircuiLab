---
name: power-tree-usbc
title: USB-C 电源树 / Power tree
description: 从 Type-C 受电端到 LDO 和 DC-DC 的供电检查。
tags: ["USB-C","LDO","DC-DC"]
triggers: ["TYPE-C","USBC","电源树","VBUS","CC1","AMS1117","稳压"]
---
### Sink / 受电端
普通 USB-C 受电口的 CC1、CC2 分别使用独立 5.1 kΩ 下拉到 GND。正反插都要核对 CC 和 VBUS。根据源端宣告或 PD 协商确认取电预算，避免默认按最大电流设计。

### Conversion / 变换与保护
画出 VBUS 到各负载的路径。多路供电检查反灌，核对限流、浪涌、ESD、输入滤波电容及插入冲击。按稳压器手册核对输入输出电容的有效容值和 ESR。LDO 用 (Vin−Vout)×Iout 估算损耗，结合热阻和环境温度检查结温及压差。DC-DC 缩小开关热环路，反馈远离 SW 节点。

### Return path / 回流
列出每段峰值电流、长度、铜厚、温升和压降。1 oz 外层与内层分别核算线宽，复核焊盘颈缩和换层过孔。保持地平面连续，检查电容负端到地引脚的回路。
