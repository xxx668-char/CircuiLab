// No external fetch. A PDF match is an index entry, never an electrical approval.
// Missing evidence is always classified as "unconfirmed", never as an error or conflict.

function analyzeMpn(rawMpn, name = '', value = '') {
  const mpn = String(rawMpn ?? '').trim()
  const upper = mpn.toUpperCase()
  if (!mpn) return { fullMpn: '', suffixStatus: 'missing_mpn', note: '缺少制造商完整型号' }
  // Common MCUs/regulators where missing package, temp or voltage suffix changes pinout or rating.
  if (/^STM32F\d{3}[A-Z]\d$/.test(upper)) {
    return { fullMpn: mpn, suffixStatus: 'missing_suffix', note: '缺少封装/温度后缀（如 T6 / U6）' }
  }
  if (/^AMS1117$/i.test(upper) || /^LM1117$/i.test(upper) || /^XC6206P$/i.test(upper)) {
    return { fullMpn: mpn, suffixStatus: 'missing_suffix', note: '缺少输出电压或封装后缀' }
  }
  if (/^(?:1N4148|SS14|SS34|LED|CAP|RES)$/i.test(upper)) {
    return { fullMpn: mpn, suffixStatus: 'ambiguous_mpn', note: '通用简称，无法唯一确定后缀与封装' }
  }
  if (name && value && upper === String(name).trim().toUpperCase() && mpn.length <= 6 && !/[-_]/.test(mpn)) {
    return { fullMpn: mpn, suffixStatus: 'missing_suffix', note: '型号可能缺少封装或公差后缀' }
  }
  return { fullMpn: mpn, suffixStatus: 'complete', note: '' }
}

function polarityKind(item) {
  const text = `${item.ref || ''} ${item.name || ''} ${item.footprint || ''} ${item.value || ''}`
  if (/^(?:D|U|Q|LED|J|Y)\d/i.test(item.ref || '') || /DIODE|LED|ELECTRO|CAP[-_ ]?POL|TAN|LQFP|QFN|SOP|SOT|AMS1117/i.test(text)) {
    return item.polarityVerified === true ? 'verified' : 'unconfirmed'
  }
  return 'not_applicable'
}

export function partEvidence(items = [], attachments = [], options = {}) {
  const docs = attachments.filter(a => a.textExtracted && /\.pdf$/i.test(a.name) && Array.isArray(a.detectedParts))
  // Detect same-name / different supplier part or MPN ambiguity across the BOM.
  const byName = new Map()
  for (const item of items) {
    const key = String(item.name || item.value || '').trim().toUpperCase()
    if (!key) continue
    if (!byName.has(key)) byName.set(key, new Set())
    byName.get(key).add(`${String(item.part || '').toUpperCase()}|${String(item.manufacturerPart || '').toUpperCase()}`)
  }

  return items.map(item => {
    const mpnInfo = analyzeMpn(item.manufacturerPart, item.name, item.value)
    const key = mpnInfo.fullMpn.toUpperCase()
    const sources = key ? docs.filter(d => d.detectedParts.some(p => String(p).toUpperCase() === key)) : []
    const numbers = new Set((item.previewPads || []).map(p => String(p.num)))
    const missing = numbers.size ? (item.pins || []).filter(p => !numbers.has(String(p.pinNumber))).map(p => String(p.pinNumber)) : []
    const nameKey = String(item.name || item.value || '').trim().toUpperCase()
    const sameNameVariants = nameKey ? (byName.get(nameKey)?.size ?? 0) : 0
    const isAmbiguous = sameNameVariants > 1 && mpnInfo.suffixStatus !== 'complete'
    const suffixStatus = isAmbiguous ? 'ambiguous_mpn' : mpnInfo.suffixStatus

    const hasConflict = missing.length > 0 || item.footprintConflict === true || item.pinConflict === true
    const hasDoc = sources.length > 0
    const hasCompleteIdentity = suffixStatus === 'complete' && /^C\d+$/i.test(String(item.part || ''))
    const pinMapStatus = !numbers.size ? 'unconfirmed' : missing.length ? 'mismatch' : 'verified'
    const polarityStatus = polarityKind(item)
    const status = hasConflict ? 'conflict'
      : (hasDoc && hasCompleteIdentity && pinMapStatus === 'verified') ? 'verified'
      : 'unconfirmed'

    const sourceEntries = [
      ...sources.map(({name, sha256}) => ({kind: 'pdf', name, sha256})),
      ...(item.source ? [{kind: 'catalog', name: item.source}] : []),
      ...(options.librarySource ? [{kind: 'catalog', name: options.librarySource}] : [])
    ]

    return {
      // Backward-compatible top-level properties
      ref: item.ref,
      part: item.part,
      mpn: item.manufacturerPart,
      footprint: item.footprint,
      pads: numbers.size || null,
      missing,
      heightMm: item.heightMm ?? null,
      modelLinked: item.has3DModel === true,
      documents: sources.map(({name, sha256}) => ({name, sha256})),
      // Structured P2 evidence fields
      status,
      identity: {
        fullMpn: mpnInfo.fullMpn,
        supplierPart: item.part || '',
        suffixStatus,
        note: isAmbiguous ? '存在同名异料号，请核对完整后缀与 C 编号' : mpnInfo.note,
        sources: sourceEntries
      },
      electrical: {
        footprint: item.footprint || '',
        pinCount: (item.pins || []).length || numbers.size || null,
        pads: numbers.size || null,
        missing,
        pinMapStatus,
        polarityStatus
      },
      visualBinding: {
        photo: {linked: Boolean(item.photoUrl || item.photoLinked), source: item.photoUrl || item.photoSource || null},
        model3d: {linked: item.has3DModel === true, source: item.model3dUuid || item.model3dSource || null},
        projectBinding: {bound: Boolean(item.footprintUuid), footprintUuid: item.footprintUuid || null}
      }
    }
  })
}

export function summarizePartEvidence(rows = []) {
  return rows.reduce((acc, row) => {
    if (row.status === 'verified') acc.verified++
    else if (row.status === 'conflict') acc.conflict++
    else acc.unconfirmed++
    acc.total++
    return acc
  }, {total: 0, verified: 0, unconfirmed: 0, conflict: 0})
}
