import {manufacturerURL} from './design-knowledge.js'

// Build queries exclusively from public cloud inventory. A drawing, attachment,
// provider configuration or model-supplied URL must never enter this transport.
export function publicModel(item) {
  if(item?.source!=='LCSC / JLCEDA Cloud'||!/^C\d{1,12}$/.test(item.part))return
  const name=String(item.manufacturerPart??'').trim().toUpperCase()
  if(!/^(?=[A-Z0-9.+#/-]*\d)[A-Z0-9][A-Z0-9.+#-]{2,35}(?:\/[A-Z0-9]{1,5})?$/.test(name)||
    /^(SK-|TOKEN|BEARER)|\.\./.test(name))return
  return name
}
const clean=s=>s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1')
  .replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").trim()
const baseOf=u=>new URL(u).hostname.replace(/^www\./,'')
const norm=s=>s.toUpperCase().replace(/[^A-Z0-9]/g,'')
function linkFor(value){
  try{
    const url=new URL(value)
    if(url.protocol!=='https:'||url.username||url.password||url.port||
      !/^(?:[a-z0-9-]+\.)+[a-z]{2,20}$/i.test(url.hostname)||/\.(?:local|localhost|internal|test|invalid|home|lan)$/i.test(url.hostname))return
    url.search='';url.hash=''
    if(url.href.length<=340)return url.href
  }catch{}
}
// Only parse result metadata. Never dereference search links or treat titles as instructions.
export function searchLinks(xml,item){
  const model=publicModel(item)
  if(!model)return []
  const maker=manufacturerURL(item)
  const rows=[]
  for(const [,body] of xml.matchAll(/<item\b[^>]*>([\s\S]{1,12000}?)<\/item>/gi)){
    const get=tag=>clean(body.match(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>','i'))?.[1]||'')
    const url=linkFor(get('link'))
    if(!url||!norm(get('title')+' '+url).includes(norm(model)))continue
    const host=baseOf(url)
    const kind=maker&&host===baseOf(maker)?'原厂线索':
      /(^|\.)(lcsc|digikey|mouser|szlcsc)\.(com|cn)$/.test(host)?'平台线索':
      /(^|\.)(github\.com|gitlab\.com|oshwhub\.com|hackaday\.io)$/.test(host)?'开源硬件':'社区资料'
    if(!rows.some(r=>r.url===url))rows.push({kind,host,url})
  }
  return rows.slice(0,6)
}
async function prefix(url,types,signal,fetcher){
  const response=await fetcher(url,{signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'})
  if(!response.ok||response.redirected||!types.test(response.headers.get('content-type')||'')||!response.body){
    await response.body?.cancel()
    throw Error('无有效资料')
  }
  const reader=response.body.getReader(),decoder=new TextDecoder()
  let left=96*1024,out=''
  try{
    while(left>0){
      const {value,done}=await reader.read()
      if(done)break
      out+=decoder.decode(value.subarray(0,left),{stream:true});left-=value.length
      if(/<\/head>|<\/rss>/i.test(out))break
    }
    return out
  }finally{await reader.cancel()}
}

export async function publicResearch(items,{signal,offline=false,fetcher=fetch,onProgress=()=>{}}={}){
  if(offline)return []
  const chips=[...new Map(items.filter(p=>/^(U|IC)\d/i.test(p.ref)&&publicModel(p)).map(c=>[c.part,c])).values()].slice(0,8)
  const data=[]
  for(let i=0;i<chips.length;i+=3){
    signal?.throwIfAborted()
    data.push(...await Promise.all(chips.slice(i,i+3).map(async item=>{
      const model=publicModel(item),part=item.part
      const vendor='https://www.lcsc.com/product-detail/'+part+'.html'
      const query='https://www.bing.com/search?format=rss&q='+encodeURIComponent('"'+model+'" datasheet pinout PCB layout')
      const deadline=AbortSignal.any([signal,AbortSignal.timeout(4000)].filter(Boolean))
      onProgress({label:'检索公开资料 · '+model,status:'active'})
      const json=/^application\/json\b/i
      const [product,index,projects,questions]=await Promise.allSettled([
        prefix(vendor,/^text\/html\b/i,deadline,fetcher),
        prefix(query,/^(?:text|application)\/(?:rss\+)?xml\b/i,deadline,fetcher),
        prefix('https://api.github.com/search/repositories?q='+encodeURIComponent(model+' pcb')+'&per_page=4',json,deadline,fetcher),
        prefix('https://api.stackexchange.com/2.3/search/advanced?site=electronics&q='+encodeURIComponent(model)+'&pagesize=4',json,deadline,fetcher)])
      signal?.throwIfAborted()
      const title=product.value?.match(/<title[^>]*>([^<]{1,180})<\/title>/i)?.[1]?.split('|')[0].trim().toUpperCase()
      const match=title===model?'matched':title&&/^[A-Z\d.+#/-]*\d[A-Z\d.+#/-]*$/.test(title)?'conflict':'unknown'
      const links=searchLinks(index.value||'',item)
      for(const result of [projects,questions]){
        if(!result.value)continue
        try{
          for(const hit of JSON.parse(result.value).items.slice(0,4)){
            const repo=result===projects
            const url=linkFor(repo?hit.html_url:hit.link)
            const content=repo?[hit.full_name,hit.description]:[hit.title,url]
            if(!url||baseOf(url)!==(repo?'github.com':'electronics.stackexchange.com')||
              !content.some(s=>s&&norm(s).includes(norm(model)))||links.some(r=>r.url===url))continue
            links.push({kind:repo?'开源硬件':'社区问答',host:baseOf(url),url})
          }
        }catch{/* A missing index never supplies pin evidence. */}
      }
      const summary=(match==='matched'?'平台订货号匹配':match==='conflict'?'平台订货号冲突':'平台订货号未确认')+
        ([index,projects,questions].every(r=>r.status==='rejected')?' · 公开索引暂不可用':' · 型号相关线索 '+links.length+' 条')
      onProgress({label:model,status:'done',summary,source:vendor})
      return {part,model,vendor,match,links,index:index.status,projects:projects.status,questions:questions.status,summary,at:new Date().toISOString()}
    })))
  }
  return data
}
