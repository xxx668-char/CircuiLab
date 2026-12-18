# CircuiLab v0.7.7 · 干净 Windows 验收

On a fresh Windows 11 virtual machine, the publicly downloaded v0.7.7 ZIP matched the published SHA-256 and launched offline. Both bundled KiCad boards produced local DFM reports with the expected results, without an API key.

## 测试环境 / Test environment

- 日期为 2026-12-18。系统为全新 Windows 11 Enterprise LTSC 评估版虚拟机，版本 `10.0.26100.1742`，使用本地普通账户。
- 来宾系统未安装 Node.js、Git、KiCad、嘉立创专业版或模型 CLI。使用系统自带的 `curl.exe`、`certutil.exe` 和 `tar.exe` 完成下载、校验和解压。
- 启动的是解压目录里的 `CircuiLab.exe`。从启动到检查和导出，来宾网络均已断开，模型账号和 API Key 均未配置。
- 本次覆盖便携版启动、随包示例板、本地 DFM 和离线报告导出。原生 ERC、DRC、Gerber、STEP 和浏览器下载触发的 SmartScreen 提示未纳入本次验收。

## 匿名下载与 SHA-256 / Anonymous download and checksum

从公开 Release 下载 Windows x64 便携 ZIP 和独立校验文件，全程无需登录 GitHub。ZIP 为 **162,021,168 字节**。来宾系统在解压前运行 `certutil.exe -hashfile`，得到与公开校验文件相同的 SHA-256。[v0.7.7 Release](https://github.com/xxx668-char/CircuiLab/releases/tag/v0.7.7) · [Windows ZIP](https://github.com/xxx668-char/CircuiLab/releases/download/v0.7.7/CircuiLab-win32-x64-v0.7.7.zip) · [SHA-256 文件](https://github.com/xxx668-char/CircuiLab/releases/download/v0.7.7/CircuiLab-win32-x64-v0.7.7.zip.sha256)

```text
b08f7633724ad6663a1be7b9dab257563c71d028c1217574e1f016e944f77bec
```

可在空目录打开 CMD，用以下命令复验公开下载。先比较校验文件与本地计算值，确认一致后再解压。

```bat
set "BASE=https://github.com/xxx668-char/CircuiLab/releases/download/v0.7.7"
set "ZIP=CircuiLab-win32-x64-v0.7.7.zip"
curl.exe -q -fL -o "%ZIP%" "%BASE%/%ZIP%"
curl.exe -q -fLsS "%BASE%/%ZIP%.sha256"
certutil.exe -hashfile "%ZIP%" SHA256
```

```bat
tar.exe -xf "%ZIP%"
```

## DFM 检查与免密钥报告 / DFM and offline reports

从 EXE 同级的 `examples/circuilab-kicad-demo/` 分别打开两块板。进入「交付与 DFM」，检查线宽结果。关闭原生 Gerber 和 STEP 选项后，为每块板生成本地交付包。

| Board | Min. trace width | Local DFM | Local report export |
| --- | ---: | --- | --- |
| `circuilab-demo-ok.kicad_pcb` | 0.20 mm | 8 passed, 0 failed | `DFM_Report.json` and `DFM_Report.md` saved |
| `circuilab-demo-narrow.kicad_pcb` | 0.10 mm | 7 passed, 1 expected failure | `DFM_Report.json` and `DFM_Report.md` saved |

细线板命中了最小走线线宽检查，实测 0.10 mm，低于本次检查采用的 0.127 mm 下限。两块板各自在项目的 `exports/pack-*/` 下生成了 JSON 与 Markdown 报告，验收时在来宾文件系统中核对过两套文件均已落盘。

### 正常板 / Normal board

![0.20 mm 正常板的 8 项 DFM 检查通过，右侧显示已导出的 JSON 和 Markdown 报告](images/v077-clean-windows-ok-dfm.png)

### 细线板 / Narrow board

![0.10 mm 细线板触发预期的线宽错误，右侧显示已导出的 JSON 和 Markdown 报告](images/v077-clean-windows-narrow-dfm.png)

更多操作细节见[随包示例说明](../examples/circuilab-kicad-demo/README.md)。