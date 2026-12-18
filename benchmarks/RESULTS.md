# PCB quality benchmark results

Three fixed circuit plans were generated on Windows using JLCEDA Pro 4.1.126. Baseline engine commit is 6463d1d. See [run instructions and metric definitions](README.md).

| Board | ERC / DRC / opens | Track length (mm) | Vias | Minimum rail widths (mm) | Max bypass distance (mm) |
| --- | --- | ---: | ---: | --- | ---: |
| USB-C 5 V → 3.3 V | 0 / 0 / 0 → 0 / 0 / 0 | 154.952 → 145.053 | 9 → 9 | VBUS 0.160 → 0.250<br>3V3 0.360 → 0.360<br>GND 0.160 → 0.250 | 2.666 → 2.666 |
| STM32F103C8T6 | 0 / 0 / 0 → 0 / 0 / 0 | 275.469 → 275.469 | 20 → 20 | 3V3 0.160 → 0.200<br>GND 0.160 → 0.250 | 5.314 → 5.314 |
| TLV9001 acquisition | 0 / 0 / 0 → 0 / 0 / 0 | 107.145 → 107.145 | 7 → 7 | 3V3 0.360 → 0.360<br>GND 0.360 → 0.360 | 2.151 → 2.151 |

Each board kept zero native ratlines and zero pin-to-pad mapping differences, including explicitly unconnected pins. Reopen verification passed in the baseline and both accepted rounds. Ground stitching via counts remained 4, 4, 0 in table order.

## Pad-center distances

| Board | Connection | Before (mm) | After (mm) |
| --- | --- | ---: | ---: |
| USB-C 5 V → 3.3 V | U1.1 | 2.666 | 2.666 |
| USB-C 5 V → 3.3 V | U1.5 | 2.666 | 2.666 |
| USB-C 5 V → 3.3 V | J1.A5–R1.1 | 12.569 | 8.154 |
| USB-C 5 V → 3.3 V | J1.B5–R2.1 | 12.348 | 8.154 |
| STM32F103C8T6 | U1.9 | 5.314 | 5.314 |
| STM32F103C8T6 | U1.24 | 2.300 | 2.300 |
| STM32F103C8T6 | U1.36 | 3.330 | 3.330 |
| STM32F103C8T6 | U1.48 | 3.700 | 3.700 |
| TLV9001 acquisition | U1.5 | 2.151 | 2.151 |

## Accepted changes

- **Power widths.** Increase the minimum width of already-routed supply and ground tracks where continuous geometry allows it. The candidate preserves centerlines and vias. Locked tracks and explicit width requests remain excluded. Native DRC still governs acceptance, and later repair attempts skip the optional widening.
- **USB-C placement.** For a two-pin resistor tied to ground with a single matching USB-C CC pin, move the placement target partway toward that pin. This keeps room for the power fan-out and preserves explicit placement hints.

## Candidate screening

Offline screening moved both resistors as close to the USB-C connector as the placement clearance allowed. That version reduced the VBUS minimum from 0.250 mm to 0.220 mm and was dropped before native verification.

Screening a different STM32 bypass-pad placement moved some capacitors closer, but added vias or reduced the minimum ground width. Those candidates were dropped before native verification. U1.9 remains the longest measured bypass distance at 5.314 mm.

## Evidence and limits

- [Baseline measurements](baseline.json), [power width round](power-width.json), and [current measurements](current.json) are from native benchmark runs. The compare command accepts the two successive improvements with no measured regression.
- The unit suite and browser suite passed on Windows. CI runs the unit suite only, on pushes and pull requests.
- ERC covers the application rule set. Native PCB DRC and reopen readback were measured. Native schematic ERC, fabrication, power-on, voltage drop under load, analog accuracy, EMC, and firmware behavior remain unverified.
