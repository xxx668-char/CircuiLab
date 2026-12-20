// ST DS5319 Rev 20, Figure 8 (pinout) and section 6.9 (package).
export const stm32PackageSource = 'https://www.st.com/resource/en/datasheet/stm32f103c8.pdf'
export const stm32Model = /(?<![A-Z0-9])STM32F103C8T6(?:TR)?(?![A-Z0-9])/i
export const dip40Pitch = 2.54
export const dip40Spacing = 15.24
const pinNames = [
  'VBAT', 'PC13', 'PC14', 'PC15', 'PD0', 'PD1', 'NRST', 'VSSA', 'VDDA', 'PA0', 'PA1', 'PA2',
  'PA3', 'PA4', 'PA5', 'PA6', 'PA7', 'PB0', 'PB1', 'PB2', 'PB10', 'PB11', 'VSS_1', 'VDD_1',
  'PB12', 'PB13', 'PB14', 'PB15', 'PA8', 'PA9', 'PA10', 'PA11', 'PA12', 'PA13', 'VSS_2', 'VDD_2',
  'PA14', 'PA15', 'PB3', 'PB4', 'PB5', 'PB6', 'PB7', 'BOOT0', 'PB8', 'PB9', 'VSS_3', 'VDD_3',
]
const lqfp48 = /\bLQFP[-_ ]?48(?!\d)/i
const mcuPackage=/(?:LQFP|TQFP|QFN|(?:U|W)?BGA|WLCSP|TSSOP)/i
const connectorPackage=/(?:HDR|HEADER|CONN|SOCKET|USB)|排针|排母|连接器/i

export function isConnectorPackage(footprint,ref){
  return connectorPackage.test(footprint||'')||(/^[JPH]\d/.test(ref)&&!mcuPackage.test(footprint||''))
}

export function isStm32F103Chip(item){
  const label=item?.manufacturerPart?.trim()||item?.name?.trim().split(/\s/)[0]||''
  return /^STM32F103C8T6(?:TR)?$/i.test(label)&&
    lqfp48.test(item.footprint||'')&&item.pins?.length===48
}
const header = /HDR-TH|PinHeader_1x20|单排直插/i
const headerDrill = { C50981: 1.2 }
const ordered = (parts) => parts.slice().sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }))
const gpio = /^P[ABCD](?:[0-9]|1[0-5])$/
const signalPin = { SWDIO: 34, SWCLK: 37, USB_DM: 32, USB_DP: 33, HSE_IN: 5, HSE_OUT: 6, NRST: 7, BOOT0: 44 }
const alternate = { 3: /^OSC32_IN$/, 4: /^OSC32_OUT$/, 5: /^OSC_IN$/, 6: /^OSC_OUT$/ }

// The plan proves selected part and symbol metadata. Physical dimensions are
// measured separately from placed pads and again from the delivered board.
export function dip40Contract(parts, catalog) {
  const mcus = parts.filter(p => {
    const item = catalog.find(d => d.part === p.part)
    return stm32Model.test(item?.manufacturerPart || item?.name || '')
  })
  if (mcus.length !== 1) throw Error('DIP40 模块须使用一颗 STM32F103C8T6 主控')
  const [mcu] = mcus
  const item = catalog.find(d => d.part === mcu.part)
  if (!lqfp48.test(item.footprint || mcu.footprint || '') || item.pins.length !== 48)
    throw Error(mcu.ref + ' STM32F103C8T6 需要 LQFP-48，DIP40 是模块的插接接口')
  checkF103PinMap(mcu,item)
  const rows = ordered(parts.filter(p => header.test(p.footprint || '') && Object.keys(p.pins).length === 20))
  if (rows.length !== 2 || rows.some(p => p.fixed || p.locked || p.edge ||
    Array.from({ length: 20 }, (_, i) => i + 1).some(n => !Object.hasOwn(p.pins, n))))
    throw Error('DIP40 需要两条 20 脚单排直插排针，拒绝四条 10 脚或双排贴片座')
  return { mcu: mcu.ref, rows: rows.map(p => p.ref), drills: expectedDrills(rows) }
}

export function checkF103PinMap(mcu,item){
  const pins = new Map(item.pins.map(p => [String(p.pinNumber), String(p.pinName || '').trim().toUpperCase()]))
  for (const [i, name] of pinNames.entries()) {
    const num = i + 1
    const actual = pins.get(String(num)) || ''
    if (actual !== name && !actual.startsWith(name + '-') && !actual.startsWith(name + '/') && !alternate[num]?.test(actual))
      throw Error(mcu.ref + '.' + num + ' 原理图引脚应为 ' + name + '，器件库为 ' + (actual || '未提供'))
    const net = mcu.pins[num]?.toUpperCase() || ''
    const expected = gpio.test(net) ? pinNames.indexOf(net) + 1 : signalPin[net]
    if (expected && expected !== num)
      throw Error(mcu.ref + '.' + num + ' 接到 ' + net + '，应使用 ' + mcu.ref + '.' + expected)
  }
}

const expectedDrills = (rows) => Object.fromEntries(rows.filter(p => Object.hasOwn(headerDrill, p.part))
  .map(p => [p.ref, headerDrill[p.part]]))

const tolerance = 0.02
const close = (a, b) => Math.abs(a - b) <= tolerance
const vector = (a, b) => [b.x - a.x, b.y - a.y]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1]
const cross = (a, b) => a[0] * b[1] - a[1] * b[0]
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const mm = (n) => +n.toFixed(3)

function bank(pads, ref, count) {
  const orderedPads = pads.filter(p => p.ref === ref).sort((a, b) => Number(a.num) - Number(b.num))
  if (orderedPads.length !== count || orderedPads.some((p, i) =>
    String(p.num) !== String(i + 1) || !Number.isFinite(p.x + p.y)))
    throw Error(ref + ' 需要连续、唯一的 ' + count + ' 个实际焊盘')
  return orderedPads
}

function line(pads, pitch, ref) {
  const delta = vector(pads[0], pads.at(-1))
  const length = Math.hypot(...delta)
  if (!close(length, (pads.length - 1) * pitch))
    throw Error(ref + ' 实际焊盘脚距应为 ' + pitch + ' mm')
  const axis = delta.map(n => n / length)
  for (const [i, p] of pads.entries()) {
    const step = vector(pads[0], p)
    if (!close(dot(step, axis), i * pitch) || !close(cross(step, axis), 0))
      throw Error(ref + '.' + p.num + ' 的脚序或 ' + pitch + ' mm 脚距不符合要求')
  }
  return { axis, center: mid(pads[0], pads.at(-1)), pitch: mm(length / (pads.length - 1)) }
}

// Pads use the board-view coordinate system, X right and Y down.
export function checkDip40Pads(contract, pads) {
  const cpu = bank(pads, contract.mcu, 48)
  if (cpu.some(p => p.layer !== 'TOP' || p.drill !== 0))
    throw Error(contract.mcu + ' LQFP-48 需要 48 个顶层贴片焊盘')
  const sides = Array.from({ length: 4 }, (_, i) => line(cpu.slice(i * 12, i * 12 + 12), 0.5, contract.mcu + '.' + (i * 12 + 1)))
  for (const [i, side] of sides.entries()) {
    const across = vector(side.center, sides[(i + 2) % 4].center)
    if (!close(cross(side.axis, sides[(i + 1) % 4].axis), -1) ||
      !close(dot(side.axis, across), 0) || cross(side.axis, across) > -7 || cross(side.axis, across) < -10)
      throw Error(contract.mcu + ' LQFP-48 四边、引脚旋向或封装跨度不符')
  }
  const rows = contract.rows.map(ref => {
    const padsInRow = bank(pads, ref, 20)
    for (const p of padsInRow) {
      if (p.layer !== 'ALL' || p.plated === false || p.slot || !(p.drill > 0 && p.drill < Math.min(p.w, p.h)))
        throw Error(ref + '.' + p.num + ' 需要有铜环的圆形金属化通孔')
      const expected = contract.drills?.[ref]
      if (expected && !close(expected, p.drill))
        throw Error(ref + '.' + p.num + ' 钻孔实测 ' + mm(p.drill) + ' mm，器件库要求 ' + expected + ' mm')
    }
    return { ref, pads: padsInRow, ...line(padsInRow, dip40Pitch, ref) }
  })
  const [first, second] = rows
  const offset = vector(first.center, second.center)
  if (!close(dot(first.axis, second.axis), -1) || !close(dot(first.axis, offset), 0) ||
    !close(Math.abs(cross(first.axis, offset)), dip40Spacing))
    throw Error('DIP40 两排必须对齐、反向编号，实测排距应为 ' + dip40Spacing + ' mm')
  if (cross(first.axis, offset) >= 0)
    throw Error('DIP40 两排的 1 脚方向相对板面镜像')
  const mcuPins = new Map()
  for (const p of cpu) {
    if (!p.net) continue
    if (!mcuPins.has(p.net)) mcuPins.set(p.net, [])
    mcuPins.get(p.net).push({ pad: p.num, signal: pinNames[Number(p.num) - 1] })
  }
  return {
    ok: true, package: 'LQFP-48', mcu: contract.mcu, mcuPitchMm: sides[0].pitch, rowSpacingMm: mm(Math.hypot(...offset)),
    rows: rows.map((row, ri) => ({ ref: row.ref, pitchMm: row.pitch,
      pins: row.pads.map((p, i) => ({ pin: ri * 20 + i + 1, pad: p.num, drillMm: mm(p.drill),
        net: p.net || '', mcuPins: mcuPins.get(p.net) || [] })) })),
  }
}

export function inspectDip40Board(board) {
  const chips = board.components.filter(c => stm32Model.test(c.manufacturerPart || c.value || '') || c.part === 'C8734')
  const rows = ordered(board.components.filter(c => header.test(c.footprintLabel || c.footprint || '') || c.part === 'C50981')
    .filter(c => board.pads.filter(p => p.ref === c.ref).length === 20))
  if (chips.length !== 1 || rows.length !== 2)
    throw Error('DIP40 需要能识别出一颗 STM32F103C8T6 和两条 20 脚单排排针，请核对板图器件与料号')
  const chip = chips[0]
  const footprint = chip.footprintLabel || chip.footprint
  if (footprint && !/^[0-9a-f]{16,32}$/i.test(footprint) && !lqfp48.test(footprint))
    throw Error(chip.ref + ' STM32F103C8T6 需要 LQFP-48')
  return checkDip40Pads({ mcu: chips[0].ref, rows: rows.map(c => c.ref), drills: expectedDrills(rows) }, board.pads)
}
