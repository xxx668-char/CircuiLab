import {digest} from './native.js'

export function shortlist(layouts,inputHash){
  const queue=[],seen=new Set()
  for(const layout of layouts){
    const key=digest(JSON.stringify([inputHash,layout.width,layout.height,layout.pos]))
    if(seen.has(key))continue
    seen.add(key)
    const id='L'+(queue.length+1)
    queue.push({id,key,layout,attempt:0})
    if(queue.length===3)break
  }
  let retries=0
  return {
    next:()=>queue.shift(),
    retry(job,feedback){
      if(retries>=3||!job)return false
      retries++
      queue.push({...job,attempt:job.attempt+1,feedback})
      return true
    },
    get remaining(){return 3-retries},
    get pending(){return queue.length}
  }
}

export function rankPassed(results){
  return results.filter(x=>x.passed&&x.readback&&x.erc===0&&x.drcCount===0&&x.ratlineCount===0&&x.opens===0&&Number.isFinite(x.cost))
    .sort((a,b)=>a.cost-b.cost||a.id.localeCompare(b.id))
}
