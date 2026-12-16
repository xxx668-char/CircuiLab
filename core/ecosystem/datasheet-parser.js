import {inflateSync} from 'node:zlib'

const MiB=1024*1024
const unique=items=>[...new Set(items)].slice(0,40)

// Scan literals once. Escaped parentheses and kerning numbers in TJ arrays
// are common in datasheets, and malformed strings must not trigger backtracking.
function textOperators(source){
  let array=false,parts=[],out=[],size=0
  for(let i=0;i<source.length&&size<65536;i++){
    if(source[i]==='['){array=true;parts=[];continue}
    if(source[i]==='('){
      let value='',depth=1
      while(++i<source.length){
        let ch=source[i]
        if(ch==='\\'){
          ch=source[++i]
          if(ch==='\r'||ch==='\n'){if(ch==='\r'&&source[i+1]==='\n')i++;continue}
          if(/[0-7]/.test(ch)){
            const oct=source.slice(i,i+3).match(/^[0-7]+/)[0]
            ch=String.fromCharCode(parseInt(oct,8))
            i+=oct.length-1
          }else ch=({r:' ',n:' ',t:' ',b:' ',f:' '})[ch]??ch
        }else if(ch==='(')depth++
        else if(ch===')'&&!--depth)break
        if(value.length<8192)value+=ch
      }
      if(depth)break
      if(array){if(parts.length<4096)parts.push(value);continue}
      parts=[value]
    }else if(array&&source[i]===']')array=false
    else continue
    if(/^\s*T[jJ]\b/.test(source.slice(i+1,i+65))){
      const line=parts.join('')
      out.push(line)
      size+=line.length+1
    }
    parts=[]
  }
  return out.join(' ')
}

export function extractPdfSummary(buffer){
  const pdf=buffer.subarray(0,20*MiB).toString('latin1')
  const empty={excerpt:'',detectedParts:[],packages:[],voltages:[],textExtracted:false,
    warning:'扫描版或加密 PDF，暂时无法提取文本'}
  if(/\/Encrypt\b/.test(pdf))return empty
  const marker=/\bstream[ \t]*(?:\r\n|\r|\n)/g
  let text='',remaining=4*MiB
  for(let i=0;i<96 && remaining>0 && text.length<65536;i++){
    const m=marker.exec(pdf)
    if(!m)break
    const start=marker.lastIndex,end=pdf.indexOf('endstream',start)
    if(end<0)break
    marker.lastIndex=end+9
    const prefix=pdf.slice(Math.max(0,m.index-2048),m.index)
    const dict=prefix.slice(prefix.lastIndexOf('<<'))
    if(/\/Subtype\s*\/Image\b/.test(dict)||end-start>2*MiB)continue
    let stream=buffer.subarray(start,end)
    if(/\/FlateDecode\b/.test(dict)){
      const limit=Math.min(remaining,MiB)
      try{stream=inflateSync(stream,{maxOutputLength:limit})}
      catch{remaining-=limit;continue}
    }else if(/\/Filter\b/.test(dict))continue
    stream=stream.subarray(0,remaining)
    remaining-=stream.length
    text+=' '+textOperators(stream.toString('latin1'))
  }
  text=text.slice(0,65536).replace(/[\s\x00-\x1f]+/g,' ').trim()
  if(!text)return empty
  const find=re=>unique((text.match(re)??[]).map(s=>s.toUpperCase().replace(/\s/g,'')))
  return {excerpt:text.slice(0,1500),textExtracted:true,warning:'',
    detectedParts:find(/\b(?:STM32|ESP32|TPS|AMS|CH340|LM|BQ|W25Q|ATMEGA|SN74|NE55|RP20)[A-Z0-9-]{1,30}\b|\b(?:ESP32|CH340|STM32)\b/gi),
    packages:find(/\b(?:LQFP|QFN|SOT|SOIC|TSSOP|SOP|TQFP|BGA|QFP)-?\d+(?:-\d+)?\b/gi),
    voltages:find(/\b\d{1,3}(?:\.\d{1,3})?\s*V\b/gi)}
}

const aliases={
  ref:['ref','refs','reference','designator','references','位号','编号','元件位号'],
  part:['part','lcsc','partnumber','lcscpart','lcscpartnumber','supplierpart','mpn','料号','型号','立创编号','嘉立创编号','器件编号'],
  value:['value','comment','description','参数','标称值','数值','值','备注','规格'],
  footprint:['footprint','package','封装','封装名称'],
  qty:['qty','quantity','count','数量','用量','个数']
}
const fields=new Map(Object.entries(aliases).flatMap(([key,names])=>names.map(name=>[name,key])))
const field=name=>fields.get(name.toLowerCase().replace(/[\s_#.-]/g,''))
function* delimited(text,sep){
  let row=[],cell='',quoted=false
  for(let i=0;i<=text.length;i++){
    const c=text[i]
    if(c==='"'){
      if(quoted&&text[i+1]==='"'){cell+='"';i++}
      else quoted=!quoted
    }else if(i===text.length||(!quoted&&(c===sep||c==='\n'||c==='\r'))){
      if(row.length<256)row.push(cell.trim().slice(0,256))
      cell=''
      if(c!==sep){
        if(row.some(Boolean))yield row
        row=[]
      }
    }else if(cell.length<256)cell+=c
  }
}
export function parseBomAttachment(text,ext){
  const rows=[]
  let count=0
  const add=entries=>{
    const row={}
    for(const [key,value] of entries){
      if(key && ['number','string'].includes(typeof value) && String(value).trim())
        row[key]=typeof value==='number'?value:value.trim().slice(0,256)
    }
    if(!Object.keys(row).length)return
    count++
    if(rows.length<200)rows.push(row)
  }
  text=text.replace(/^\uFEFF/,'')
  if(/json$/i.test(ext)){
    let data
    try{data=JSON.parse(text)}catch{return {count:0,rows,summaryText:''}}
    const items=Array.isArray(data)?data:data?.rows??data?.parts??data?.items??data?.bom??[data]
    if(Array.isArray(items))for(const item of items)
      if(item&&typeof item==='object')add(Object.entries(item).map(([k,v])=>[field(k),v]))
  }else{
    const records=delimited(text,/tsv$/i.test(ext)?'\t':',')
    const keys=records.next().value?.map(field)??[]
    for(const values of records)add(values.map((value,i)=>[keys[i],value]))
  }
  const summaryText=count?['BOM · '+count+' 行',...rows.slice(0,20).map(row=>
    Object.entries(row).map(([k,v])=>k+'='+v).join(' '))].join('\n').slice(0,1500):''
  return {count,rows,summaryText}
}

export function inspectImageAttachment(buffer,ext){
  const png=/png$/i.test(ext)
  const mime=png?'image/png':'image/jpeg'
  let width=0,height=0
  if(png && buffer.length>=24 && buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) &&
    buffer.toString('ascii',12,16)==='IHDR'){
    width=buffer.readUInt32BE(16)
    height=buffer.readUInt32BE(20)
  }else if(!png && buffer[0]===255 && buffer[1]===216){
    for(let i=2;i+4<=buffer.length;){
      if(buffer[i++]!==255)break
      while(buffer[i]===255)i++
      const marker=buffer[i++]
      if(marker===0xda||marker===0xd9||i+2>buffer.length)break
      if(marker===1||(marker>=0xd0&&marker<=0xd7))continue
      const size=buffer.readUInt16BE(i)
      if(size<2||i+size>buffer.length)break
      if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)&&size>=8){
        height=buffer.readUInt16BE(i+3)
        width=buffer.readUInt16BE(i+5)
        break
      }
      i+=size
    }
  }
  const visionReady=width>0&&height>0&&buffer.length<=4*MiB
  return {width,height,mime,visionReady,...(visionReady?{base64:buffer.toString('base64')}:{})}
}
