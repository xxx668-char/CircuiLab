const extensions='.eprj3,.pcbdoc,.epcb2,.kicad_pcb,.epro2,.zip,.stl,.step,.csv,.tsv,.net,.md,.txt,.json,.pdf,.png,.jpg,.jpeg'
export function encodeFile(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve({name:file.name,base64:reader.result.split(',')[1]})
    reader.onerror=()=>reject(Error('无法读取附件'))
    reader.readAsDataURL(file)
  })
}

export function attachFiles(host,openBoard,toast){
  const get=s=>host.querySelector(s)
  const input=get('.attachment-input'),pills=get('.attachments')
  const files=[]
  input.accept=extensions
  get('.upload').onclick=()=>input.click()
  function draw(){
    pills.replaceChildren()
    files.forEach((file,index)=>{
      const pill=document.createElement('span')
      pill.className='attachment-pill'
      const label=document.createElement('span')
      label.textContent=file.name
      label.title=file.name+' · '+Math.ceil(file.size/1024)+' KiB'
      pill.append(label)
      if(/\.(epcb2|kicad_pcb|zip|epro2)$/i.test(file.name)){
        const load=document.createElement('button')
        load.textContent='载入画布'
        load.onclick=async()=>{
          try{await openBoard(await encodeFile(file))}
          catch(e){toast(e.message)}
        }
        pill.append(load)
      }
      const remove=document.createElement('button')
      remove.textContent='×'
      remove.setAttribute('aria-label','移除 '+file.name)
      remove.onclick=()=>{files.splice(index,1);draw()}
      pill.append(remove)
      pills.append(pill)
    })
  }
  function add(batch){
    if(batch.length+files.length>8)return toast('每次最多上传 8 个文件')
    for(const file of batch){
      if(file.size>20*1024*1024)return toast('单个文件不能超过 20 MiB')
      if(!extensions.split(',').some(ext=>file.name.toLowerCase().endsWith(ext)))return toast('不支持的附件格式')
    }
    files.push(...batch)
    draw()
  }
  input.onchange=()=>{add([...input.files]);input.value=''}
  host.ondragover=e=>{
    e.preventDefault();e.stopPropagation()
    host.classList.add('drag')
  }
  host.ondragleave=()=>host.classList.remove('drag')
  host.ondrop=e=>{
    e.preventDefault();e.stopPropagation()
    host.classList.remove('drag')
    document.querySelector('#dropzone').classList.remove('drag')
    add([...e.dataTransfer.files])
  }
  return {files,replace(batch){files.splice(0,files.length,...batch);draw()},clear(){files.length=0;draw()}}
}
