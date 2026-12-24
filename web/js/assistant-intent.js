// No model or board I/O. Ambiguous mutations stay read-only.
export function layerRequest(text){
  const values=[...text.matchAll(/(?<!\d)(\d+|[一两二三四五六七八九十])\s*层/g)]
  if(!values.length)return {}
  const layers=values.map(m=>/^[二两2]$/.test(m[1])?2:/^[四4]$/.test(m[1])?4:0)
  if(layers.includes(0))return {error:'仅支持两层或四层板'}
  const target=values.at(-1)
  const prefix=text.slice(0,target.index)
  const explicit=/(?:改|换|调|切换|改用|采用|选用|使用|设|定|变|用)(?:成|到|为|至)?\s*$|(?:→|->)\s*$/.test(prefix)
  if(/(?:不要|别|禁止|不再|不)\s*(?:改|换|用|选择)?(?:成|为)?\s*$/.test(prefix)||
    (new Set(layers).size>1&&(!explicit||layers.length>2)))return {error:'请明确最终层数，例如“改成两层”'}
  return {layers:layers.at(-1),explicit}
}
export function intent(text,{hasBoard=false,files=[],followup=false}={}){
  const s=text.trim()
  if(/^(?:请|帮我)?(?:继续|接着)(?:上次|刚才|之前|画板|画|任务|布线|设计|工程|的|做|完成|未完成|跑|恢复|[。！! ])*$/.test(s))return 'resume'
  const read=/不要|禁止|先别|别改|不改|仅分析|只读|只检查|只问|怎么|如何|是否|能否|能不能|可以吗|行吗|[?？]|为什么|请问|建议|讲讲|解释|分析一下|什么|哪种|多少钱|要不要/.test(s)
  if(followup&&!read&&!/不是|暂不|不想|无需|不用|别动/.test(s)&&layerRequest(s).explicit)return 'design'
  const inspect=/检查|分析|审查|审板|核对|检测|诊断|看看|这个板|这块板|当前板|这条|选中|上传|附件|手上这|DRC|DFM/i.test(s)
  if(!read&&/(?:新建|从零|生成|绘制|做一|设计|画).*(?:板|模块|电源|系统|电路|原理图|PCB|控制器|驱动|采集)|(?:设计|画)(?:一[块个]|个)|(?:create|design|draw)\b.*\b(?:board|pcb)\b/i.test(s))return 'design'
  if(!read&&/^(?:请|帮我|直接|麻烦|把|将|给我|现在|对|\s)*(?:将|把)?.{0,26}(?:加粗|调宽|移到|挪到|移动|重布|重走|加过孔|调整线宽|修改线宽|改为|改成|改到)/.test(s))return 'edit'
  if(files.length||inspect&&hasBoard||/上传的|附件|检查这块|当前工程|这块板|这条线/.test(s))return 'read'
  if(read||followup||!hasBoard||/^(你好|hi|hello)|资料|选型|查一下|呢[？?]?$/i.test(s))return 'ask'
  return 'read'
}
export const isBoardFile=f=>/\.(?:epcb2|kicad_pcb|eprj3|zip|epro2|pcbdoc)$/i.test(f.name)
