# 循光工坊 · 光电循迹小车机械评审模型

## 适用范围

本模型用于软件装配评审。文件中的 `fabricationReady` 始终为 `false`。收到 STEP 或 STL 后，先核对下表的参数来源，实物和工艺确认前请勿直接加工。

| 项目 | 依据与限制 |
| --- | --- |
| 主控外形 | 参考 [ST UM1472 Rev 9 第 15 页](https://www.st.com/resource/en/user_manual/um1472-discovery-kit-for-stm32f407-mcus-stmicroelectronics.pdf#page=15) 的 97 × 66 mm 外形。板厚、排针、器件外形、安装支承和 USB 插拔空间均需复核。没有给开发板钻孔。 |
| 车架 | 3 mm 底板，圆角半径 9 mm。底板下表面距轴心 10 mm，侧边距轮胎内侧 5 mm。所有支承、固定方式和孔隙为预估。 |
| 传感器 | 预留 66 × 14 mm 光电板，五路测点横向间距 10 mm。默认测点距地 5 mm。实际测距、阈值、响应方向、反射率和标定高度需验证。 |
| 动力 | 两个 16 × 28 × 16 mm 的减速电机包络，轴直径占位 3 mm，双路驱动板包络 24 × 24 mm。轮轴连接、支座、扭矩和电气余量待核。 |
| 负载 | 48 × 68 × 18 mm 电池包络。420 g 是质量预算。重心和偏航惯量用矩形包络和分项质量估算，未建模线束或紧固件，不能作为实际称量结果。 |

车辆原点在两驱动轮轴心连线中点的地面投影。向前为 X 正向，向左为 Y 正向，向上为 Z 正向，单位为毫米。轮径改变时以车轮落地为先，重新计算底盘高度、前探头定高柱及尾轮座。探头前移时底板前缘、过孔、安装柱与传感器同步更新。

## 修改与重建

编辑工程包内 `params.json` 的三个数值。保留旧目录，输出到另一个未创建的目录。

| 字段 | 初值 | 本结构支持的范围 |
|---|---:|---:|
| wheelDiameter | 60 | 54–70 mm |
| trackWidth | 120 | 116–160 mm |
| sensorOffset | 50 | 40–80 mm |

重建需要 Node.js 22.18 以上及 CadQuery 2.8.0。参考环境为 Windows x64、Python 3.13。以下 PowerShell 命令在解压后的机械包根目录运行。已有受信任的 CadQuery 环境时可直接指定 Python 绝对路径，跳过安装。

```powershell
python -m venv .venv
$env:XG_CAD_PYTHON = (Resolve-Path .venv/Scripts/python.exe).Path
& $env:XG_CAD_PYTHON -m pip install -r source/requirements.txt
node source/export.js params.json next-review
```

`geometry.json` 保存参数计算出的实体中心、尺寸、颜色、通孔、测点及估算信息。源文件 `source/design.js` 和 `source/build.py` 可重建几何。[CadQuery 格式说明](https://cadquery.readthedocs.io/en/latest/importexport.html) 解释了 STEP、STL 等交换格式的边界，外部 CAD 原生特征与编辑历史不在本次交付范围。

## 核验导出

- `review.step` 是有颜色的整车评审装配。逐件读回实体，检查有效性、外形尺寸、绝对位置、体积和通孔中心截面。包围盒相交时再计算精确公共体积。接触面允许零间隙。若存在实体相交，拒绝这次输出。
- `deck-review.stl` 与 `sensor-post-review.stl` 是底板、探头定高柱的评审网格，后者需两件。STL 不附带单位，按毫米导入。两个网格下表面均位于 Z=0。读回检查三角片、封闭性、方向、体积及外形。
- `checks.json` 保存 CAD 工具版本、各项读回结果及其余文件的 SHA-256。变更输入后须重新计算并保留旧报告。STEP 写出时带时间戳，重建比较几何结果，原包完整性按文件校验值判断。
- 上述检查没有模拟支架变形、插头拔插、操作可达性、线束弯曲、轮胎磨损、整车跌落和制造公差。测绘确认所有接口后再另行审定加工图。
- `drawing.svg` 为底盘顶视及 13 孔坐标表。按毫米显示，尺寸标注取到 0.001 mm，精确坐标见 `geometry.json`。
