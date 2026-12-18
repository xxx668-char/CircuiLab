const modes=new Set(['inspect','verify'])

export async function runPcbTask({baseUrl,token,operation,signal,fetchImpl=fetch}){
  const local=new URL(baseUrl)
  if(local.protocol!=='http:'||local.hostname!=='127.0.0.1'||!local.port||
    local.username||local.password||local.pathname!=='/'||local.search||local.hash)
    throw Error('CircuiLab requires a loopback HTTP origin with an explicit port')
  if(typeof token!=='string'||token.length<32)throw Error('CircuiLab requires the configured local token')
  if(!modes.has(operation))throw Error('Unsupported CircuiLab operation')
  const response=await fetchImpl(new URL('/api/pcb/run-task',local),{
    method:'POST',redirect:'error',signal,
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({operation})
  })
  const result=await response.json()
  if(!response.ok&&result.schema!=='pcb.error.v1')throw Error('CircuiLab rejected the request')
  return result
}
