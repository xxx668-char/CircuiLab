// Flash follows the latest release. A display version is not a callable model ID.
export const flash='deepseek-flash'
export const deepseekOrigin='https://api.deepseek.com'

export function officialDeepSeek({provider,baseUrl}){
  if(provider!=='deepseek')return false
  if(!baseUrl)return true
  return URL.canParse(baseUrl)&&new URL(baseUrl).origin===deepseekOrigin
}

// Normalize old encrypted profiles in memory. Keep the original endpoint so a
// masked key can still be restored only against its exact saved address.
export function currentProfile(row){
  if(!officialDeepSeek(row))return row
  return {...row,model:flash,fetchedModels:row.fetchedModels.includes(flash)?[flash]:[],
    lastLatencyMs:row.model===flash?row.lastLatencyMs:null}
}
