import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import {startServer} from '../server/index.js'
import {attachments} from '../server/attachments.js'

test('附件扩展名、大小、数量、重名和压缩 PCB 摘要',async()=>{
  const file={name:'..\\...\\CON.txt',base64:Buffer.from('检查电源').toString('base64')}
  await assert.rejects(attachments(Array(9).fill(file)),/8/)
  await assert.rejects(attachments([{...file,name:'note.md.exe'}]),/格式/)
  await assert.rejects(attachments([{...file,base64:'a'.repeat(28*1024*1024)}]),/20 MiB/)
  await assert.rejects(attachments([{...file,base64:'!xxx'}]),/编码/)
  const pcb='(kicad_pcb (net 1 "VDD") (gr_rect (start 0 0)(end 25 15)(layer "Edge.Cuts")) (segment (start 1 1)(end 5 1)(width 0.2)(layer "F.Cu")(net 1)))'
  const zip=await new JSZip().file('nested/a.kicad_pcb',pcb).generateAsync({type:'base64'})
  const files=await attachments([file,file,{name:'工程.zip',base64:zip}])
  assert.deepEqual(files.map(x=>x.info.name),['_CON.txt','_CON-2.txt','工程.zip'])
  assert.equal(files[0].info.excerpt,'检查电源')
  assert.equal(files[2].info.board.width,25)
  assert.equal(files[2].info.board.tracks,1)
})

test('本机目录配置、越界保护、工作目录切换与免电路板审批',async t=>{
  fs.mkdirSync('tmp/verify',{recursive:true})
  const root=fs.mkdtempSync(path.resolve('tmp/verify/folders-'))
  const dataDir=path.join(root,'data'),projectsRoot=path.join(root,'initial')
  const {server,url}=await startServer({dataDir,projectsRoot,headless:true})
  t.after(()=>{server.closeAllConnections();server.close()})
  async function api(route,body,status=200){
    const res=await fetch(url+'/api/'+route,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
    const result=await res.json()
    assert.equal(res.status,status,result.error)
    return result
  }
  const config='workspace/config'
  assert.deepEqual(await api(config),{dataDir,projectsRoot})
  for(const dir of ['relative',path.join(root,'AppData','projects'),path.parse(root).root])
    await api(config,{projectsRoot:dir},400)
  const folder='workspace/open-folder'
  assert.deepEqual(await api(folder,{path:projectsRoot}),{ok:true,path:projectsRoot,headless:true})
  const other=projectsRoot+'-other'
  fs.mkdirSync(other)
  await api(folder,{path:other},400)
  await api(folder,{path:projectsRoot+path.sep+'..'},400)
  const link=path.join(projectsRoot,'link')
  fs.symlinkSync(other,link,'junction')
  await api(folder,{path:link},400)
  const payload='{"apiKey":"testkey","token":"abc456","authorization":"Bearer hidden"}'
  const task=await api('tasks',{mode:'read',prompt:'独立附件',requireApproval:true,
    attachments:[{name:'../test.json',base64:Buffer.from(payload).toString('base64')}]},202)
  const route='tasks/'+task.id
  const waiting=await api(route)
  assert.equal(waiting.status,'awaiting_approval')
  assert.doesNotMatch(JSON.stringify(waiting),/testkey|abc456|hidden|token|apiKey|authorization/i)
  await api(route+'/approve',{note:'ok'})
  await api(route+'/approve',{},409)
  const stream=await (await fetch(url+'/api/'+route+'/stream',{signal:AbortSignal.timeout(3000)})).text()
  assert.match(stream,/"type":"plan"/)
  assert.doesNotMatch(stream,/testkey|abc456|hidden|token|apiKey|authorization/i)
  assert.equal((await api(route)).status,'completed')
  assert.equal(fs.readFileSync(path.join(task.workspaceDir,'uploads/test.json'),'utf8'),payload)
  for(const f of fs.readdirSync(path.join(task.workspaceDir,'agent')))
    assert.doesNotMatch(fs.readFileSync(path.join(task.workspaceDir,'agent',f),'utf8'),/testkey|abc456|hidden|token|apiKey|authorization/i)
  assert.equal((await api(config,{projectsRoot:other})).projectsRoot,other)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir,'workspace.json'))).projectsRoot,other)
  await api(folder,{path:task.workspaceDir})
  await api(folder,{path:path.join(dataDir,'workspace.json')},400)
  await api(folder,{path:projectsRoot},400)
})
