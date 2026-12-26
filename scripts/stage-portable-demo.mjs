import fs from 'node:fs'
import path from 'node:path'

const demoDir=path.join('examples','circuilab-kicad-demo')
const names=['README.md',...['ok','narrow'].flatMap(kind=>['kicad_pcb','kicad_pro'].map(ext=>'circuilab-demo-'+kind+'.'+ext))]

// Only stage the public tutorial, not other boards from a developer's checkout.
export function stagePortableDemo(sourceRoot,portableRoot){
  const dest=path.join(portableRoot,demoDir)
  fs.mkdirSync(dest,{recursive:true})
  for(const entry of fs.readdirSync(dest,{withFileTypes:true})){
    if(!entry.isFile()||!names.includes(entry.name))throw Error('示例输出目录不干净，请移走旧文件后重试：'+entry.name)
  }
  for(const name of names){
    const source=path.join(sourceRoot,demoDir,name)
    const info=fs.lstatSync(source,{throwIfNoEntry:false})
    if(!info?.isFile()||!info.size)throw Error('缺少可发布的示例文件：'+name)
    fs.copyFileSync(source,path.join(dest,name))
  }
  return dest
}
