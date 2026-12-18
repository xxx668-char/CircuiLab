# DeepSeek Harness adapter scaffold

The plugin registers only `pcb_run_task`. Local HTTP transport and authorization have regression coverage. Loading the plugin in a real DeepSeek Harness host is unverified.

1. Start CircuiLab on loopback with `CIRCUILAB_HARNESS_TOKEN` set to an independently generated token of at least 32 characters. Set `CIRCUILAB_HARNESS_PROJECT_ID` to the ID of an already opened project.
2. In the Harness process, set `CIRCUILAB_HARNESS_URL` to the CircuiLab origin, such as `http://127.0.0.1:4317`. Pass the same token through its environment.
3. Point the Harness patch at the local `index.ts` entry. `pcb_run_task` accepts `inspect` or `verify` for the configured project. The backend returns the v1 evidence. Geometry, native EDA access, and board writes stay with the existing CircuiLab workbench.

[Harness tool authoring guide](https://deepseek-harness.github.io/deepseek-harness/en/develop/basic/tool)
