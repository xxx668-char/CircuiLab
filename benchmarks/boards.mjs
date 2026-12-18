// Fixed board definitions, independent of the model and the routing result.
// XY coordinates are in mm relative to the board center.
const part = (ref, part, x, y, role, pins, extra = {}) => ({
  ref, part, x, y, role, pins, ...extra,
});
const pair = (ref, id, x, y, role, a, b, extra) => part(ref, id, x, y, role, {1: a, 2: b}, extra);
const header = (...args) => pair(args[0], 'C492401', ...args.slice(1));
const bypass = (ref, x, y, net, near) =>
  pair(ref, 'C14663', x, y, '100 nF X7R bypass', net, 'GND', {near});

export const cases = [
  {
    id: 'usb-c-power',
    powerNets: ['VBUS', '3V3', 'GND'],
    distances: [
      {pin: 'U1.1', caps: ['C1.1']},
      {pin: 'U1.5', caps: ['C2.1']},
      {pin: 'J1.A5', target: 'R1.1'},
      {pin: 'J1.B5', target: 'R2.1'},
    ],
    design: {
      name: 'USB-C 5 V to 3.3 V',
      width: 40, height: 24, layers: 4, innerPowerNet: '3V3', stitchGnd: true,
      fixedSize: true,
      parts: [
        part('J1', 'C165948', -17, 0, 'USB-C 5 V sink', {
          A1B12: 'GND', A4B9: 'VBUS', A5: 'CC1', B5: 'CC2',
          B4A9: 'VBUS', B1A12: 'GND', 1: 'GND', 2: 'GND', 3: 'GND', 4: 'GND',
        }, {edge: 'left', rotation: 90, group: 'USB-C input'}),
        pair('R1', 'C23186', -7, -7, '5.1 kΩ Rd on CC1', 'CC1', 'GND', {group: 'USB-C input'}),
        pair('R2', 'C23186', -7, 7, '5.1 kΩ Rd on CC2', 'CC2', 'GND', {group: 'USB-C input'}),
        part('U1', 'C51118', 1, 0, 'AP2112K-3.3', {1: 'VBUS', 2: 'GND', 3: 'VBUS', 4: '', 5: '3V3'}, {group: 'Regulator'}),
        pair('C1', 'C15850', -2, -4, '10 µF input reservoir', 'VBUS', 'GND', {near: 'U1', group: 'Regulator'}),
        pair('C2', 'C15850', 4, 4, '10 µF output reservoir', '3V3', 'GND', {near: 'U1', group: 'Regulator'}),
        header('J2', 14, 2, '3.3 V output', '3V3', 'GND', {group: 'Output'}),
      ],
    },
  },
  {
    id: 'stm32-minsys',
    powerNets: ['3V3', 'GND'],
    distances: [
      {pin: 'U1.9', caps: ['C3.1', 'C4.1', 'C5.1', 'C6.1']},
      {pin: 'U1.24', caps: ['C3.1', 'C4.1', 'C5.1', 'C6.1']},
      {pin: 'U1.36', caps: ['C3.1', 'C4.1', 'C5.1', 'C6.1']},
      {pin: 'U1.48', caps: ['C3.1', 'C4.1', 'C5.1', 'C6.1']},
    ],
    design: {
      name: 'STM32F103C8T6 minimal system',
      width: 38, height: 30, layers: 2, fixedSize: true,
      parts: [
        part('U1', 'C8734', 0, 0, 'STM32F103C8T6 LQFP48', {
          1: '3V3', 5: 'OSC_IN', 6: 'OSC_OUT', 7: 'NRST', 8: 'GND', 9: '3V3',
          23: 'GND', 24: '3V3', 34: 'SWDIO', 35: 'GND', 36: '3V3',
          37: 'SWCLK', 44: 'BOOT0', 47: 'GND', 48: '3V3',
        }, {group: 'MCU'}),
        part('Y1', 'C5181478', -7, 0, '8 MHz crystal, CL 12 pF',
          {1: 'OSC_IN', 2: 'GND', 3: 'OSC_OUT', 4: 'GND'}, {near: 'U1', group: 'Clock', rotation: 180}),
        pair('C1', 'C18220909', -7, 3, '18 pF C0G clock load', 'OSC_IN', 'GND', {near: 'Y1', group: 'Clock'}),
        pair('C2', 'C18220909', -7, -3, '18 pF C0G clock load', 'OSC_OUT', 'GND', {near: 'Y1', group: 'Clock'}),
        bypass('C3', -6, -2, '3V3', 'U1'),
        bypass('C4', -4, -6, '3V3', 'U1'),
        bypass('C5', 6, 5, '3V3', 'U1'),
        bypass('C6', -4, 6, '3V3', 'U1'),
        pair('C7', 'C15850', -14, 0, '10 µF bulk', '3V3', 'GND', {near: 'J1', group: 'Power'}),
        pair('C8', 'C14663', -8, -6, '100 nF reset', 'NRST', 'GND', {near: 'U1', group: 'Reset and boot'}),
        pair('R1', 'C25804', -9, -9, '10 kΩ NRST pull-up', '3V3', 'NRST', {near: 'U1', group: 'Reset and boot'}),
        pair('R2', 'C25804', 6, 9, '10 kΩ BOOT0 pull-down', 'BOOT0', 'GND', {near: 'U1', group: 'Reset and boot'}),
        header('J1', -15, 2, 'Regulated 3.3 V input', '3V3', 'GND', {group: 'Power'}),
        header('J2', 13, 3, 'SWDIO and SWCLK', 'SWDIO', 'SWCLK', {group: 'Debug'}),
        header('J3', 13, -3, 'SWD ground and reset', 'GND', 'NRST', {group: 'Debug'}),
      ],
    },
  },
  {
    id: 'opamp-acquisition',
    powerNets: ['3V3', 'GND'],
    distances: [{pin: 'U1.5', caps: ['C2.1']}],
    design: {
      name: 'TLV9001 non-inverting acquisition',
      width: 34, height: 20, layers: 2, fixedSize: true,
      parts: [
        part('U1', 'C398363', 0, 0, 'TLV9001IDBVR non-inverting gain of two',
          {1: 'OUT', 2: 'GND', 3: 'FILTERED', 4: 'FEEDBACK', 5: '3V3'}, {group: 'Gain stage'}),
        header('J1', -13, 0, 'Signal and return', 'IN', 'GND', {group: 'Input'}),
        pair('R1', 'C21190', -8, 0, '1 kΩ input low-pass', 'IN', 'FILTERED', {group: 'Input'}),
        pair('C1', 'C14663', -4, -3, '100 nF input low-pass', 'FILTERED', 'GND', {near: 'U1', group: 'Input'}),
        pair('R2', 'C25804', 4, -4, '10 kΩ feedback', 'OUT', 'FEEDBACK', {near: 'U1', group: 'Gain stage'}),
        pair('R3', 'C25804', 1, -6, '10 kΩ gain reference', 'FEEDBACK', 'GND', {near: 'U1', group: 'Gain stage'}),
        bypass('C2', 0, 4, '3V3', 'U1'),
        header('J2', 13, 0, 'Output and return', 'OUT', 'GND', {group: 'Output'}),
        header('J3', 9, 6, 'Regulated 3.3 V input', '3V3', 'GND', {group: 'Power'}),
      ],
    },
  },
];
