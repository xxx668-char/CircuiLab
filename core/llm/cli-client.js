import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
export function detectCli(id){
  const name=id==='codex-cli'?'codex':'gemini'
  for(const dir of process.env.PATH.split(path.delimiter).filter(path.isAbsolute)){
    const exe=path.join(dir,name+(process.platform==='win32'?'.exe':''))
    if(fs.existsSync(exe))return {exe,args:[]}
    const script=path.join(dir,'node_modules',...(name==='gemini'?['@google','gemini-cli','dist','index.js']:['@openai','codex','bin','codex.js']))
    if(fs.existsSync(script))return {exe:process.execPath,args:[script]}
  }
}
export function accountStatus(id){
  return {available:!!detectCli(id),credentials:fs.existsSync(path.join(os.homedir(),id==='codex-cli'?'.codex/auth.json':'.gemini/oauth_creds.json'))}
}
export function cliInvoke({id,model,reasoningEffort,signal,workspace,prompt,onDelta}){
  const cli=detectCli(id)
  if(!cli)throw Error('未检测到所选命令行工具')
  return new Promise((resolve,reject)=>{
    const args=id==='codex-cli'?['exec','--skip-git-repo-check','--ephemeral','--sandbox','read-only','-m',model,'-c','model_reasoning_effort="'+reasoningEffort+'"','-']:
      ['-m',model,'--approval-mode','plan','-p','思考强度 '+reasoningEffort+'。仅根据标准输入返回 JSON。']
    const proc=spawn(cli.exe,[...cli.args,...args],{cwd:workspace,windowsHide:true,signal,
      env:{...process.env,ELECTRON_RUN_AS_NODE:'1',TMP:workspace,TEMP:workspace}})
    let out=''
    proc.stdout.setEncoding('utf8').on('data',s=>{out+=s;onDelta?.(s)})
    proc.stderr.resume()
    proc.on('error',reject).on('close',code=>code?reject(Error('命令行调用失败，请检查登录状态与模型权限')):resolve(out))
    proc.stdin.on('error',()=>{}).end(prompt)
  })
}
