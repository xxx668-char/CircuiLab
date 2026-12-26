# Engineering Mentor · 试用版说明

**Local preview · 本地验收版** — 1.0.0-rc.2, Windows x64. This build has no public download yet. The [public v0.9.2 release](https://github.com/xxx668-char/CircuiLab/releases/tag/v0.9.2) predates Engineering Mentor.

## English

- Open a supported KiCad or JLCEDA Pro board and locate an individual problem on the canvas. Read the measurement and review rule before making a change.
- Preview a local fix and confirm the exact changes on a separate copy. The original stays open. Reopen the same project after restarting to verify, export a lesson report or undo.
- No API key is needed for these steps. A model is used only if you select a follow-up question in the mentor. Preview and copy a short feedback summary if you choose to share it.
- Seven repair categories have native checks on controlled KiCad and JLCEDA Pro cases. When routing through a previously filled copper area, use the explicit JLCEDA refill and check action. A missing tool or project context leaves a copy pending. Verify the circuit and manufacturing requirements independently.

[Try the lesson](ENGINEERING_MENTOR.md) · [Verification and limitations](MENTOR_VERIFICATION.md) · [Contributing](../CONTRIBUTING.md)

## 中文

- 在工作台的“工程导师”中选择问题，定位到单个图元，先看实测值、规则依据与适用范围。
- 确认差异后只生成独立副本。重启后重新打开原记录，在“修复副本”中继续补验、导出学习报告或撤销。
- 以上步骤无需模型账号。只有主动点选追问才会调用已配置的模型。反馈摘要由本人预览、复制和决定是否公开。
- 两种格式各使用受控案例验收七类修复。嘉立创含铺铜的板图可选择重铺铜并补验。缺少工具或匹配的工程条件时保留待验证状态。投板前仍需核对功能及工艺。
- 给首次试用的同学准备了[简明说明](MENTOR_TRIAL.txt)，便携版解压后也可直接阅读 EXE 旁的 `START-HERE.txt`。

## 维护与试用证据

| 项目 | 可复查材料 | 待补证据 |
| --- | --- | --- |
| 代码许可和维护角色 | [仓库许可证](../LICENSE)、[早期便携包 PR](https://github.com/xxx668-char/CircuiLab/pull/1) | 申请人本人核对账号、维护权限和所提交的身份资料 |
| 发布与构建 | [历史发布](https://github.com/xxx668-char/CircuiLab/releases)、[Windows 测试记录](https://github.com/xxx668-char/CircuiLab/actions/workflows/ci.yml) | 本地变更尚未推送，等待同一提交的 CI 及获准发布后的匿名下载复验 |
| 教学与修复 | [本地验收](MENTOR_VERIFICATION.md)、[维护步骤](MAINTAINER_WORKFLOW.md) | 干净 Windows、独立学生与硬件开发者复测 |
| 社区参与 | [公开问题](https://github.com/xxx668-char/CircuiLab/issues)、[自愿反馈表](../.github/ISSUE_TEMPLATE/mentor.yml) | 暂无可引用的首轮独立试用数据，完成率与维护用时改善均未知 |

### 自愿试用记录

按版本、测试日期和任务分别登记。学生任务是找出窄线并在重启后解释尚缺的检查。开发者任务是复核一条有权查看的真实发现，决定是否应用修复，确认撤销后原图不变。工程留在试用者本机。

只汇总获准分享的结果。分别记录反馈人数、独立完成人数、问题总数、复现数、修复数和已复测数。若样本只有自愿反馈者，注明分母范围。公开引用前需获得同意。没有反馈时保持“未知”。
