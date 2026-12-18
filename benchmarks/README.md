# Native PCB benchmarks

From the repository root on Windows with Node.js 22.18+ and JLCEDA Pro CLI installed:

~~~powershell
npm.cmd ci
node benchmarks/run.mjs review
~~~

The runner sends each fixed design in [boards.mjs](boards.mjs) through schematic generation, placement, routing, native PCB DRC, and reopen verification. No model account or API key is needed. JLCEDA may read its catalog to verify the fixed part numbers. A successful lookup is cached under the ignored `tmp/benchmarks/` directory. Set `CIRCUILAB_BENCH_FRESH_CATALOG=1` to refresh it. A second positional argument selects one board for diagnosis. Use all three boards when comparing results.

| Board | Circuit | Layers | Fixed size |
| --- | --- | ---: | ---: |
| `usb-c-power` | USB-C 5 V sink, independent CC pull-downs, AP2112K-3.3 output | 4 | 40 × 24 mm |
| `stm32-minsys` | STM32F103C8T6, regulated 3.3 V input, HSE, reset, BOOT0, SWD | 2 | 38 × 30 mm |
| `opamp-acquisition` | TLV9001, 3.3 V supply, RC input filter and non-inverting gain of two | 2 | 34 × 20 mm |

Each run has its own ignored directory and writes `metrics.json` after each board. A failed gate returns a nonzero exit code. An unavailable check is recorded as `null`. Review the individual records for each board.

- ERC is CircuiLab's schematic rule check. Native DRC and ratlines come from JLCEDA Pro. The count of open networks comes from CircuiLab's continuous copper geometry check. Logical pin-to-net assignments are compared against the reopened PCB pads.
- Track length includes all copper line segments on all routed layers. The via count includes stitching vias. Minimum width is measured separately for each listed supply and ground net from the reopened board.
- Decoupling is the pad-center distance from a power pin to the nearest eligible bypass cap pad in the fixture. USB-C CC distances are measured to the corresponding resistor pads. These distances do not measure copper return-loop impedance.
- The comparison requires three boards, successful gates, and a measurable gain with no regression in the tracked metrics. An absent measurement blocks acceptance.

Compare two complete runs with `node benchmarks/compare.mjs BEFORE.json AFTER.json`. GitHub Actions runs the unit suite on Windows. Native verification requires the local JLCEDA installation.

## Electrical references

- [USB Type-C specification](https://www.usb.org/document-library/usb-type-cr-cable-and-connector-specification-release-24)
- [AP2112 datasheet](https://www.diodes.com/assets/Datasheets/AP2112.pdf)
- [STM32F103C8 datasheet](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf), [ST hardware design guidance AN2586](https://www.st.com/resource/en/application_note/an2586-stm32-hardware-design-guidelines-stmicroelectronics.pdf)
- [TLV9001 datasheet](https://www.ti.com/lit/ds/symlink/tlv9001.pdf)

The fixtures have no fabrication, power-on, thermal, EMC, firmware, or analog accuracy measurements.
