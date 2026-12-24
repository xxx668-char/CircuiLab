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
let agyServerWarmup = null
function emptyCliCwd() {
  const dir = path.join(os.tmpdir(), 'circuilab-cli-empty')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
function runQuick(exe, args, { env, timeoutMs = 2000, signal } = {}) {
  return new Promise((resolve) => {
    let out = '', done = false
    const finish = (ok, text = '') => { if (!done) { done = true; resolve({ ok, out: text }) } }
    let proc
    try {
      const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
      proc = spawn(exe, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'ignore'], signal: combined, env })
    } catch {
      return finish(false)
    }
    proc.stdout?.setEncoding('utf8').on('data', (s) => { out += s })
    proc.on('error', () => finish(false))
    proc.on('close', (code) => finish(code === 0, out))
  })
}
export function ensureAgyServer(cli, { signal } = {}) {
  if (agyServerWarmup) return agyServerWarmup
  const env = { ...process.env }
  if (cli.exe === process.execPath) env.ELECTRON_RUN_AS_NODE = '1'
  else delete env.ELECTRON_RUN_AS_NODE
  agyServerWarmup = (async () => {
    const st = await runQuick(cli.exe, [...cli.args, 'server', 'status'], { env, timeoutMs: 2500, signal })
    if (st.ok && /\b(?:running|active)\b/i.test(st.out) && !/\binactive\b/i.test(st.out)) return true
    const started = await runQuick(cli.exe, [...cli.args, 'server', 'start'], { env, timeoutMs: 8000, signal })
    if (!started.ok) {
      agyServerWarmup = null
      return false
    }
    return true
  })().catch(() => {
    agyServerWarmup = null
    return false
  })
  return agyServerWarmup
}
export function normalizeProbeModel(id, model) {
  if (id === 'agy-cli' && typeof model === 'string') {
    return model.replace(/-(?:high|xhigh|medium|max)$/i, '-low')
  }
  return model
}
export function buildCliArgs({ id, model, chat=false, reasoningEffort = 'medium', probe = false, schemaFile, printPrompt }) {
  const effectiveModel = probe ? normalizeProbeModel(id, model) : model
  const effectiveEffort = probe ? 'low' : reasoningEffort
  if (id === 'agy-cli') {
    const hasEffort = /-(?:none|low|medium|high|xhigh|max)$/i.test(effectiveModel)
    return [
      '--model=' + effectiveModel,
      '--disable-slash-commands',
      ...(chat?['--mode=plan','--output-format=stream-json']:['--output-format=text']),
      ...(hasEffort ? [] : ['--effort=' + effectiveEffort]),
      ...(schemaFile ? ['--json-schema=' + schemaFile] : []),
      '--print=' + (probe ? 'OK' : printPrompt),
    ]
  }
  if (id === 'codex-cli') {
    return [
      'exec',
      ...(chat?['--json']:[]),
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      '--ephemeral',
      '--sandbox',
      'read-only',
      '-m',
      effectiveModel,
      '-c',
      'model_reasoning_effort="' + effectiveEffort + '"',
      ...(schemaFile ? ['--output-schema', schemaFile] : []),
      '-',
    ]
  }
  return [
    '-m',
    effectiveModel,
    ...(chat?['--output-format','stream-json']:[]),
    '--approval-mode',
    'plan',
    '-p',
    probe ? 'Reply OK only.' : chat ? '只用正文回答，不调用工具。' : '思考强度 ' + effectiveEffort + '。仅根据标准输入返回 JSON。',
  ]
}
// Codex rejects open objects and optional fields in --output-schema before it
// reads the prompt. The generic design contract has variable pin-number keys.
// Keep it in the prompt and run the same parser and engineering checks after.
export function acceptsStrictOutput(schema){
  if(!schema||typeof schema!=='object')return false
  if(schema.type==='object'||schema.properties){
    const entries=Object.entries(schema.properties||{})
    if(schema.additionalProperties!==false||!Array.isArray(schema.required)||
       entries.length!==schema.required.length||entries.some(([key,value])=>!schema.required.includes(key)||!acceptsStrictOutput(value)))return false
  }
  if(schema.type==='array'&&!acceptsStrictOutput(schema.items))return false
  if(schema.anyOf&&!schema.anyOf.every(acceptsStrictOutput))return false
  return true
}
// Print-mode events include prompts and internal steps. Only render public answer deltas.
export function cliChatStream(id,onDelta,onComplete){
  let buffer='',body='',result,invalid=false
  function terminal(value){
    result=value
    // A successful protocol result may arrive seconds before the CLI exits.
    if(!invalid&&result?.status==='SUCCESS'&&typeof result.response==='string'&&
      result.response.trim()&&(!body||result.response.trim()===body.trim()))onComplete?.(result.response)
  }
  function line(raw){
    if(!raw.trim())return
    let item
    try{item=JSON.parse(raw)}catch{invalid=true;return}
    if(!item||result)return
    if(id==='codex-cli'){
      // exec publishes completed public messages, not token fragments.
      if(item.type==='item.completed'&&item.item?.type==='agent_message'&&
         item.item.phase!=='commentary'&&typeof item.item.text==='string'){
        const part=(body?'\n':'')+item.item.text
        body+=part
        onDelta?.(part)
      }
      if(item.type==='turn.failed')invalid=true
      if(item.type==='turn.completed'){
        terminal({status:'SUCCESS',response:body})
      }
      return
    }
    if(id==='gemini-cli'){
      if(item.type==='message'&&item.role==='assistant'&&typeof item.content==='string'){
        const part=!item.delta&&body&&item.content.startsWith(body)?item.content.slice(body.length):item.content
        body+=part
        if(part)onDelta?.(part)
      }
      if(item.type==='result')terminal({status:item.status==='success'?'SUCCESS':'ERROR',response:body})
      return
    }
    const step=item?.step_update
    if(item?.event==='step_update'&&step?.step_type==='agent_response'&&typeof step.text_delta==='string'){
      body+=step.text_delta
      onDelta?.(step.text_delta)
    }
    if(item?.event==='result')terminal(item.result)
  }
  return {
    push(chunk){
      buffer+=chunk
      const parts=buffer.split('\n')
      buffer=parts.pop()
      for(const part of parts)line(part)
    },
    finish(){
      line(buffer)
      if(invalid||result?.status!=='SUCCESS'||typeof result.response!=='string'||!result.response.trim())
        throw Error('命令行回复中断，请检查账号或连接')
      if(!body)return result.response
      if(result.response.startsWith(body)&&result.response.length>body.length)onDelta?.(result.response.slice(body.length))
      else if(body.trim()!==result.response.trim())throw Error('命令行流式回复不完整')
      return result.response
    }
  }
}

export async function cliInvoke({ id, model, chat=false, reasoningEffort = 'medium', probe = false, responseSchema, signal, workspace, prompt, onDelta }) {
  const cli = detectCli(id)
  if (!cli) throw Error('未检测到所选命令行工具')
  if (id === 'agy-cli' && !chat) {
    await ensureAgyServer(cli, { signal })
  }
  return new Promise((resolve, reject) => {
    const baseDir = workspace || emptyCliCwd()
    const env = { ...process.env, TMP: baseDir, TEMP: baseDir }
    for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'DEEPSEEK_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'CIRCUILAB_HARNESS_TOKEN']) delete env[key]
    if (cli.exe === process.execPath) env.ELECTRON_RUN_AS_NODE = '1'
    else delete env.ELECTRON_RUN_AS_NODE
    let tmpFile, schemaFile, cwd = chat&&workspace ? workspace : emptyCliCwd()
    if (!probe && responseSchema && typeof responseSchema === 'object' && (id === 'agy-cli' || id === 'codex-cli'&&acceptsStrictOutput(responseSchema))) {
      schemaFile = path.join(baseDir, '.circuilab-schema-' + randomUUID() + '.json')
      fs.writeFileSync(schemaFile, JSON.stringify(responseSchema), 'utf8')
      cwd = baseDir
    }
    let printPrompt = probe ? 'OK' : prompt
    if (id === 'agy-cli' && !probe && prompt.length > 20000) {
      tmpFile = path.join(baseDir, '.circuilab-prompt-' + randomUUID() + '.txt')
      fs.writeFileSync(tmpFile, prompt, 'utf8')
      printPrompt = '请阅读并严格按工作区文件 ' + path.basename(tmpFile) + ' 中的全部指令执行，仅返回所需结果。'
      cwd = baseDir
    }
    const args = buildCliArgs({ id, model, chat, reasoningEffort, probe, schemaFile, printPrompt })
    const cleanup = () => {
      safeCleanup(tmpFile)
      safeCleanup(schemaFile)
    }
    const proc = spawn(cli.exe, [...cli.args, ...args], { cwd, windowsHide: true, shell: false, signal, env })
    let out = '', diagnostic = ''
    const stream=chat?cliChatStream(id,onDelta,resolve):null
    proc.stdout.setEncoding('utf8').on('data', (s) => {
      if(stream)stream.push(s)
      else {out+=s;onDelta?.(s)}
    })
    proc.stderr.setEncoding('utf8').on('data', (s) => { diagnostic = (diagnostic + s).slice(-2000) })
    proc.on('error', (e) => { cleanup(); reject(e) }).on('close', (code) => {
      cleanup()
      if(stream&&!code){
        try{out=stream.finish()}catch(e){return reject(e)}
      }
      const hint = /quota|rate.limit|429|usage.limit/i.test(diagnostic) ? '额度或频率受限' : /unauthorized|login|401|403/i.test(diagnostic) ? '账号登录或权限异常' : /timeout|timed.out/i.test(diagnostic) ? '请求超时' : /stream disconnected|connection reset|network|connect error/i.test(diagnostic)?'网络连接中断':/context length|too large|exceeds.*limit/i.test(diagnostic)?'输入过长': '请检查登录状态与模型权限'
      code ? reject(Object.assign(Error('命令行调用失败，' + hint), { code: 'CLI_EXIT', exitCode: code, status:hint.includes('额度')?429:hint.startsWith('账号')?401:undefined })) : resolve(out)
    })
    if (id === 'agy-cli') proc.stdin.on('error', () => {}).end()
    else proc.stdin.on('error', () => {}).end(probe ? 'OK' : prompt)
  })
}
