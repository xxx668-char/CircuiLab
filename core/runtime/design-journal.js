import fs from 'node:fs'
import {gzipSync,gunzipSync} from 'node:zlib'
import {workspaceFile,atomicWrite,redact} from './project-store.js'

// A journal is evidence for display only. It is never a board or a resume token.
const file=(t,name)=>workspaceFile(t.workspaceDir,'revisions','rev-'+String(t.revision).padStart(3,'0'),'activity',name)
const text=v=>String(v??'').replace(/[A-Z]:[\\/][^\n，。·]*/gi,'[本地路径]').slice(0,640)
export function readJournal(t,after=0) {
  if(t?.mode!=='design'||!t.workspaceDir||!Number.isSafeInteger(t.revision))return []
  const f=file(t,'events.jsonl')
  if(!fs.existsSync(f))return []
  const lines=fs.readFileSync(f,'utf8').split('\n')
  const rows=[]
  // Never promote a partial write after a process crash.
  for(let i=after;i<lines.length-1;i++){
    const r=JSON.parse(lines[i])
    if(r.seq!==i+1||r.task!==t.id||r.rev!==t.revision)throw Error('任务记录与修订不符')
    rows.push(r)
  }
  return redact(rows)
}
export function journalFrame(t,n){
  if(!Number.isSafeInteger(n)||n<1||n>t?.activity?.seq)return
  const f=file(t,n+'.gz')
  if(!fs.existsSync(f))return
  const x=JSON.parse(gunzipSync(fs.readFileSync(f),{maxOutputLength:24*1024*1024}))
  if(x.task===t.id&&x.rev===t.revision&&x.seq===n)return redact(x.frame)
}
export function restoreJournal(t){
  if(t.mode!=='design')return
  try{
    const rows=readJournal(t)
    if(!rows.length)return
    const last=rows.at(-1)
    const frame=rows.findLast(r=>r.picture||r.node==='replan')
    const retry=rows.findLast(r=>r.remaining!=null||r.node==='replan')
    t.activity={seq:last.seq,last,picture:frame?.picture?frame.seq:null,retry:retry?.remaining!=null?retry:null}
    if(t.interrupted){
      t.progress=last.progress
      const steps=new Map()
      for(const r of rows){
        if(r.node==='replan')steps.clear()
        if(r.step)steps.set(r.node,{node:r.node,label:r.label,summary:r.summary,status:r.status==='active'||r.status==='retry'?'stopped':r.status})
      }
      t.steps=[...steps.values()]
      t.error='任务中断，已保留进度。请检查最后一步后手动恢复或重新提交。'
    }
  }catch{t.activityError='部分历史记录不可用，请核对修订。'}
}
export function designJournal(t,clean){
  if(t.mode!=='design')return ()=>{}
  const f=file(t,'events.jsonl')
  atomicWrite(f,'')
  const state=t.activity={seq:0}
  const log=(data,frame)=>{
    const seq=state.seq+1
    const row=clean({task:t.id,rev:t.revision,seq,time:Date.now(),progress:t.progress,...data,
      label:text(data.label),summary:text(data.summary)})
    if(frame){
      const bytes=Buffer.from(JSON.stringify({task:t.id,rev:t.revision,seq,frame}))
      if(bytes.length<=24*1024*1024){
        atomicWrite(file(t,seq+'.gz'),gzipSync(bytes,{level:1}))
        row.picture=true
      }
    }
    fs.appendFileSync(f,JSON.stringify(row)+'\n',{mode:0o600})
    if(row.picture)state.picture=seq
    if(row.remaining!=null)state.retry=row
    if(row.node==='replan'){delete state.picture;delete state.retry}
    state.seq=seq
    state.last=row
  }
  const labels={queued:'等待执行',start:'开始处理需求',plan:'设计方案就绪',paused:'已暂停',resume:'开始执行',
    replan:'按新要求重新规划',revised:'设计方案已调整','pause-request':'已请求暂停',end:'任务结束'}
  return (type,patch,frame)=>{
    if(t.activityError)return
    try{
      if(type==='frame'){
        if(!frame.geometry&&!frame.svg)return
        log({node:frame.svg?'sheet':'canvas',label:frame.caption||'画布更新',status:'preview',net:frame.geometry?.activeNet},frame)
      }else if(type==='step'){
        for(const s of patch.steps||[]){
          if(s.status==='pending'||s.milestone&&s.status==='done')continue
          log({node:s.node,step:true,label:s.label,status:s.status,summary:s.summary,remaining:s.remaining,
            code:s.code,target:s.target,source:s.source})
        }
      }else if(labels[type]){
        log({node:type,label:labels[type],status:t.status,summary:type==='end'?t.error||t.result?.summary:t.checkpoint})
      }
    }catch{t.activityError='记录写入失败，历史可能不完整。'}
  }
}
