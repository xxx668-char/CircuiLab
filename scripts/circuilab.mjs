#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {redact} from '../core/runtime/project-store.js'

const root=fileURLToPath(new URL('../',import.meta.url))
const print=value=>console.log(JSON.stringify(redact(value)))
export function designArgs(argv,profiles){
  const args=[...argv],options={}
  while(args.length){
    const name=args.shift()
    if(name==='--show'){options.show=true;continue}
    if(!['--layers','--prompt','--provider','--profile','--effort'].includes(name)||!args[0]||args[0].startsWith('--'))throw Error('命令参数无效')
    options[name.slice(2)]=args.shift()
  }
  const reasoningEffort=options.effort||'high'
  if(!['low','medium','high'].includes(reasoningEffort))throw Error('请选择 low、medium 或 high')
  const layers=Number(options.layers??2)
  if(![2,4].includes(layers)||!options.prompt?.trim())throw Error('请输入需求并选择 2 或 4 层')
  const pool=profiles.filter(p=>(!options.provider||p.provider===options.provider)&&(!options.profile||p.id===options.profile))
  const profile=pool.find(p=>p.active)||(pool.length===1?pool[0]:null)
  if(!profile)throw Error('找不到唯一的供应商配置，请使用 --profile')
  return {profileId:profile.id,prompt:options.prompt,mode:'design',target:'jlc',layers,
    roleRouting:{plannerProfileId:profile.id,fallbackProfileId:''},reasoningEffort,
    continueInWorkspace:false,requireApproval:false,showOnCanvas:!!options.show}
}
export async function run([command,...args]){
  if(!command||['--help','help'].includes(command))return print({commands:['doctor','providers','design --prompt TEXT [--provider ID | --profile ID] [--layers 2|4] [--effort low|medium|high] [--show]','status TASK','watch TASK','check TASK']})
  const port=Number(fs.readFileSync(path.join(root,'dist/data/desktop-port.txt'),'utf8'))
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('请先启动桌面端')
  const api=async(route,payload)=>{
    const r=await fetch('http://127.0.0.1:'+port+'/api/'+route,{redirect:'error',signal:AbortSignal.timeout(30000),
      ...(payload?{method:'POST',body:JSON.stringify(payload),headers:{'Content-Type':'application/json'}}:{})})
    const value=await r.json()
    if(!r.ok)throw Error(value.error||'本机服务请求失败')
    return value
  }
  const health=await api('health')
  if(!health.ok||health.version!==JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version)throw Error('请启动匹配的 CircuiLab 桌面版本')
  if(command==='doctor')return print({...health,eda:await api('eda/status')})
  if(command==='providers'||command==='design'){
    const {profiles}=await api('providers/store')
    if(command==='providers')return print(profiles.map(({id,provider,model,active})=>({id,provider,model,active})))
    const body=designArgs(args,profiles)
    const t=await api('tasks',body)
    return print({id:t.id,status:t.status,workspace:t.workspaceDir})
  }
  const [id]=args
  if(!['status','watch','check'].includes(command)||args.length!==1||!/^[-\w]{6,64}$/.test(id))throw Error('请检查命令与任务编号')
  let previous
  for(;;){
    const task=await api('tasks/'+id)
    const result=task.result,report=result?.report
    const summary={id,status:task.status,progress:task.progress,step:task.steps.at(-1)?.label,model:task.modelRoute?.model,error:task.error,
      verified:result?.verified,drc:report?.drcCount,ratlines:report?.ratlineCount,readback:report?.readback,sha256:report?.pcbHash,project:result?.artifact?.project,
      vias:report?.geometry?.vias,warnings:report?.geometry?.review?.warnings}
    if(command==='check'){
      if(task.status!=='completed'||result?.backend!=='JLCEDA'||!report?.passed||!result?.verified||!report?.readback||report.drcCount!==0||report.ratlineCount!==0||!report.pcbHash)throw Error('未取得通过的原生检查结果')
      const board=await api('boards/open',{projectId:task.projectId})
      if(board.proof?.hash!==report.pcbHash)throw Error('当前板图与原生检查记录不匹配')
      if(board.revision!==task.revision)throw Error('该任务不是当前修订')
    }
    if(JSON.stringify(summary)!==previous)print(summary)
    previous=JSON.stringify(summary)
    if(command!=='watch'||!['running','queued'].includes(task.status)){
      if(['failed','cancelled'].includes(task.status))process.exitCode=2
      return
    }
    await new Promise(resolve=>setTimeout(resolve,1000))
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  run(process.argv.slice(2)).catch(e=>{print({error:e.message});process.exitCode=1})
}
