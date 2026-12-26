# Contributing to CircuiLab · 参与项目

Start with the [Engineering Mentor walkthrough](docs/ENGINEERING_MENTOR.md). You can reproduce the practice cases offline with no model key or EDA installation. The [local verification record](docs/MENTOR_VERIFICATION.md) separates local checks, simulated responses and native EDA runs.

## 给第一次使用的同学

1. 用[公开练习板](examples/circuilab-kicad-demo/)复现。记下软件版本、选择的操作、预期和实际结果。没有安装 KiCad 或嘉立创时，可以写“未安装”。
2. 若导师能打开，选择“预览脱敏反馈”。只复制自己核对过的摘要，可以直接用文字说明。请勿附学习报告、整份日志、配置、真实工程或包含本机路径的截图。
3. 如愿意公开分享，使用 [Issues](https://github.com/xxx668-char/CircuiLab/issues) 中的工程导师反馈表。请先查找相同问题。涉及隐私泄露或越权写入时请走[私下反馈流程](SECURITY.md)。

## Small changes with reproducible evidence

- Start a topic branch from the target branch. Use a generated board or a bundled practice board. Leave the original read-only.
- Reproduce the issue with a small failing test. For an edit, add a refusal case, verify the original and unrelated geometry, and test undo. Keep browser modules free of Node imports.
- Follow the [source setup](README.md#quick-start). Run `npm.cmd test` and the relevant tests below. Report the tool version, operating system and any skipped check. Include the before/after result without private paths.
- Read the changed files and the staged diff. Exclude output folders, model settings, credentials, personal boards and third-party material with unclear redistribution rights. Keep a human responsible for the merge and release decision.

| Change | Additional checks |
| --- | --- |
| Geometry, verification, sessions | `node --test test/mentor-engine.test.js test/mentor-native.test.js test/mentor-session.test.js` |
| Workbench or tutorial | `npm.cmd run test:mentor`, `npm.cmd run test:ui`, `npm.cmd run test:studio` |
| Portable packaging | `npm.cmd run desktop:pack -- --fresh`, `npm.cmd run test:portable`, `npm.cmd run test:desktop -- --packed` |
| EDA adapter | [Host-only checks](docs/MENTOR_VERIFICATION.md#复现) for the affected tool and an unavailable-tool regression |

See the [maintainer workflow](docs/MAINTAINER_WORKFLOW.md) for local Codex assistance, Windows automation and the evidence expected in review.
