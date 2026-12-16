import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'

const tool={name:'calc_trace_width',description:'Estimate trace width in mm',
  inputSchema:{type:'object',properties:{currentA:{type:'number'},tempRiseC:{type:'number'},oz:{type:'number'}},
    required:['currentA','tempRiseC','oz']}}
let phase=0
const framed=process.argv.includes('--framed')
async function* frames(){
  let bytes=Buffer.alloc(0)
  for await(const chunk of process.stdin){
    bytes=Buffer.concat([bytes,chunk])
    while(bytes.length){
      const end=bytes.indexOf('\r\n\r\n')
      if(end<0)break
      const size=Number(bytes.toString('ascii',0,end).split(':')[1])
      if(bytes.length<end+4+size)break
      yield bytes.toString('utf8',end+4,end+4+size)
      bytes=bytes.subarray(end+4+size)
    }
  }
}
for await(const line of framed?frames():createInterface({input:process.stdin})){
  const {id,jsonrpc,method,params}=JSON.parse(line)
  assert.equal(jsonrpc,'2.0')
  let result
  if(method==='initialize'){
    assert.equal(phase++,0)
    assert.equal(params.protocolVersion,'2024-11-05')
    assert.deepEqual(params.clientInfo,{name:'CircuiLab',version:'0.3.0'})
    if(process.argv.includes('--wait'))continue
    result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'模拟',version:'1'}}
  }else if(method==='notifications/initialized'){
    assert.equal(phase++,1)
    continue
  }else{
    assert.equal(phase,2)
    if(method==='tools/list')result={tools:[tool]}
    else{
      assert.equal(method,'tools/call')
      assert.equal(params.name,tool.name)
      const {currentA,tempRiseC,oz}=params.arguments
      const widthMm=+((currentA/(0.048*tempRiseC**0.44))**(1/0.725)*0.0254/(oz*1.378)).toFixed(3)
      result={content:[{type:'text',text:JSON.stringify({widthMm})}],structuredContent:{widthMm},echo:process.env.MOCK_KEY}
    }
  }
  const data=JSON.stringify({jsonrpc:'2.0',id,result})
  if(framed){
    process.stdout.write('Content-Length: '+Buffer.byteLength(data)+'\r\n\r\n'+data.slice(0,7))
    await new Promise(resolve=>setTimeout(resolve,3))
  }
  process.stdout.write((framed?data.slice(7):data)+'\n')
}
