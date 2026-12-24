// Issued as a standalone vector sheet and reused inline by the assembly guide.
// Only numeric dimensions from the validated design enter the SVG.
export function drawing(model) {
  if (!model.ok) throw Error('底盘尺寸尚未确认')
  const {sensorOffset:S,trackWidth:T,wheelDiameter:D} = model.params
  const {deckWidth:W,deckLength:L,deckThickness:H}=model.metrics
  const scale=Math.min(674/L,390/W),left=444-L*scale/2,right=444+L*scale/2
  const top=340-W*scale/2,bot=680-top
  const X=x=>left+scale*(x+106),Y=y=>340-scale*y
  const fmt=n=>Number(n.toFixed(3))
  const line=(a,b,c,d,stroke='#688481',width=1)=>'<path d="M'+a+' '+b+'L'+c+' '+d+'" fill="none" stroke="'+stroke+'" stroke-width="'+width+'"/>'
  const text=(x,y,label,size=19,mode='start',fill='#203937',bold=400)=>'<text x="'+x+'" y="'+y+'" font-size="'+size+'" text-anchor="'+mode+'" fill="'+fill+'" font-weight="'+bold+'">'+label+'</text>'
  const widthMark=(x1,x2,y,label,baseline)=>{
    const dx=10, m=(x1+x2)/2
    return line(x1,y,x2,y)+line(x1,y,x1,baseline)+line(x2,y,x2,baseline)+
      '<path d="M'+x1+' '+y+'l'+dx+' -4v8Z M'+x2+' '+y+'l-'+dx+' -4v8Z" fill="#466965"/>'+
      text(m,y-7,label,21,'middle','#235f58',650)
  }
  const rows=[
    ['尾轮',-91,0,3.3],['束带',-64,38,4],['束带',-32,38,4],
    ['电机',-11,T/2-30,3.3],['电机',11,T/2-30,3.3],
    ['探头',S,28,3.3],['线束',S,0,8]
  ]
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 692" role="img" aria-label="底盘顶视图及十三孔坐标，设计评审，单位毫米" font-family="Segoe UI,Microsoft YaHei UI,Arial,sans-serif">',
    '<rect width="1200" height="692" rx="14" fill="#f5f8f7"/>',
    text(36,49,'01   /   底盘顶视图',27,'start','#13615c',700),
    text(1164,47,'设计评审    ·    单位 mm    ·    不按图上比例加工',20,'end','#895323'),
    line(36,73,1164,73,'#c4d5d1'),
    widthMark(left,right,120,fmt(L),top),
    '<rect x="'+left+'" y="'+top+'" width="'+scale*L+'" height="'+scale*W+'" rx="'+9*scale+'" fill="#ddece9" stroke="#216b62" stroke-width="2"/>',
    '<g transform="translate(54 340) rotate(-90)">',widthMark(-scale*W/2,scale*W/2,0,fmt(W),left-54),'</g>',
    '<g stroke-dasharray="12 6 2 6">',
    line(left-8,340,right+20,340,'#74938e',1.6),line(X(0),top-6,X(0),bot+6,'#74938e',1.6),
    '</g>',
    '<circle cx="'+X(0)+'" cy="340" r="4.5" fill="#166659"/>',text(X(0)-10,327,'O',18,'end'),
    text(right-10,top+29,'车头 →',17,'end','#235f58',600),
    ...model.holes.filter(h=>h.part==='plate').map(h=>{
      const x=X(h.x),y=Y(h.y),r=h.diameter*scale/2,c=h.x===S?'#b25b13':'#22645c'
      return '<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="#ffffff" stroke="'+c+'" stroke-width="2"/>'+
        line(x-r-4,y,x+r+4,y,c)+line(x,y-r-4,x,y+r+4,c)
    }),
    widthMark(X(0),X(S),bot+45,fmt(S),bot),
    line(815,100,815,591,'#c4d5d1'),
    text(840,124,'孔位表',22,'start','#13615c',700),
    text(1164,124,'共 13 孔',18,'end'),
    ...['位置','X','Y','⌀'].map((k,i)=>text([840,986,1090,1163][i],165,k,19,i?'end':'start','#496a66',650)),
    ...rows.map(([name,x,y,d],i)=>{
      const top=181+i*46
      return line(840,top,1163,top,'#c4d5d1')+text(840,top+30,name)+
        text(986,top+30,fmt(x),18,'end')+text(1090,top+30,y?'±'+fmt(y):0,18,'end')+
        text(1163,top+30,d,18,'end')
    }),
    line(840,503,1163,503,'#c4d5d1'),
    text(840,545,'原点 O 在驱动轮轴中心投影。',18),
    text(840,580,'X 正向为车头，Y 正向为左侧。',18),
    line(36,612,1164,612,'#c4d5d1'),
    text(36,659,'板厚 '+H+'     /     圆角 R9     /     轮距 '+fmt(T)+'     /     轮径 '+fmt(D),21),
    text(1164,659,'探头前伸 '+fmt(S)+'    ·    装配尺寸待实物核对',19,'end','#895323'),
    '</svg>'
  ].join('')
}
