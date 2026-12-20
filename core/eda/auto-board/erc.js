import {isConnectorPackage} from './package-fit.js'

// Deterministic checks on symbol pins, before any schematic or PCB is written.
const supply = /^(VDD|VCC|VDDA|VBAT|VSS|VSSA|GND|AVDD|AVSS|VIN|VOUT|PVDD)(?:_?\d+)?$/i;
const rail = /^(?:VBUS|\+?5V|\+?3V3|VDD|VCC|VIN|GND)$/;
const clock = /(?:OSC_?(?:IN|OUT)|HSE_?(?:IN|OUT)|XTAL\w*)/;
const ground = (net) => net === 'GND';

export function runSchematicErc(design, catalog) {
  const errors = [],
    warnings = [];
  const parts = design.parts.map((c) => {
    const item = catalog.find((i) => i.part === c.part);
    if (!item) errors.push(c.ref + ' 缺少已核验的器件库记录');
    const pins = (item?.pins ?? []).map(({ pinNumber: num, pinName }, i) => ({
      num,
      name: String(pinName ?? '')
        .trim()
        .toUpperCase(),
      net: c.pins?.[num] ?? c.nets?.[i] ?? '',
    }));
    return {
      ref: c.ref,
      text: [item?.name, item?.footprint, item?.value].join(' '),
      pins,
      connector:isConnectorPackage(item?.footprint,c.ref),
      nets: pins.map((p) => p.net),
    };
  });
  const hasGroundPart = (prefix, net) =>
    net &&
    !ground(net) &&
    parts.some(
      (p) =>
        p.ref.startsWith(prefix) && p.nets.length === 2 && p.nets.includes(net) && p.nets.includes('GND'),
    );
  const clocks = new Set();
  for (const { ref, pins, text, nets, connector } of parts) {
    const named = (re) => pins.find((p) => re.test(p.name));
    const report = (s) => errors.push(ref + ' ' + s);
    const cap = (net, pin) => {
      if (!hasGroundPart('C', net)) report(pin + ' (' + (net || 'NC') + ') 缺少到 GND 的电容 C*');
    };
    if (pins.length >= 8 || /^U\d/.test(ref)) {
      for (const p of pins) {
        if (/^(VSS|VSSA|GND|AVSS)(?:_?\d+)?$/.test(p.name) && p.net && !ground(p.net)) report(p.name + ' 未接公共地');
        if (/^(VDD|VCC|VDDA|AVDD|VIN|VBAT|PVDD)(?:_?\d+)?$/.test(p.name) && ground(p.net)) report(p.name + ' 电源短接地');
        if (supply.test(p.name) && !p.net) report(p.name + ' (pin ' + p.num + ') 电源/地未连接');
      }
    }
    const cc1 = named(/^CC1$/),
      cc2 = named(/^CC2$/);
    if (/TYPE[-_ ]?C|USB[-_ ]?C/i.test(text) || (cc1 && cc2)) {
      if (cc1?.net && cc1.net === cc2?.net) report('CC1/CC2 短接，必须分网');
      for (const [i, p] of [cc1, cc2].entries()) {
        if (!p?.net || rail.test(p.net) || !hasGroundPart('R', p.net))
          report('CC' + (i + 1) + ' 需要独立网络和到 GND 的下拉电阻 R*');
      }
    }
    const vin = named(/^(VIN|IN|VI)$/),
      out = named(/^(VOUT|OUT|VO)$/),
      gnd = named(/^GND$/);
    if (vin && out && gnd) {
      cap(vin.net, vin.name);
      cap(out.net, out.name);
      if (vin.net && vin.net === out.net) report('VIN 和 VOUT 短接');
      if (!ground(gnd.net)) report('稳压器 GND 未接公共地');
    }
    const reset = named(/^NRST$/),
      boot = named(/^BOOT0$/);
    const supplies = pins.filter((p) => /^VDD/.test(p.name));
    if (!connector && (/STM32/i.test(text) || (reset && boot && supplies.length))) {
      for (const net of new Set(supplies.map((p) => p.net))) cap(net, 'VDD');
      if (!reset?.net) report('NRST 未连接');
      const biased =
        boot?.net &&
        (ground(boot.net) ||
          parts.some((p) => {
            if (p.ref === ref || !p.nets.includes(boot.net)) return false;
            if (/^(?:J|P|H)/.test(p.ref)) return true;
            return (
              /^R/.test(p.ref) && p.nets.length === 2 && p.nets.some((n) => n !== boot.net && rail.test(n))
            );
          }));
      if (!biased) report('BOOT0 悬空，需要下拉电阻或跳线排针');
    }

    // X is also used for connectors. Exclude grounded case pads of four-pad crystals.
    const crystal =
      /^[YX]\d/.test(ref) &&
      (pins.length === 2 ||
        /XTAL|CRYSTAL|晶振|3225/i.test(text) ||
        (pins.length <= 4 && !/USB|TYPE[-_ ]?C/i.test(text)));
    const osc = pins.filter((p) => clock.test(p.name) || clock.test(p.net));
    if (crystal || osc.length) {
      const active = crystal
        ? pins.filter(
            (p) =>
              pins.length === 2 ||
              clock.test(p.name) ||
              (!/^GND|^CASE|^SHIELD/.test(p.name) && !ground(p.net)),
          )
        : osc;
      const used = active.map((p) => p.net).filter(Boolean);
      if (crystal && new Set(used).size < 2) report('晶振两端未接或短接');
      for (const net of used) {
        if (rail.test(net)) report('晶振信号短接电源 ' + net);
        else if (!clocks.has(net)) {
          clocks.add(net);
          cap(net, '晶振负载');
        }
      }
    }
    if (
      pins.length === 2 &&
      /^(?:R|C|L|FB|F|Y|X)\d/.test(ref) &&
      nets[0] !== nets[1] &&
      nets.every((n) => rail.test(n))
    ) {
      // A bypass capacitor to ground is an intentional AC path, not a DC bridge.
      if (!(ref.startsWith('C') && nets.includes('GND'))) report('无源器件跨接不同电源轨 ' + nets.join('/'));
    }
  }
  return { ok: !errors.length, errors, warnings };
}
