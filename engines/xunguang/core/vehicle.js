import {digest, version, makeVersion} from './store.js'

// This contract is independent of the PCB generator. Connector positions follow
// the cable drawing as viewed from the mating side, not the MCU package numbers.
export const cable = Object.freeze([
  ['S1','最左','PD0'],['S2','左','PD1'],['S3','中','PD2'],['S4','右','PD3'],['S5','最右','PD6']
].map(([net,position,gpio],i)=>Object.freeze({net,position,gpio,pin:String(i+3)})))
export function inspectInterface(board) {
  const findings=[],channels=[],parts=board.pads||[]
  const pins=new Map()
  for(const pad of parts){
    const key=pad.ref+'.'+pad.num
    if(!pins.has(key))pins.set(key,[])
    pins.get(key).push(pad)
  }
  function check(ref,pin,required) {
    const target=ref+'.'+pin, pads=pins.get(target)||[],actual=pads.map(p=>p.net||'未接').join(' / ')||'无焊盘'
    if(pads.length===1&&actual===required)return true
    findings.push({code:pads.length===0?'PORT_MISSING':pads.length>1?'PORT_AMBIGUOUS':'PORT_NET',target,actual,required})
    return false
  }
  for(const header of ['J1','J2']){check(header,1,'3V3');check(header,2,'GND')}
  for(const ch of cable){
    const a=check('J1',ch.pin,ch.net),b=check('J2',ch.pin,ch.net)
    const ends=parts.filter(p=>p.net===ch.net)
    if(a&&b&&ends.length!==2)findings.push({code:'UNREVIEWED_BRANCH',target:ch.net,actual:ends.length,required:2})
    channels.push({...ch,ok:a&&b&&ends.length===2})
  }
  if(!(board.width>0&&board.height>0))findings.push({code:'OUTLINE_UNKNOWN',target:'PCB'})
  return {profile:'xg-digital-5-v1',ok:!findings.length,channels,findings}
}
export function bind(snapshot,state='unknown'){
  if(!['design','fabricated','unknown'].includes(state))throw Error('无效的制板状态')
  const {projectId,revision,sha256,board:b}=snapshot
  if(!projectId||!/^[a-f0-9]{64}$/.test(sha256)||!Number.isSafeInteger(revision))throw Error('板卡来源未核实')
  const board={projectId,revision,sha256,width:b.width,height:b.height,layers:Array.isArray(b.layers)?b.layers.length:b.layers,
    holes:(b.holes||[]).slice(0,100).map(({x,y,drill})=>({x,y,drill})),padCount:b.pads?.length||0}
  const mapping=inspectInterface(b)
  const carrier=(b.components||[]).length===2&&mapping.ok
  const target='STM32F407VG'
  return {board,state,target,mapping,carrier,protected:state!=='design',verifiedOnHardware:false,
    electrical:'电平、线束、供电与电机电流需实测',mounting:'仅核对板框包络，固定孔、朝向、高度与插拔余量待确认',
    native:snapshot.native||null}
}
export function quality(v){
  const i=v.integration
  if(!i)return {title:'模块组合',note:'以五路数字探头和独立驱动模块开始。需要固定线序时可生成转接板。',status:'参考配置'}
  const b=i.board
  const fits=b.width>0&&b.height>0&&b.width<=66&&b.height<=14
  const ok=i.mapping.ok
  return {title:ok?'模块配载板':i.protected?'保留实板，复核接口':'评估新版载板',
    note:ok?'五路网络与线束表一致。固件按参考主控编译，连接器方向和实装仍待核实。':
      (i.protected?'先核对空闲接口及转接方案，保留原板。':'只在新修订调整连接。')+' 可继续进行参考车仿真和装配预审。',
    status:ok?'接口一致':'接口待核',fits,available:i.mapping.channels.filter(c=>c.ok).length,
    envelope:fits?'在 66 × 14 mm 参考占位以内，安装仍待核':'超出参考占位或尺寸未知，需另定安装位'}
}
export function proposeBinding(p,snapshot,state){
  const proposed=bind(snapshot,state)
  const key=digest(proposed)
  const v=version(p)
  if(v.integration&&digest(v.integration)===key)throw Error('已关联该版本')
  p.pending={base:p.head,boardKey:key,integration:proposed,labels:[
    '原板不写入 · '+(state==='fabricated'?'已制板':state==='design'?'设计稿':'状态未核实'),
    '接口 '+proposed.mapping.channels.filter(c=>c.ok).length+'/5 · '+proposed.board.sha256.slice(0,12)],
    reason:'确认将此 PCB 快照关联到新整机版本。已有实板身份保持不变。'}
}
export function approveBinding(p,snapshot){
 const pending=p.pending
 if(!pending?.integration||pending.base!==p.head||pending.boardKey!==digest(bind(snapshot,pending.integration.state)))throw Error('板卡或计划已变化，请重新核对')
 const base=version(p),i=pending.integration
 const v=makeVersion(base.spec,null,pending.labels)
 v.parent=p.head;v.integration=i
 // No inherited board, geometry, compilation or run evidence across wiring changes.
 p.versions.push(v);p.head=p.versions.length;p.status='draft';p.pending=null;p.request=null
 if(!p.physical&&i.state==='fabricated')p.physical={...i.board}
}
export function requireCurrent(p,resolveBoard){
 const i=version(p).integration
 if(!i)return
 const current=resolveBoard(i.board.projectId)
 if(digest(bind(current,i.state))!==digest(i))throw Error('关联 PCB 已更改或回读不符，请重新关联。历史报告已保留。')
}
export function vehicleReport(p){
 const v=version(p),i=v.integration
 return {schema:'circuilab.vehicle.v1',revision:p.head,source:p.physical?.sha256??null,
    design:i?.board?.sha256??null,identity:i&&p.physical?i.board.sha256===p.physical.sha256:null,
    state:i?.state||'reference',board:i?{...i.board,projectId:undefined}:null,interface:i?.mapping||null,
    target:i?.target||'STM32F407VG',assessment:quality(v),checks:i?.native||null,
    referenceOnly:true,verifiedOnHardware:false,releaseForHardware:false}
}
