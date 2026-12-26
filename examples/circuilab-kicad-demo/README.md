# CircuiLab 入门示例：检查一条走线

**工程导师开发版 · 无需模型账号。** 解压完整目录后用桌面版打开 `circuilab-demo-narrow.kicad_pcb`，保留同名的 `.kicad_pro` 练习规则。点工作台的「工程导师」或在 DFM 结果中定位线宽问题。预览里应只有 DEMO_NET 的一段线由 0.10 mm 加宽到 0.15 mm。点击「确认并保存副本」，重启后从最近工程打开原板，在「工程导师 → 修复副本」查看记录。未运行原生检查时应显示待验证。可以导出学习报告或在副本上撤销。

**Development build.** Open the narrow board in the desktop app with its matching project file alongside it. Choose Engineering Mentor (工程导师), preview one change from 0.10 to 0.15 mm, and save a copy. Reopen the original from Recent and select 修复副本 to find the same copy. The bundled 0.127 mm minimum is for this exercise only. Recheck with KiCad CLI before drawing conclusions. The original stays unchanged.

浏览器单独上传板图时无法读取旁边的规则文件。缺少工程规则或 CLI 时仍可练习和保存，原生验证保持待处理。学习报告含本地板图信息，向他人反馈时请优先复制「预览脱敏反馈」里的文字。

这是一对专门为演示编写的合成 KiCad 板图。45 × 35 mm、两层、两个焊盘、一条属于 `DEMO_NET` 的顶层走线。不含第三方封装库、供应商料号、密钥或私人项目数据。不是可投产设计。

1. 使用 Windows x64 便携版时解压整个目录，双击 `CircuiLab.exe`。使用源码时，从 CircuiLab 源码目录运行 `npm.cmd ci` 和 `npm.cmd start`，用浏览器打开 <http://127.0.0.1:4317>。源码需要 Node.js 22.18 或更新版本。已能打开 CircuiLab 的话直接从下一步开始。
2. 在启动台打开 `circuilab-demo-ok.kicad_pcb`。如果文件出现在任务附件上，点「载入画布」。在工作台点「AI 副驾」，模型选「本地几何检查」，模式选「只读诊断」。输入「检查 DEMO_NET 的走线与焊盘」并点「运行」，无需登录模型账号或填写 API 密钥。也可用工作台搜索框把检查范围限定在 DEMO_NET。
3. 打开「交付与 DFM」，运行检查。正常板走线宽 0.20 mm，通过线宽检查。再打开 `circuilab-demo-narrow.kicad_pcb` 重复检查。两板只有走线宽度不同，0.10 mm 会低于内置的 0.127 mm 最低值，预期标为失败。
4. 取消「包含嘉立创原生 Gerber」和原生 STEP（若显示），点「生成本地交付包」。在项目的 `exports/pack-…/` 下可查看 DFM 报告、BOM/CPL、装配图和 `manifest.json`。示例没有真实选型，BOM 不可下单。导出失败板仅用于查看诊断，不代表板子可投产。

**已验证：** CircuiLab v0.6.0 的本地服务成功导入两份板图并按 `DEMO_NET` 数到一条走线。正常板 DFM 8 项通过，偏细板 7 项通过、1 项失败；两份都能导出本地报告，已核对文件及清单 SHA-256，源板未改。正常板在 KiCad CLI 10.0.8 的原生 DRC 中报告 0 项违规、0 项未连接。验证使用的是本地服务接口，不是 Windows 桌面界面；未打样或验证制造结果。
