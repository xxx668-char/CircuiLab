// No external fetch. A PDF match is an index entry, never an electrical approval.
export function partEvidence(items=[],attachments=[]){
  const docs=attachments.filter(a=>a.textExtracted&&/\.pdf$/i.test(a.name)&&Array.isArray(a.detectedParts))
  return items.map(item=>{
    const key=String(item.manufacturerPart??'').trim().toUpperCase()
    const sources=key?docs.filter(d=>d.detectedParts.some(p=>String(p).toUpperCase()===key)):[]
    const numbers=new Set((item.previewPads||[]).map(p=>String(p.num)))
    const missing=numbers.size?(item.pins||[]).filter(p=>!numbers.has(String(p.pinNumber))).map(p=>String(p.pinNumber)):[]
    return {ref:item.ref,part:item.part,mpn:item.manufacturerPart,footprint:item.footprint,pads:numbers.size||null,
      missing,heightMm:item.heightMm??null,modelLinked:item.has3DModel===true,
      documents:sources.map(({name,sha256})=>({name,sha256}))}
  })
}
