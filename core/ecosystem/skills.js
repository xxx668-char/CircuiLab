import fs from 'node:fs'
import {budgetPolicy} from './hand-budget.js'
import {compileGuidance} from './pcb-knowledge.js'
import path from 'node:path'
import {atomicWrite,redact,safeName,workspaceFile} from '../runtime/project-store.js'

function validId(id){
  if(typeof id!=='string'||!/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,63}$/u.test(id)||safeName(id)!==id)
    throw Error('技能编号无效或路径越界')
  return id
}
function scalar(value){
  const s=value.trim()
  if(s.startsWith('"'))return JSON.parse(s)
  return s.replace(/^'(.*)'$/,'$1').replace(/''/g,"'")
}
function strings(values){
  if(!Array.isArray(values)||values.length>64||values.some(s=>typeof s!=='string'||s.length>120))
    throw Error('技能标签格式无效')
  return values.map(s=>s.trim()).filter(Boolean)
}
// Only the five supported frontmatter fields are interpreted. No YAML tags,
// executable directives or references are expanded.
function parse(text){
  const match=text.replace(/^\uFEFF/,'').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if(!match)throw Error('技能缺少元数据')
  const meta={tags:[],triggers:[],content:text.replace(/^\uFEFF/,'').slice(match[0].length).trim()}
  let key
  for(const line of match[1].split(/\r?\n/)){
    const item=line.match(/^\s*-\s+(.+)/)
    if(item&&key){meta[key].push(scalar(item[1]));continue}
    const row=line.match(/^(name|title|description|tags|triggers):\s*(.*)$/)
    if(!row)continue
    const [,name,value]=row
    key=['tags','triggers'].includes(name)?name:null
    if(!key)meta[name]=scalar(value)
    else if(value){
      try{meta[key]=JSON.parse(value)}
      catch{meta[key]=value.replace(/^\[|\]$/g,'').split(/[,，]/).map(scalar)}
    }
  }
  return {...meta,tags:strings(meta.tags),triggers:strings(meta.triggers)}
}

export function createSkillRegistry({builtinDir,projectsRoot,dataDir}){
  const stateFile=()=>workspaceFile(dataDir,'skills-state.json')
  const state=()=>fs.existsSync(stateFile())?JSON.parse(fs.readFileSync(stateFile(),'utf8')):{}
  const custom=()=>workspaceFile(typeof projectsRoot==='function'?projectsRoot():projectsRoot,'.circuilab','skills')
  function scan(){
    const flags=state(),found=new Map()
    for(const [base,builtin] of [[builtinDir,true],[custom(),false]]){
      if(!base||!fs.existsSync(base))continue
      for(const entry of fs.readdirSync(base,{withFileTypes:true})){
        if(!entry.isDirectory())continue
        try{
          const id=validId(entry.name)
          if(found.has(id.toLowerCase()))continue
          const file=workspaceFile(base,id,'SKILL.md')
          const stat=fs.statSync(file,{throwIfNoEntry:false})
          if(!stat?.isFile()||stat.size>128*1024)continue
          const doc=parse(fs.readFileSync(file,'utf8'))
          if(doc.name!==id||!doc.content)continue
          found.set(id.toLowerCase(),redact({...doc,id,title:doc.title||id,builtin,enabled:flags[id]!==false}))
        }catch(e){
          if(builtin)throw e
          // A malformed local file must not prevent other tasks from starting.
        }
      }
    }
    return [...found.values()]
  }
  function get(id){
    validId(id)
    const doc=scan().find(s=>s.id===id)
    if(!doc)throw Error('未找到技能')
    return doc
  }
  const summary=({content,...info})=>info
  function toggle(id,enabled){
    if(typeof enabled!=='boolean')throw Error('启用状态无效')
    const doc=get(id)
    atomicWrite(stateFile(),JSON.stringify({...state(),[id]:enabled}))
    return summary({...doc,enabled})
  }
  function create({id,title,description='',tags=[],triggers=[],content}){
    validId(id)
    if(typeof title!=='string'||!title.trim()||typeof description!=='string'||typeof content!=='string'||!content.trim())
      throw Error('请填写技能标题和正文')
    const base=custom()
    if(scan().some(s=>s.id.toLowerCase()===id.toLowerCase())||fs.lstatSync(path.join(base,id),{throwIfNoEntry:false}))
      throw Error('技能已存在')
    const meta={name:id,title,description,tags:strings(tags),triggers:strings(triggers)}
    const text=['---',...Object.entries(meta).map(([k,v])=>k+': '+JSON.stringify(v)),'---',content.trim(),''].join('\n')
    if(Buffer.byteLength(text)>128*1024)throw Error('技能内容过长')
    atomicWrite(workspaceFile(base,id,'SKILL.md'),text)
    return get(id)
  }
  function remove(id){
    if(get(id).builtin)throw Error('内置技能不能删除')
    const base=custom(),dir=workspaceFile(base,id)
    fs.unlinkSync(workspaceFile(dir,'SKILL.md'))
    if(!fs.readdirSync(dir).length)fs.rmdirSync(dir)
    const flags=state()
    delete flags[id]
    atomicWrite(stateFile(),JSON.stringify(flags))
    return {ok:true}
  }
  function handBudget(){return budgetPolicy(scan())}
  function match({prompt='',board,explicitIds=[],design=false}={}){
    if(!Array.isArray(explicitIds))throw Error('技能选择格式无效')
    const query=String(prompt).toLowerCase()
    const evidence=[board?.name,...(board?.nets??[]).slice(0,300),
      ...(board?.components??[]).slice(0,300).map(c=>[c.value,c.footprint,c.part].join(' '))].join(' ').toLowerCase()
    const docs=scan()
    const ranked=docs.filter(s=>s.enabled).map(s=>{
      const explicit=explicitIds.indexOf(s.id)
      const phrases=new Set([s.id,...s.triggers,...s.tags].map(v=>v.toLowerCase()))
      for(const phrase of ({'power-tree-usbc':['usb-c'],'analog-opamp-adc':['模拟采集'],'bus-can-rs485':['rs-485'],'jlc-smt-dfm':['制造','dfm']})[s.id]??[])phrases.add(phrase)
      const score=explicit>=0?10000-explicit:design&&s.id==='pcb-layout-review'?1:[...phrases].reduce((n,k)=>n+(query.includes(k)?10:evidence.includes(k)?1:0),0)
      return {s,score}
    }).filter(r=>r.score>0).sort((a,b)=>b.score-a.score||a.s.id.localeCompare(b.s.id)).map(r=>r.s)
    const knowledge=compileGuidance(ranked,query,ranked.some(s=>s.id==='pcb-layout-review')?budgetPolicy(docs):null)
    ranked.length=Math.min(ranked.length,3)
    const matchedSkills=ranked.map(({id,title,builtin})=>({id,title:title.slice(0,160),builtin}))
    const promptContext=ranked.map(s=>('## '+s.title+' ['+s.id+']\n'+s.content)
      .slice(0,Math.floor(3996/ranked.length))).join('\n\n')
    return {matchedSkills,skills:matchedSkills,promptContext,knowledge}
  }
  return {list:()=>scan().map(summary),get,toggle,create,remove,match,handBudget}
}
