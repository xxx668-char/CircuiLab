# PCB Agent v1 contracts

The desktop task scheduler still owns approvals, project locks, revision commits, and the existing snapshot evidence. The model receives a concise request, paged labels and opaque references, and bounded observations.

## Envelope schemas

- [pcb.task.v1](../core/agent/schemas/pcb.task.v1.json) identifies the task and snapshot. The inspection tool adds aggregate counts and paged targets.
- [pcb.gate.v1](../core/agent/schemas/pcb.gate.v1.json) records format, geometry and native EDA status. `passed` requires all three. Up to ten findings include a stable code, severity, target, actual or required values when measured, and a hint. `violation_total` covers the full count.
- [pcb.error.v1](../core/agent/schemas/pcb.error.v1.json) reports input, environment, gate, conflict and internal failures.
- [pcb.rollback.v1](../core/agent/schemas/pcb.rollback.v1.json) reports the restored snapshot and transaction. References are task-scoped, server-issued and opaque.

## Model tool arguments

| Tool | Model arguments |
| --- | --- |
| `pcb_inspect` | Optional `kind` (`component`, `net`, `pad`) and `offset`. Use `next_offset` for the next page. |
| `pcb_apply_plan` | `snapshot_ref` and a nonempty `plan` of up to 16 instructions. |
| `pcb_verify` | `snapshot_ref` of the current candidate. |
| `pcb_rollback` | `snapshot_ref` and optional `transaction_id` from the current task. |

| Repair instruction | Fields after `op` |
| --- | --- |
| `move` | Component `target_ref`, same-net pad `toward_ref`, and `distance_mm`. The backend computes the displacement and follows existing traces. |
| `set_width` | Net `target_ref` and `width_mm`. |
| `add_via` | Two same-net, opposite-layer pad references `target_ref` and `to_ref`; optional `width_mm`. The backend computes the via position and runs the existing copper checks. |
| `reroute_net` | Net `target_ref`, optional `width_mm` and `layer` (`TOP` or `BOTTOM`). |

An apply request receives one initial attempt and up to three further repair attempts. A rejected batch leaves the prior snapshot selected and reports an empty committed diff. A verified batch reports counts of changed board elements and before/after decoupling measurements. At budget exhaustion the task publishes its latest verified snapshot, or retains the original when there is no verified candidate.

The existing layout advisory at 3 mm is reported as `DECOUPLING_DISTANCE`. It remains a warning alongside native ERC, DRC and connectivity evidence. Native verification unavailable returns an unavailable check and prevents Agent publication. The separate manual editor retains its existing workflow.

The [Harness adapter](../adapters/harness/README.md) is a thin loopback scaffold with one read/verify tool bound to a local project. Real Harness loading remains unverified.

## Windows acceptance

On the unchanged USB-C power, STM32 minimum-system and TLV9001 acquisition fixtures, native ERC, DRC and unconnected counts were all zero. All three passed `pcb_inspect` followed by `pcb_verify`.

The STM32 board returned `DECOUPLING_DISTANCE` at `U1.9` (5.314 mm). Moving C4 toward that supply pin by 0.10 mm reduced the measured distance to 5.214 mm. The existing headless JLCEDA rebuild refreshed derived copper fills on the isolated copy, and the candidate passed native DRC with zero violations and zero ratlines. A batch with the same move and an invalid target retained the original snapshot and SHA-256. An explicit rollback restored the original selection.

```powershell
node benchmarks/run.mjs contract-v1
node test/live-pcb-agent-contract.mjs tmp/benchmarks/<run-directory>
```

Use the run directory printed by the first command. The script checks schema validity, the expected warning, the accepted diff and the rollback.
