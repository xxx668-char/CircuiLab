// Use library names, never a free-form role or a rail-like net alone, as pin evidence.
export const supplyPin = name => /^(?:[ADP]?V(?:DD|CC)|VDDIO|VBAT|VREG|VIN|VOUT|VREF\+?|VUSB|V\+)(?:[_-]?\d+|A|D)?$/i.test(String(name??'').trim())

// Validate the model's optional placement preferences after pin normalization.
// Never infer or rewire a net from a proximity hint. Board locks are independent.
export function resolvePlacementHints(parts) {
  const refs = new Map(parts.map(c => [c.ref, c]))
  const notes = []
  const errors = []
  for (const c of parts) {
    if (c.nearPin == null) continue
    const host = refs.get(c.near)
    const nets = Object.values(c.pins)
    const shared = host && host !== c && Object.values(host.pins)
      .some(net => net && net !== 'GND' && nets.includes(net))
    // A clock, a ferrite or a crystal load capacitor can have an affinity
    // to a component. Only an IC bypass capacitor uses a supply-pin anchor.
    const isCap = /^C\d/.test(c.ref)
    const explicit = /去耦|旁路|bypass|decoupl/i.test(c.role ?? '')
    const isBypass = isCap && (explicit || (/^U\d/.test(c.near ?? '') &&
      !/(?:晶振|负载电容|复位|crystal|xtal|reset)/i.test(c.role ?? '')))
    if (!isBypass) {
      delete c.nearPin
      if (!shared) delete c.near
      notes.push({ref:c.ref, code:'PLACEMENT_HINT_SIMPLIFIED',
        ...(shared ? {near:host.ref} : {})})
      continue
    }
    const pin = ['string','number'].includes(typeof c.nearPin) ? String(c.nearPin).trim() : ''
    const net = host && Object.hasOwn(host.pins, pin) && host.pins[pin]
    const pinName=host?.pinNames?.[pin]
    const ldoPin=/^(?:V?I|V?O|IN|OUT)$/i.test(pinName) && /稳压|LDO|regulator|1117/i.test(host?.device+' '+host?.role)
    if (!shared || !/^U\d/.test(host.ref) || !net || net === 'GND' || !(supplyPin(pinName)||ldoPin) ||
        !nets.includes(net) || !nets.includes('GND')) {
      errors.push(c.ref)
      continue
    }
    if (typeof c.nearPin === 'string') c.nearPin = pin
  }
  if (errors.length) {
    throw Error(errors.slice(0,10).join('、') + ' 的 nearPin 必须指向 near 芯片上同网的供电脚。共 ' +
      errors.length + ' 处，请核对供电脚编号，不要改动电气连接来满足布局。')
  }
  return notes
}
