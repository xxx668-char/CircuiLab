import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {clean} from './models.js'
import {validate,diff,fields,bill} from './plan.js'
export const hash=value=>createHash('sha256').update(value).digest('hex')
export const digest=obj=>hash(JSON.stringify(obj))
export function guard(root,...args){
 const absolute=path.resolve(root,...args)
 const rel=path.relative(root,absolute)
 if(rel.startsWith('..')||path.isAbsolute(rel)||rel.includes(':'))throw Error('路径超出项目范围')
 let item=root
 for(const dir of ['',...rel.split(path.sep)]) {
  item=path.join(item,dir)
  if(fs.existsSync(item)&&fs.lstatSync(item).isSymbolicLink())throw Error('禁止链接目录')
 }
 return absolute
}
export function write(file,data){
 const tmp=file+'.'+randomUUID()+'.tmp'
 fs.writeFileSync(tmp,typeof data==='string'||Buffer.isBuffer(data)?data:JSON.stringify(data,null,2),{flag:'wx'})
 fs.renameSync(tmp,file)
}
export function catalog(root){
 const result=[]
 for(const name of fs.readdirSync(root,{recursive:true}).sort()){
  const file=guard(root,name)
  if(!fs.lstatSync(file).isFile())continue
  const data=fs.readFileSync(file)
  result.push({file:name.replaceAll('\\','/'),bytes:data.length,sha256:hash(data)})
 }
 return result
}
export const version=p=>p.versions[p.head-1]
export const summary=p=>({id:p.id,name:p.name,head:p.head,updated:p.updated,status:p.status})
export class Store{
 constructor(root){
  this.root=path.resolve(root)
  fs.mkdirSync(this.root,{recursive:true})
  this.db=new DatabaseSync(guard(this.root,'index.sqlite'))
  this.db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, updated INTEGER, summary TEXT, content TEXT, checksum TEXT); CREATE TABLE IF NOT EXISTS journal (project TEXT, time INTEGER, event TEXT, version INTEGER)')
 }
 close(){this.db.close()}
 list(){return this.db.prepare('SELECT summary FROM projects ORDER BY updated DESC').all().map(r=>JSON.parse(r.summary))}
 get(id){
  const row=typeof id==='string'&&this.db.prepare('SELECT content,checksum FROM projects WHERE id=?').get(id)
  if(!row)throw Error('未找到项目')
  if(hash(row.content)!==row.checksum)throw Error('项目校验失败，请从备份恢复')
  const p=JSON.parse(row.content)
  if(p.id!==id||!version(p)||digest(version(p).spec)!==version(p).key)throw Error('版本校验失败')
  if(p.status==='running')p.status='interrupted'
  return p
 }
 save(p,event){
  p.updated=Date.now()
  const text=JSON.stringify(p)
  this.db.exec('BEGIN IMMEDIATE')
  try{
   this.db.prepare('INSERT OR REPLACE INTO projects VALUES(?,?,?,?,?)').run(p.id,p.updated,JSON.stringify(summary(p)),text,hash(text))
   this.db.prepare('INSERT INTO journal VALUES(?,?,?,?)').run(p.id,p.updated,event,p.head)
   this.db.exec('COMMIT')
  }catch(e){this.db.exec('ROLLBACK');throw e}
 }
 folder(p,...rest){
  return guard(this.root,'projects',p.id,...rest)
 }
 create(title,changes){
  const spec=validate(changes)
  const p={id:randomUUID(),name:clean(title||'光电循迹小车').replace(/\s+/g,' ').slice(0,36),head:1,versions:[makeVersion(spec,null,['新设计'])],messages:[],status:'draft',pending:null}
  fs.mkdirSync(this.folder(p),{recursive:true})
  return p
 }
}
export function makeVersion(spec,base,labels){
 const changed=base?diff(base.spec,spec):[]
 const steps={}
 const structural=changed.some(k=>['wheelMm','trackMm','probeMm'].includes(k))
 const program=changed.some(k=>['speedMmS','controlGain'].includes(k))
 if(base) for(const [name,report] of Object.entries(base.steps)){
  if(!report.ok||name==='delivery')continue
  if((name==='cad'&&!structural)||(name==='build'&&!program)||(!program&&!structural))steps[name]=report
 }
 return {...base?.integration?{integration:base.integration}:{},key:digest(spec),spec,steps,labels,created:Date.now(),tries:0}
}
export function revise(p,changes,{accepted=false,confirm=false}={}){
 const before=version(p),spec=validate(changes,before.spec),changed=diff(before.spec,spec)
 if(!changed.length)return '参数与当前版本一致。'
 const cost=bill(spec)
 const labels=changed.map(k=>fields[k][0]+' '+(before.spec[k]??'不限')+' → '+(spec[k]??'不限')+' '+(fields[k][3]||''))
 if(!accepted&&(confirm||spec.budget!==null&&cost.low>spec.budget)){
  p.pending={base:p.head,changes,labels,reason:confirm?'请核对模型建议':'仅已估部分的下限就超过预算，继续将保留超支标记。'}
  return '待确认，原版已保留。'
 }
 p.versions.push({...makeVersion(spec,before,labels),parent:p.head})
 p.head=p.versions.length;p.pending=null;p.request=null;p.status='draft'
 return '已生成 V'+p.head+'。'+labels.join('，')+'。受影响的检查需要复测。'
}
export function message(p,role,text,extra={}){
 p.messages.push({role,text:clean(text),rev:p.head,time:Date.now(),...extra})
}
