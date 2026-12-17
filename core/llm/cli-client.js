import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {safeCleanup} from '../runtime/project-store.js'

export function detectCli(id){
  if(id==='agy-cli'){
    const bin='agy'+(process.platform==='win32'?'.exe':'')
    const dirs=[...(process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute),
      process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'agy','bin'),
      path.join(os.homedir(),'.local','bin')].filter(Boolean)
    for(const dir of dirs){
      const exe=path.join(dir,bin)
      if(fs.existsSync(exe))return {exe,args:[]}
    }
    return
  }
  const name=id==='codex-cli'?'codex':'gemini'
  for(const dir of (process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute)){
    const exe=path.join(dir,name+(process.platform==='win32'?'.exe':''))
    if(fs.existsSync(exe))return {exe,args:[]}
    const script=path.join(dir,'node_modules',...(name==='gemini'?['@google','gemini-cli','dist','index.js']:['@openai','codex','bin','codex.js']))
    if(fs.existsSync(script))return {exe:process.execPath,args:[script]}
  }
}
export function accountStatus(id){
  const available=!!detectCli(id)
  if(id==='agy-cli'){
    const base=path.join(os.homedir(),'.gemini','antigravity')
    return {available,credentials:fs.existsSync(path.join(base,'antigravity_state.pbtxt'))||fs.existsSync(path.join(base,'installation_id'))}
  }
  return {available,credentials:fs.existsSync(path.join(os.homedir(),id==='codex-cli'?'.codex/auth.json':'.gemini/oauth_creds.json'))}
}
export function listCliModels(id,{signal,timeoutMs=15000}={}){
  if(id!=='agy-cli')return Promise.resolve([])
  const cli=detectCli(id)
  if(!cli)return Promise.resolve([])
  return new Promise(resolve=>{
    const combined=signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs)
    const env={...process.env}
    if(cli.exe===process.execPath)env.ELECTRON_RUN_AS_NODE='1'
    else delete env.ELECTRON_RUN_AS_NODE
    const proc=spawn(cli.exe,[...cli.args,'models'],{windowsHide:true,shell:false,signal:combined,env})
    let out=''
    proc.stdout.setEncoding('utf8').on('data',s=>{out+=s})
    proc.stderr.resume()
    proc.on('error',()=>resolve([])).on('close',code=>{
      if(code)return resolve([])
      const ids=[]
      for(const line of out.split(/\r?\n/)){
        const m=line.match(/^([a-z0-9._-]+)\t(.+)$/i)
        if(m&&!ids.includes(m[1]))ids.push(m[1])
      }
      resolve(ids)
    })
  })
}
export function cliInvoke({id,model,reasoningEffort='medium',signal,workspace,prompt,onDelta}){
  const cli=detectCli(id)
  if(!cli)throw Error('未检测到所选命令行工具')
  return new Promise((resolve,reject)=>{
    const env={...process.env,TMP:workspace,TEMP:workspace}
    if(cli.exe===process.execPath)env.ELECTRON_RUN_AS_NODE='1'
    else delete env.ELECTRON_RUN_AS_NODE
    let args,tmpFile
    if(id==='agy-cli'){
      const hasEffort=/-(?:none|low|medium|high|xhigh|max)$/i.test(model)
      let printPrompt=prompt
      if(prompt.length>20000){
        tmpFile=path.join(workspace,'.circuilab-prompt-'+randomUUID()+'.txt')
        fs.writeFileSync(tmpFile,prompt,'utf8')
        printPrompt='请阅读并严格按工作区文件 '+path.basename(tmpFile)+' 中的全部指令执行，仅返回所需结果。'
      }
      args=['--model='+model,'--disable-slash-commands','--output-format=text',
        ...(hasEffort?[]:['--effort='+reasoningEffort]),'--print='+printPrompt]
    }else if(id==='codex-cli'){
      args=['exec','--ignore-user-config','--skip-git-repo-check','--ephemeral','--sandbox','read-only',
        '-m',model,'-c','service_tier="priority"','-c','model_reasoning_effort="'+reasoningEffort+'"','-']
    }else{
      args=['-m',model,'--approval-mode','plan','-p','思考强度 '+reasoningEffort+'。仅根据标准输入返回 JSON。']
    }
    const proc=spawn(cli.exe,[...cli.args,...args],{cwd:workspace,windowsHide:true,shell:false,signal,env})
    let out=''
    proc.stdout.setEncoding('utf8').on('data',s=>{out+=s;onDelta?.(s)})
    proc.stderr.resume()
    proc.on('error',e=>{safeCleanup(tmpFile);reject(e)}).on('close',code=>{
      safeCleanup(tmpFile)
      code?reject(Object.assign(Error('命令行调用失败，请检查登录状态与模型权限'),{code:'CLI_EXIT',exitCode:code})):resolve(out)
    })
    if(id==='agy-cli')proc.stdin.on('error',()=>{}).end()
    else proc.stdin.on('error',()=>{}).end(prompt)
  })
}
