// Offline stdio MCP server. All quantities use the units in the field names.
const positive={type:'number',exclusiveMinimum:0}
const number=def=>({...positive,default:def})
const choice=(...values)=>({type:'string',enum:values,default:values[0]})
const tools=[],handlers=new Map()
function tool(name,description,properties,required,run){
  const inputSchema={type:'object',properties,required,additionalProperties:false}
  tools.push({name,description,inputSchema})
  handlers.set(name,input=>{
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!Object.hasOwn(properties,k)))
      throw Error('参数无效')
    const args={}
    for(const [key,schema] of Object.entries(properties)){
      const v=input[key]===undefined?schema.default:input[key]
      if(v===undefined&&!required.includes(key))continue
      if(typeof v!==schema.type||schema.enum&&!schema.enum.includes(v)||
        schema.type==='number'&&(!Number.isFinite(v)||v<=schema.exclusiveMinimum||v<schema.minimum)||
        schema.type==='string'&&(!v.trim()||v.length>120))throw Error('参数无效 '+key)
      args[key]=v
    }
    const result=run(args)
    if(Object.values(result).some(v=>typeof v==='number'&&!Number.isFinite(v)))throw Error('参数超出计算范围')
    return result
  })
}
const fmt=n=>Number(n.toPrecision(5))
tool('ipc2221_trace_width','按 IPC-2221 估算铜走线宽度、电阻、压降和损耗',
  {currentA:positive,tempRiseC:number(10),oz:number(1),layer:choice('external','internal'),lengthMm:number(20)},
  ['currentA'],({currentA,tempRiseC,oz,layer,lengthMm})=>{
    const k=layer==='external'?.048:.024
    const areaMil2=(currentA/(k*tempRiseC**.44))**(1/.725)
    const widthMil=areaMil2/(oz*1.378),widthMm=widthMil*.0254
    // Copper resistivity at 20 °C in ohm mm²/m.
    const resistanceOhm=.01724*(lengthMm/1000)/(areaMil2*.0254**2)
    const voltageDropMv=1000*currentA*resistanceOhm,powerLossMw=currentA*voltageDropMv
    return {widthMm,widthMil,areaMil2,resistanceOhm,voltageDropMv,powerLossMw,
      summary:'估算线宽 '+fmt(widthMm)+' mm，20 °C 铜阻下压降 '+fmt(voltageDropMv)+' mV。'}
  })

tool('diff_impedance','估算边耦合微带线阻抗及线间距',
  {targetOhms:number(90),dielectricH_mm:number(.2),er:number(4.2),traceWidthMm:number(.18),copperOz:number(1)},
  [],({targetOhms,dielectricH_mm:h,er,traceWidthMm,copperOz})=>{
    // TI SNLA187, edge-coupled microstrip. Invert the coupling term for S/H.
    const z0Ohms=87/Math.sqrt(er+1.41)*Math.log(5.98*h/(.8*traceWidthMm+.035*copperOz))
    if(er<1||z0Ohms<=0)throw Error('叠层参数不适用微带线近似公式')
    const coupling=(1-targetOhms/(2*z0Ohms))/.48
    const ratio=Math.max(.01,Math.min(10,-Math.log(Math.max(0,coupling))/.96))
    const gapMm=h*ratio,zDiffOhms=2*z0Ohms*(1-.48*Math.exp(-.96*ratio))
    const hint=Math.abs(zDiffOhms-targetOhms)>.01?'仅调整间距无法达到目标，请调整线宽或介质厚度。':''
    const stackupHint=hint+'外层微带，参考平面距离 '+h+' mm，Er '+er+'。请按板厂实际叠层复核间距和阻抗。'
    return {traceWidthMm,gapMm,z0Ohms,zDiffOhms,stackupHint,
      summary:'间距 '+fmt(gapMm)+' mm，差分阻抗约 '+fmt(zDiffOhms)+' Ω。'+hint}
  })

const e24=[10,11,12,13,15,16,18,20,22,24,27,30,33,36,39,43,47,51,56,62,68,75,82,91]
const series=(first,last)=>Array.from({length:last-first+1},(_,i)=>e24.map(v=>+(v*10**(first+i-1)).toPrecision(3))).flat()
const resistors=series(0,6),capacitors=series(-6,2)
const nearest=(values,target)=>values.reduce((a,b)=>Math.abs(a-target)<=Math.abs(b-target)?a:b)

// Static candidates, never a live stock or price assertion.
const catalog=[
  ['C8734','STM32F103C8T6','LQFP-48'],['C6186','AMS1117-3.3','SOT-223','basic'],
  ['C165948','TYPE-C-31-M-12','TYPE-C-16P'],['C84681','CH340C','SOP-16'],
  ['C110032','1N5819','DO-41'],['C8678','SS34','SMA']
].map(([part,mpn,footprint,tier='contest'])=>({part,mpn,footprint,tier,note:'离线候选，请复核引脚、封装、库别及库存'}))
const partIds=new Map()
for(const [value,small,smallMpn,large,largeMpn] of [
  ['1k','C21190','0603WAF1001T5E','C17513','0805W8F1001T5E'],
  ['4.7k','C23162','0603WAF4701T5E','C17673','0805W8F4701T5E'],
  ['5.1k','C269716','RMC06035.1K1%N','C27834','0805W8F5101T5E'],
  ['10k','C25804','0603WAF1002T5E','C17414','0805W8F1002T5E'],
  ['100k','C25803','0603WAF1003T5E','C149504','0805W8F1003T5E'],
  ['22pF','C1653','CL10C220JB8NNNC','C1804','CL21C220JBANNNC'],
  ['100nF','C14663','CC0603KRX7R9BB104','C49678','CC0805KRX7R9BB104'],
  ['1uF','C15849','CL10A105KB8NNNC','C28323','CL21B105KBFNNNE'],
  ['10uF','C19702','CL10A106KP8NNNC','C15850','CL21A106KAYNNNE']
]){
  for(const [footprint,part,mpn] of [['0603',small,smallMpn],['0805',large,largeMpn]]){
    const isR=value.endsWith('k')
    if(isR)partIds.set(footprint+'/'+(parseFloat(value)*1000),part)
    catalog.push({part,mpn,footprint,tier:'basic',note:value+(isR?'Ω 电阻':' 电容')+'候选，请复核精度、额定值及库存'})
  }
}

tool('voltage_divider_e24','在空载分压电流上限内选取误差最小的 E24 电阻对',
  {vin:positive,vout:positive,maxCurrentMa:number(.5),package:choice('0603','0805')},
  ['vin','vout'],({vin,vout,maxCurrentMa,package:pkg})=>{
    if(vout>=vin)throw Error('分压输出必须小于输入')
    const part=r=>partIds.get(pkg+'/'+r)??null
    let best
    for(const top of resistors)for(const bottom of resistors){
      const currentMa=1000*vin/(top+bottom)
      if(currentMa>maxCurrentMa)continue
      const actualVout=vin*bottom/(top+bottom),errorPct=100*Math.abs(actualVout-vout)/vout
      if(best&&errorPct>best.errorPct+1e-10)continue
      const parts={top:part(top),bottom:part(bottom)}
      const matches=Number(!!parts.top)+Number(!!parts.bottom)
      if(best&&Math.abs(errorPct-best.errorPct)<=1e-10&&matches<=best.matches)continue
      best={rTopOhm:top,rBottomOhm:bottom,actualVout,errorPct,currentMa,powerMw:vin*currentMa,parts,matches}
    }
    if(!best)throw Error('没有满足电流限制的 E24 电阻对')
    const {matches,...pair}=best
    return {...pair,summary:'上臂 '+pair.rTopOhm+' Ω，下臂 '+pair.rBottomOhm+' Ω，空载输出 '+fmt(pair.actualVout)+' V。'}
  })

tool('rc_filter_calc','给定 R 和 C 计算截止频率，或按截止频率或时间常数 delayMs 补齐 E24 阻容值',
  {cutoffHz:positive,delayMs:positive,rOhm:positive,cUf:positive},[],({cutoffHz,delayMs,rOhm,cUf})=>{
    if(!rOhm||!cUf){
      if(!!delayMs===!!cutoffHz)throw Error('请指定一个截止频率或时间常数')
      const tau=delayMs??1000/(2*Math.PI*cutoffHz)
      if(!rOhm&&!cUf)rOhm=10000
      if(!rOhm)rOhm=nearest(resistors,tau*1000/cUf)
      if(!cUf)cUf=nearest(capacitors,tau*1000/rOhm)
    }
    const tauMs=rOhm*cUf/1000
    cutoffHz=1000/(2*Math.PI*tauMs)
    return {rOhm,cUf,cutoffHz,tauMs,summary:rOhm+' Ω / '+cUf+' µF，截止频率 '+fmt(cutoffHz)+' Hz，时间常数 '+fmt(tauMs)+' ms。'}
  })

const thermal={'SOT-223':60,'SOT-23':220,'SOIC-8':115,'DFN-8':55}
tool('ldo_thermal_check','按封装典型热阻估算 LDO 稳态结温，不计静态电流',
  {vin:positive,vout:positive,currentMa:positive,package:choice(...Object.keys(thermal)),ambientC:{type:'number',minimum:-273.15,default:25}},
  ['vin','vout','currentMa'],({vin,vout,currentMa,package:pkg,ambientC})=>{
    if(vin<=vout)throw Error('LDO 输入必须大于输出')
    const powerW=(vin-vout)*currentMa/1000,rja=thermal[pkg],junctionTempC=ambientC+powerW*rja
    const status=junctionTempC>=115?'overheat':junctionTempC>=90?'warn':'safe'
    const recommendation={overheat:'降低输入压差或改用降压开关电源。',warn:'增加散热铜面积并复核高温工况。',safe:'请按实际铜面积和数据手册复核热阻。'}[status]
    return {powerW,rja,junctionTempC,status,recommendation,summary:'估算结温 '+fmt(junctionTempC)+' °C。'+recommendation}
  })

const normalize=s=>s.toLowerCase().replace(/[µμ]/g,'u').replace(/0\.1uf/g,'100nf').replace(/ohms?|ω|[-_]/g,'')
tool('jlc_basic_lookup','按料号、型号、封装或阻容值查询离线基础库及竞赛器件候选',
  {query:{type:'string'}},['query'],({query})=>{
    const terms=normalize(query).trim().split(/\s+/)
    const matches=catalog.filter(({part,mpn,footprint,tier,note})=>{
      const value=normalize([part,mpn,footprint,tier,note].join(' '))
      return terms.every(term=>value.includes(term))
    })
    return {matches,summary:'离线匹配 '+matches.length+' 项，请核对实时库存及库别。'}
  })

function respond(raw){
  let message
  try{message=JSON.parse(raw)}
  catch{return {id:null,error:{code:-32700,message:'Parse error'}}}
  if(message?.jsonrpc!=='2.0'||typeof message.method!=='string')return {id:null,error:{code:-32600,message:'Invalid request'}}
  const {id,method,params}=message
  if(id===undefined||method==='notifications/initialized')return
  if(method==='initialize')return {id,result:{protocolVersion:'2024-11-05',capabilities:{tools:{}},
    serverInfo:{name:'circuilab-ee-calc',version:'0.5.0'}}}
  if(method==='tools/list')return {id,result:{tools}}
  if(method!=='tools/call')return {id,error:{code:-32601,message:'Method not found'}}
  const handler=handlers.get(params?.name)
  if(!handler)return {id,error:{code:-32602,message:'Unknown tool'}}
  try{
    const structuredContent=handler(params.arguments??{})
    return {id,result:{structuredContent,content:[{type:'text',text:JSON.stringify(structuredContent)}]}}
  }catch(e){
    return {id,result:{isError:true,content:[{type:'text',text:e.message}]}}
  }
}

// Parse lengths in bytes so a split UTF-8 character doesn't affect framing.
const limit=2*1024*1024
let buffer=Buffer.alloc(0)
for await(const chunk of process.stdin){
  buffer=Buffer.concat([buffer,chunk])
  while(buffer.length){
    const nl=buffer.indexOf(10)
    if(nl<0){
      if(buffer.length>limit)process.exit(1)
      break
    }
    const first=buffer.toString('utf8',0,nl).trim()
    const framed=/^content-length:/i.test(first)
    let raw=first
    if(framed){
      const size=Number(first.slice(first.indexOf(':')+1))
      if(!Number.isSafeInteger(size)||size<=0||size>limit)process.exit(1)
      const header=buffer.toString('latin1',0,8192).match(/\r?\n\r?\n/)
      if(!header){
        if(buffer.length>=8192)process.exit(1)
        break
      }
      const start=header.index+header[0].length
      if(buffer.length<start+size)break
      raw=buffer.toString('utf8',start,start+size)
      buffer=buffer.subarray(start+size)
    }else{
      if(nl>limit)process.exit(1)
      buffer=buffer.subarray(nl+1)
    }
    const reply=raw&&respond(raw)
    if(!reply)continue
    const data=JSON.stringify({jsonrpc:'2.0',...reply})
    process.stdout.write(framed?'Content-Length: '+Buffer.byteLength(data)+'\r\n\r\n'+data:data+'\n')
  }
}
