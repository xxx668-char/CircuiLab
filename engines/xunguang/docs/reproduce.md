# 离线核验与重新运行

交付包内的 `guide.pdf` 和 `guide.html` 可直接阅读。核验程序不会下载安装软件、连接设备、烧录或启动电机。输出 `hardwareTested` 固定为 false。以下命令在 Windows 64 位 PowerShell 中运行，使用 Python 3.13。

## 核验文件

收到陌生来源的 ZIP 时，先从可信的循光工坊版本运行核验程序。不要直接执行未知附件中的脚本。打开可信应用的源码目录，将第一行的文件名换成实际 ZIP 的位置。

```powershell
$bundle = '.\小车工程.zip'
python -I -B scripts/reproduce.py $bundle
```

如果发送者另外提供了整个 ZIP 的 SHA-256，可以追加 `--sha256` 和 64 位摘要。核验通过代表所有文件的大小和散列值都与清单一致。若清单和文件同时被替换，仅靠包内清单无法确认来源。

程序直接读取 ZIP，不把文件解压至磁盘。也可以将路径换成已解压、尚未修改的工程目录，根目录内应有 `manifest.json` 和 `project.json`。额外、缺失或重复文件、符号链接和危险路径均会被拒绝。ZIP 最多支持 4096 项、单文件 64 MiB、解压后合计 256 MiB。目录模式不使用外部 ZIP 摘要。

## 重建固件

只有需要复跑时才配置外部工具。首次核验只依赖 Python 标准库。重建需要 Windows 版 Zig 0.14.1，虚拟主控还需要匹配 Python 的 Unicorn 2.1.4。命令假设工具放在应用源码目录的 `.local\fw`，也可将 `XG_FW_ROOT` 指向其他可信的绝对目录。工具目录要在交付包之外，且可写入独立的临时构建目录。

```powershell
$env:XG_FW_ROOT = (Resolve-Path '.\.local\fw').Path
Test-Path "$env:XG_FW_ROOT\tool\ziglang\zig.exe"
Test-Path "$env:XG_FW_ROOT\arm\unicorn"
python -I -B scripts/reproduce.py $bundle --rebuild
```

收到自己导出的、已核实可信的工程时，也可以在解压目录中使用包内的同一脚本，先将外部工具目录设为绝对路径，再把 `$bundle` 设为 `'.'`。不要把工具安装到解压目录。程序核对当前源码与包内版本，按 `project.json` 的速度和增益重新编译。每次使用空编译缓存，比较新产物和交付 ELF、BIN 的 SHA-256。只使用本次编译的宿主 DLL，不加载用户提供的 DLL。

## 重跑软件与固件试验

要复核整套 250 mm/s 的验收记录，请运行 `python -I -B scripts/reproduce.py $bundle --strict`。该模式要求原包已含两种完整试验、故障对照、单次轨迹、固件回放和装配证据。核验程序比较两种控制方式的 54 项工况和 4 项反例及对照的采样摘要，并重新执行目标固件波形检查，逐帧比对两份保存的试跑数据。只核对装配报告和几何数据一致性，不重建 STEP。普通模式允许缺失旧报告时新增试验，`matched=null` 表示没有旧结果可比。

```powershell
python -I -B scripts/reproduce.py $bundle --algorithm
python -I -B scripts/reproduce.py $bundle --mcu
python -I -B scripts/reproduce.py $bundle --algorithm --mcu
```

每种命令都先核验和重新编译。算法模式使用宿主 C 控制程序。固件模式由 Unicorn 执行 Cortex-M4 指令，读取约定的 GPIO、定时与 PWM 外设模型，经动力学求解再更新传感器。芯片外围仅覆盖目标工程用到的部分，时序和实车性能另测。

优先重跑已记录的同类试验。没有该类记录时，250 mm/s 工程运行 9 次基准和 45 次扰动，其他速度运行单次 S 弯。后一情况 `matched` 与 `identicalTrace` 显示 null，表示没有旧记录可供比较。故障试验要求错误版本被检出且对照通过。调参只在独立标定赛道上比较，不自动覆盖原设计。

## 单独复核竞赛训练

只复核训练时，使用下列命令。它要求包内有 `training/training.json`。同样需要可信的 Zig 和 Unicorn。

```powershell
python -I -B scripts/reproduce.py $bundle --training
```

程序按整车尺寸、控制参数和装配指标独立编译训练版 `race.elf` 和桌面控制器。六类赛道各跑 3 种初始偏移和 5 组扰动，桌面与虚拟 ARM 各 90 场。复核程序比较重建产物、训练报告、各场输入与输出及轨迹摘要、保存的采样记录，并核对工程索引中已有的训练结果。速度必须为 250 mm/s，探索性试验不计入该验收。训练控制器使用虚拟编码器和角速度读数，未模拟实际总线时序。

`--strict` 在包内含训练时自动追加以上核验。若仅有训练索引或部分文件但缺少报告，会拒绝通过。旧包没有训练记录时沿用基础套件，此时通过只覆盖基础验收。需要强制同时验收两套结果时，使用 `--strict --training`。复跑请选与交付包源码版本一致的可信核验程序。

## 读取结果

- `integrity` 表示包内文件完整。只有核验操作时，`rebuilt` 为 false，`runs` 为空。
- 顶层 `rebuilt` 表示基础固件 `follower.elf`、`follower.bin` 已独立重建且与原件匹配。单独使用 `--training` 时顶层仍为 false。
- `training.rebuilt` 对应训练固件。`training.matched` 为一致的双端配对数，合格复核应为 90。`training.passed` 为两端合计通过场数，`training.total` 为 180。缺少整个 `training` 字段表示未完成该项复核。
- `runs` 分列本次运行的模式、测试集、场数、是否通过和原记录对比。只跑过单次试验，不代表 54 场全验收。
- `ok` 为 true 且退出码为 0 才表示请求的检查全部通过。原记录本身失败、复跑结果或输入不匹配时保留失败状态。先核查工具和源码版本，再查设计参数、测点、种子与日志。
