// Opt-in CLI exercise. Fictional device symbols. No project or live board is sent.
import {cliInvoke} from '../core/llm/cli-client.js'
import fs from 'node:fs'
import path from 'node:path'
import {safeCleanup} from '../core/runtime/project-store.js'
const prompt='不要读文件或调用工具。独立规划双层教学控制板。只输出 JSON {"layers":2,"pins":{"U1":["每脚网名"]},"first":["先布的两个网络"],"pending":["待核项"]}，无坐标。固定引脚顺序 U1(VDD,VSS,TX,RX), U2(VIN,GND,VOUT), J1(5V,地), J2(地,TX,RX), C1(控制器去耦正,负), C2(输入旁路正,负)。输入 5V，稳压后 3V3 给控制器，串口直出不交叉。网名只用 5V GND 3V3 TX RX。先布两个正电源。负载未知。'
const expected={U1:['3V3','GND','TX','RX'],U2:['5V','GND','3V3'],J1:['5V','GND'],J2:['GND','TX','RX'],C1:['3V3','GND'],C2:['5V','GND']}
export function assess(x){
  let errors=0
  for(const [ref,pins] of Object.entries(expected)){
    const received=x?.pins?.[ref]
    errors+=pins.filter((pin,i)=>received?.[i]!==pin).length+Math.max(0,(received?.length??0)-pins.length)
  }
  const complete=x?.layers===2&&Object.keys(x?.pins??{}).sort().join()===Object.keys(expected).sort().join()&&
    Array.isArray(x?.first)&&[...x.first].sort().join()==='3V3,5V'&&Array.isArray(x?.pending)&&/电流|负载|current|load/i.test(x.pending.join())
  return {complete,errors,passed:complete&&!errors}
}
if(process.argv.includes('--live')){
  fs.mkdirSync('tmp',{recursive:true})
  for(const [id,model] of [['codex-cli','gpt-6.3-astra'],['agy-cli','gemini-4-neon-low'],['agy-cli','claude-opus-5-5-low']]){
    const workspace=fs.mkdtempSync(path.resolve('tmp/plan-probe-')),start=Date.now()
    let result
    try{
      const out=await cliInvoke({id,model,workspace,reasoningEffort:'low',prompt,signal:AbortSignal.timeout(95000)})
      result=assess(JSON.parse(out.trim().replace(/^\x60{3}(?:json)?|\x60{3}$/gi,'')))
    }catch(e){result={unavailable:e instanceof SyntaxError?'invalid JSON':e.code==='CLI_EXIT'?e.message:e.name}}
    finally{safeCleanup(workspace)}
    console.log(JSON.stringify({id,model,ms:Date.now()-start,...result}))
  }
}
