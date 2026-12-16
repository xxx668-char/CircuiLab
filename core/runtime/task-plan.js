export function buildPlan(task,board,request) {
  const {title,mode,scope={},attachments}=task
  const targets=[...(scope?.refs||scope?.components||[]),...(scope?.nets||[])]
  if(scope?.bboxMm)targets.unshift('框选区域 '+JSON.stringify(scope.bboxMm))
  const operation={edit:'在选定范围内调整走线并生成隔离修订',design:'核验器件并生成原理图和 PCB',read:board?'检查几何间距、连通性与物料':'整理附件内容与需求'}[mode]||'处理工程请求'
  const summary=board?board.name+' · '+board.width+' × '+board.height+' mm · '+board.components+' 器件 · '+board.nets+' 网络':
    (attachments.length?'根据上传的 '+attachments.length+' 份资料处理需求':'新建工程')
  return {title,summary,targets:targets.length?targets:[board?'全板':'工程需求'],attachments,
    risks:[...(mode==='read'?['只读检查，原件保持不变']:['生成的文件需在 EDA 中复核']),
      ...attachments.filter(a=>a.warning).map(a=>a.name+' · '+a.warning)],
    steps:[
      {id:'execute',title:operation,detail:request||title},
      {id:'verify',title:'复核结果',detail:mode==='edit'?'检查修改范围、间距和修订文件 SHA-256':mode==='design'?'验证原理图和 PCB 结构':'核对分析结果与附件副本'},
      {id:'archive',title:'归档报告',detail:'将执行记录与结论保存至 agent 目录'}
    ]}
}

export function planMarkdown(plan) {
  return ['# '+plan.title,plan.summary,'范围 · '+plan.targets.join('、'),'## 执行规划',
    ...(plan.matchedSkills?.length?['工程技能 · '+plan.matchedSkills.map(s=>s.title||s.id).join('、')]:[]),
    ...plan.steps.map((s,i)=>(i+1)+'. '+s.title+' — '+s.detail),
    ...(plan.catalogPreview?.length?['## BOM 与封装核对',...plan.catalogPreview.map(c=>[c.ref,c.role,c.part,c.footprint,c.pins.length+' 引脚'].join(' · '))]:[]),
    '## 附件',...plan.attachments.map(a=>'- '+a.name+' · '+a.size+' B\n'+(a.excerpt||a.warning||(a.board?JSON.stringify(a.board):''))),
    '## 注意事项',...plan.risks].join('\n\n')
}
