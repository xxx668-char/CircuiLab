// Opt-in, real accounts and native verification. No prebuilt parts or nets.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {createWorkspace,redact,atomicWrite} from '../core/runtime/project-store.js'
import {ask,providers} from '../core/llm/client.js'
import {prepareDesign,designBoardOnJlc} from '../core/eda/auto-board/index.js'
const tasks=[
 'USB Type-C 5V受电，独立CC下拉，AMS1117-3.3稳压、输入输出电容、红色LED和限流电阻以及输入保护',
 'USB Type-C 5V受电，独立CC下拉，AMS1117-3.3稳压、输入输出电容、红色LED和限流电阻以及输入保护',
 'STM32F103C8T6最小系统，3.3V排针供电，去耦、8MHz晶振、SWD、复位和启动配置',
 'STM32F103C8T6最小系统，3.3V供电，8MHz晶振、SWD、复位、USB数据通信和接口',
 '双路直流电机驱动板，5V供电，排针输入控制信号，电机接口和去耦',
 '双路直流电机驱动板，5V电机电源和3V3逻辑电源，输入保护、控制和电机接口'
]
const [provider,which='1',override]=process.argv.slice(2)
if(!['codex-cli','agy-cli'].includes(provider))throw Error('仅允许本机 CLI')
const model=override||providers().find(p=>p.id===provider).model
for(const id of which.split(',').map(Number)){
 if(!tasks[id-1])throw Error('未知任务')
 const layers=id%2?2:4
 const prompt=tasks[id-1]+'，'+layers+'层，板框留足空间，保证器件库真实，未用引脚显式标记。'
 const workspace=createWorkspace(path.resolve(process.env.CIRCUILAB_EVAL_ROOT||'D:/Antigravity/CircuiLab_Projects','v07-evaluation'),'A0'+id+'-'+provider,randomUUID())
 const record={provider,model,id,layers,started:Date.now(),calls:0,workspace}
 const signal=AbortSignal.timeout(900000)
 try{
   const options={prompt,signal,workspace,target:'jlc',layers,lockedLayers:true,client:async data=>{
     console.log(provider,id,'request',++record.calls)
     return ask({provider,model},{...data,workspace,signal:AbortSignal.any([signal,AbortSignal.timeout(180000)])})
   }}
   const prepared=await prepareDesign(options)
   console.log(provider,id,'parts',prepared.design.parts.length)
   const result=await designBoardOnJlc({...options,prepared})
   Object.assign(record,{parts:result.board.components.length,backend:result.backend,drc:result.drcCount,rats:result.ratlineCount,
     readback:result.readback,hash:result.artifact.sha256,attempts:result.report.repairHistory.length})
   if(!result.passed||!result.readback||result.drcCount||result.ratlineCount||result.report.layers!==layers)throw Error('原生验证不完整')
   record.nativePassed=true
 }catch(e){record.error=redact(e.message).slice(0,400);process.exitCode=1}
 record.ms=Date.now()-record.started
 atomicWrite(path.join(workspace,'agent/evaluation.json'),JSON.stringify(record,null,2))
 console.log(JSON.stringify(record))
}
