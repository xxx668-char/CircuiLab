const html=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const money=n=>n==null?'未核价':'¥'+(n/100).toFixed(2)
const input=(name,label,min=0,step=1,value='')=>'<label>'+label+'<input type="number" min="'+min+'" step="'+step+'" name="'+name+'" value="'+value+'"></label>'

export function preflightCard(task){
  const r=task.result?.report?.preflight
  if(!r||!task.result.verified)return ''
  const {work:w}=r
  const spot=(key,index='')=>'<button data-review-target="'+html(key)+'" data-index="'+html(index)+'" data-task="'+html(task.id)+'">'+html(key)+'</button>'
  return '<section class="compare-results"><b>手焊预审 · 每块</b><p>'+w.bom.length+' 种料号 · '+w.parts+' 个器件 · '+
    w.smd+' 个贴片焊盘 · '+w.through+' 个直插焊盘</p>'+
    (r.plan.motor?'<p>电机载流和温升待核对。线宽仅为几何测量。</p>':'')+
    (task.result.report.geometry?.review?.aesthetics?.issues??[]).map(s=>'<p>布局提醒 · '+html(s)+'</p>').join('')+
    (w.missing.length?'<p>封装待核对 '+html(w.missing.join('、'))+'</p>':'')+
    '<button data-budget="'+html(task.id)+'">核算采购与手焊成本</button>'+
    '<details data-step="assembly-'+html(task.id)+'"><summary>定位器件和最窄线段</summary>'+
    r.access.map(a=>'<p>'+spot(a.ref)+' 与 '+spot(a.other)+' 封装外框估算间隙 '+a.gapMm+' mm</p>').join('')+
    w.risks.map(a=>'<p>'+spot(a.ref)+' '+html(a.reasons.join(' · '))+'</p>').join('')+
    '<p>测试点位号 '+html(w.testPoints.join('、')||'未识别，需核对可探测焊盘')+'</p>'+
    r.routes.map(a=>'<p>'+spot(a.net,a.narrow[0]?.index)+' '+html(a.role)+' · '+a.viaCount+' 个过孔<br>'+
      (a.minMm==null?'无独立走线，核对铜面':a.minMm+' mm 最窄 · 累计 '+a.narrowTotalMm+' mm · '+html(a.layers.join('/'))+
      '<br>首段 '+html(a.narrow[0]?.xy.join(', '))+' mm')+'</p>').join('')+
    '<p>去耦回地距离为焊盘中心直线估算</p>'+r.bypass.map(b=>'<p>'+html(b.pin)+' → '+html(b.ref)+' · '+(b.returnEstimateMm??'待核')+' mm</p>').join('')+
    '<p>待核对 · '+html(r.pending.join('、'))+'</p></details></section>'
}

export async function openBudget(id,api){
  const endpoint='tasks/'+id+'/hand-cost'
  let data=await api(endpoint,{})
  if(!Array.isArray(data.motors))throw Error('请使用当前桌面版本重新打开预审')
  const dialog=document.createElement('dialog')
  dialog.className='hand-cost'
  dialog.innerHTML='<form><header><b>手焊打样 · 人民币</b><button type="button" data-close>关闭</button></header>'+
    (data.budget?'<p>'+html(data.budget.error||('来自 '+data.budget.source+' · '+data.budget.batch+' 块 · '+(data.budget.limitFen==null?'未设整批上限':'整批预算 '+money(data.budget.limitFen))))+'</p>':'')+
    '<p>按整批现金支出核算。工时、库存价值和实测良率另计。空白为未知，已含运费或税费时相应填 0。</p>'+
    '<div class="cost-fields">'+input('batch','本次块数',1,1,data.batch)+'<label>工艺与铜厚<input name="process" maxlength="120"></label><label>报价日期<input name="date" type="date"></label></div>'+
    (data.motor?'<p>双电机条件 · 缺少数据可继续预审，不能给出成本排名。</p><div class="cost-fields motor-values">'+
      ['A','B'].map(m=>input('voltage'+m,m+' 供电 V',0,.001)+input('rated'+m,m+' 额定 A',0,.001)+input('stall'+m,m+' 堵转 A',0,.001)).join('')+'</div>':'')+
    '<button type="button" data-refresh>按新批量或工艺重算，清空旧报价</button>'+
    '<section data-report></section><section data-order></section><footer><button type="submit">核算本批支出</button> <button type="button" data-save>保存核算记录</button><span role="status"></span></footer></form>'
  document.body.append(dialog)
  const form=dialog.querySelector('form'),field=k=>form.elements.namedItem(k),get=s=>dialog.querySelector(s)
  const value=k=>field(k).value===''?null:field(k).valueAsNumber
  const context=()=>({batch:value('batch'),process:field('process').value.trim(),date:field('date').value,
    motors:data.motor?['A','B'].map(m=>({voltage:value('voltage'+m),rated:value('rated'+m),stall:value('stall'+m)})):[]})
  const status=get('[role=status]')
  const report=get('[data-report]')
  const order=get('[data-order]')
  const fees={modules:'外接模块与线束',consumables:'耗材与测试',shipping:'运费',tax:'税费'}
  const show=()=>{
    report.innerHTML='<h3>'+data.batch+' 块 · '+(data.ranking.length?'按总价和手焊便利度排序 '+data.ranking.join(' → '):'仅预审，暂不排名')+'</h3>'+
      data.rows.map((r,i)=>{
        const a=data.reviews[i]
        return '<article><b>'+r.id+' · '+html(a.size.join(' × '))+' mm · '+money(r.totalFen)+'</b>'+
          '<p>'+html(({over:'超出预算至少 '+money(-r.balanceFen)+'，优先核对整包余量、库存和运费',within:'报价在预算内，余 '+money(r.balanceFen)+'，仍需独立核对工程',unknown:'报价未齐，预算待核','different-batch':'批量变化，原预算上限不适用'})[r.budgetStatus]||'')+'</p>'+
          '<p>'+r.count+' 个器件 · 贴片焊盘 '+r.smd+' · 直插焊盘 '+r.through+' · 贴片面 '+r.sides+' · 芯片邻件间隙估算 '+(r.access??'待核')+' mm</p>'+
          '<p>'+a.routes.filter(n=>['驱动供电','输出','保护前端'].includes(n.role)).map(n=>html(n.net)+' '+(n.minMm??'待核')+' mm / '+n.viaCount+' 孔').join(' · ')+'</p>'+
          (r.missing.length?'<details><summary>已录入 '+money(r.knownFen)+' · 还缺 '+r.missing.length+' 项</summary><p>'+html(r.missing.join('、'))+'</p></details>':'<p>满装单块均摊 '+money(r.perBoardFen)+'</p>')+
          (a.missing.length?'<p>封装未核对 '+html(a.missing.join('、'))+'</p>':'')+'</article>'
      }).join('')
  }
  function fields(){
    order.innerHTML='<h3>整批报价</h3><div class="cost-fields">'+data.rows.map(r=>input('board'+r.id,r.id+' 裸板',0,.01)).join('')+
      Object.entries(fees).map(([k,v])=>input(k,v,0,.01)).join('')+'</div>'+
      '<h3>用料与整包采购</h3><p>相同料号合并采购。备料为整批额外数量，默认 0。价格填每个器件的单价。</p>'+
      data.rows[0].lines.map((p,i)=>'<article><b>'+html(p.part)+' · '+html(p.device)+' × '+p.usage+'</b><p>'+html(p.footprint)+' · '+html(p.refs.join('、'))+'</p><div class="cost-fields">'+
        input('stock'+i,'库存')+input('spare'+i,'备料',0,1,0)+input('moq'+i,'起订',1)+input('pack'+i,'包装倍数',1)+input('unit'+i,'单价',0,.0001)+'</div><output></output></article>').join('')+
      '<h3>人工复核</h3><p>请根据实际证据逐项确认。勾选仅用于报价比较，不改变工程校验状态。</p>'+
      data.rows.map(r=>'<fieldset><legend>'+r.id+'</legend><label>复核依据（手册页码、工艺单、实测记录等）<input type="text" maxlength="300" name="'+r.id+'evidence"></label>'+r.pending.map((s,i)=>'<label><input type="checkbox" name="'+r.id+'check'+i+'">'+html(s)+'</label>').join('')+'</fieldset>').join('')
  }
  const save=get('[data-save]')
  let version=0
  function invalidate(){
    version++
    save.disabled=true
    status.textContent='输入已变化，请重新核算'
    report.replaceChildren()
    for(const out of order.querySelectorAll('output'))out.textContent=''
  }
  form.oninput=e=>{
    invalidate()
    if(/^(batch|process|date|voltage[AB]|rated[AB]|stall[AB])$/.test(e.target.name)){
      const changed=JSON.stringify(data.motors)!==JSON.stringify(context().motors)||data.batch!==value('batch')||data.date!==field('date').value||data.process!==field('process').value.trim()
      order.hidden=changed
      if(changed)status.textContent='请先按新批量或工艺重算'
    }
  }
  async function calculate(reset){
    const v=++version,body=context()
    if(!reset&&(JSON.stringify(data.motors)!==JSON.stringify(body.motors)||data.batch!==body.batch||data.date!==body.date||data.process!==body.process)){
      status.textContent='批量、日期或工艺已变，请先点击上方重算按钮'
      return
    }
    save.disabled=true
    try{
      if(!reset){
        body.key=data.key
        body.parts=Object.fromEntries(data.rows[0].lines.map((p,i)=>[p.part,Object.fromEntries(['stock','spare','moq','pack','unit'].map(k=>[k,value(k+i)]))]))
        body.fixed=Object.fromEntries(Object.keys(fees).map(k=>[k,value(k)]))
        body.boards=Object.fromEntries(data.rows.map(r=>[r.id,value('board'+r.id)]))
        body.approval=Object.fromEntries(data.rows.map(r=>[r.id,{binding:r.binding,evidence:field(r.id+'evidence').value.trim(),items:r.pending.map((_,i)=>field(r.id+'check'+i).checked)}]))
      }
      const next=await api(endpoint,body)
      if(version!==v)return
      data=next
      if(reset){fields();order.hidden=false}
      show()
      order.querySelectorAll('output').forEach((out,i)=>{
        const p=data.rows[0].lines[i]
        out.textContent='需购 '+(p.buy??'待核')+' · 余量 '+(p.left??'待核')+' · '+money(p.fen)
      })
      status.textContent='本地核算完成'
      save.disabled=false
      save.onclick=()=>{
        const link=document.createElement('a')
        link.href=URL.createObjectURL(new Blob([JSON.stringify({request:body,result:data},null,2)],{type:'application/json'}))
        link.download='CircuiLab-'+data.batch+'-boards.json'
        link.click()
        setTimeout(()=>URL.revokeObjectURL(link.href),2000)
      }
    }catch(e){if(v===version)status.textContent=e.message}
  }
  get('[data-refresh]').onclick=()=>calculate(true)
  get('[data-close]').onclick=()=>dialog.close()
  form.onsubmit=e=>{e.preventDefault();calculate(false)}
  dialog.onclose=()=>dialog.remove()
  save.disabled=true
  fields()
  show()
  dialog.showModal()
}
