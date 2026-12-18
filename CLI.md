# CircuiLab CLI 使用说明

在仓库根目录运行，Node.js 22.18 或更高。先用 start-circuilab.bat 启动配套桌面版。命令行通过 127.0.0.1 连接本机桌面端，按行输出 JSON。模型密钥留在桌面端。调用 design 会向选定的模型服务发送需求并可能计费，嘉立创只在后台运行。

```powershell
node scripts/circuilab.mjs doctor
node scripts/circuilab.mjs providers
node scripts/circuilab.mjs design --provider deepseek --layers 2 --effort low --show --prompt "DIP40 STM32F103C8T6 最小系统，外部 3V3，SWD，复位，8MHz 晶振和去耦，56×21mm"
node scripts/circuilab.mjs watch TASK_ID
node scripts/circuilab.mjs check TASK_ID
```

- 用 design 返回的 id 替换 TASK_ID。也可以执行 status TASK_ID 单次查询。
- 多个同名供应商用 --profile 指定 providers 返回的编号。未指定时优先采用当前启用项，不自动切换到其他账号。--layers 支持 2 或 4，--effort 支持 low、medium、high。--show 将新任务切到主画布一次。
- 只创建独立工程。没有外部工程路径、覆盖写入、直接指定 API Key、上传或下单选项。命令行不接受任意板图脚本。
- design 返回排队号后由桌面端继续执行。watch 只观察，不会重新提交。失败或取消返回退出码 2。参数、网络或验收失败返回 1。若任务等待审批或暂停，请回到桌面端确认。
- check 读取本次任务保存的原生 DRC、飞线与回读记录，并通过本机服务重新校验当前修订的 SHA-256 和工程快照。它不会重新启动嘉立创。只有完成状态、原生检查通过、零 DRC、零飞线、回读成功和哈希一致才能通过。仍须人工审阅引脚定义、供电、电容与晶振选型。
