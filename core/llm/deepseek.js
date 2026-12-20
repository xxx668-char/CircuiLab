// Flash follows the latest release. A display version is not a callable model ID.
export const flash='deepseek-flash'
export const pro='deepseek-v4-pro'
export const officialModels=[flash,pro]
export const deepseekOrigin='https://api.deepseek.com'

const legacyModels=new Set(['deepseek-v4.1-flash','deepseek-v4-flash','deepseek-v4-flash-vision-exp','deepseek-chat','deepseek-reasoner'])
export function normalizeDeepSeekModel(model){
  const id=model?.trim()
  return !id||legacyModels.has(id)?flash:id
}

export function officialDeepSeek({provider,baseUrl}){
  if(provider!=='deepseek')return false
  if(!baseUrl)return true
  return URL.canParse(baseUrl)&&new URL(baseUrl).origin===deepseekOrigin
}

// Normalize old encrypted profiles in memory. Keep the original endpoint so a
// masked key can still be restored only against its exact saved address.
export function currentProfile(row){
  if(!officialDeepSeek(row))return row
  const model=normalizeDeepSeekModel(row.model)
  return {...row,model,fetchedModels:[...new Set((row.fetchedModels||[]).filter(id=>officialModels.includes(id)))],
    lastLatencyMs:row.model===model?row.lastLatencyMs:null}
}
