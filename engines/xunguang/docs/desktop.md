# 循光工坊 Windows 桌面版

这是 Windows x64 本地开发构建。请从项目根目录运行 `dist/XunGuang-win32-x64/XunGuang.exe`。启动时请保留同级 DLL、资源文件及 `resources/app`。双击无需先运行 Node 服务。

## 使用

1. 在首页选择「本地规则」与「仅规划」，输入“从零做一辆光电循迹小车，预算 330 元”。
2. 输入“将探头前移 10 mm”。确认 V2 的探头前伸变为 60 mm。
3. 关闭软件，重新启动并从「最近项目」打开同一设计。点击「运行检查」。固件回放和仿真需要工程工具。
4. 打开「制作指导书」，使用「导出工程」选择 ZIP 保存位置。ZIP 中的 `guide.pdf` 可离线阅读。未执行的测量仍需单独验证。

本机版本在仓库的 `.local/desktop/personal/` 下分别保存窗口资料、项目、缓存和默认导出目录。浏览器服务与桌面版使用不同数据目录。新构建只替换软件代码，原有工程继续保留。若移动程序到其他可写目录，应保留整个程序文件夹。独立运行时改用程序旁的 `xg-local/personal/`，不会自动导入此前的项目。

## 离线构建与验收

准备 Node.js 22.18+、锁定的 npm 依赖，以及匹配的 Windows x64 Electron 45.7.0 运行时 ZIP。打包脚本读本机 Electron 缓存，或由进程环境变量 `XG_ELECTRON_ZIP` 指定本地文件。脚本校验预先登记的 ZIP 摘要，仅复制代码和明确列出的资源。若需要另一运行时，先核实其来源与摘要再更新登记。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run desktop:pack
npm.cmd run desktop:smoke
npm.cmd run desktop:smoke -- --full
```

- 安装 npm 依赖时，若本地缓存不全则需访问 npm 服务。其余命令使用已具备的本机工具。
- 重新打包前先退出当前版本。目标中存在未知程序或运行时已变更时，打包会停止。前一份代码保留在 `.local/desktop/stage-*/previous/`。
- 基础测试会隐藏启动两次打包后的程序。第一次通过页面创建光电小车并修改安装尺寸，第二次读取数据库恢复同一工程，打开指导书，触发实际下载并检查 ZIP 内文件的大小与 SHA-256。测试独立使用 `.local/desktop/smoke-<随机 ID>/`，不读取个人项目。
- 全链测试还会执行机械回读、编译、算法仿真、指令级固件仿真和故障验证。结果见每轮目录的 `result.json` 与 `verified.zip`。独立复跑方法见[工程包复测](reproduce.md)。
- 无界面测试允许软件 WebGL。其通过情况不能代表不同显卡的性能、线上大模型的可用性或实物跑车结果。

## 部署边界

- 页面运行在限于本机回环地址的服务上。桌面端禁止渲染进程直接使用 Node，使用隔离上下文、沙盒、导航限制和权限拒绝策略。离线 PDF 由隐藏的独立渲染器禁用 JavaScript 后生成。普通模式弹出系统保存对话框，测试模式将文件保存至对应测试目录。
- 工具链依赖 Python 3.13、CadQuery、Zig 与 Unicorn 等。仓库内的开发构建默认使用现有的 `.local/fw`。可以在启动进程前设置 `XG_FW_ROOT`、`XG_PYTHON` 和 `XG_CAD_PYTHON` 指向已核验的工具。图形界面与 PDF 输出无需外部 Chrome 或 Node。构建脚本不安装开发工具、拷贝本机账号、上传资料或发布软件。
- 本机构建未完成代码签名、第三方资产分发核查和干净 Windows 机器上的完整工具链验证。公开分发前，需复查运行时、依赖和固件工具的许可与版本，移除使用后产生的个人数据。

桌面工程参考 [Electron 应用分发](https://www.electronjs.org/docs/latest/tutorial/application-distribution)、[安全建议](https://www.electronjs.org/docs/latest/tutorial/security)、[PDF 输出](https://www.electronjs.org/docs/latest/api/web-contents#contentsprinttopdfoptions)及[下载管理](https://www.electronjs.org/docs/latest/api/download-item)。
