// Single-stroke lettering for footprint designators. Each point is an index in
// a 3 by 5 grid, in reading order. Paths are separated by spaces.
const glyphs={
  A:'c630125be 678', B:'c0157bdc 67', C:'210369cde', D:'c0369cdb510',
  E:'210369cde 678', F:'210369c 678', G:'210369cdeb87', H:'0369c 258be 678',
  I:'012 147ad cde', J:'258bedc9', K:'0369c 267be', L:'0369cde',
  M:'c960728be', N:'c63048eb852', O:'10369cdeb8521', P:'c9630125876',
  Q:'10369cdeb8521 7e', R:'c9630125876 7be', S:'2103678bedc',
  T:'012 147ad', U:'0369cdeb852', V:'06d82', W:'06c7e82',
  X:'048e 246c', Y:'047 247ad', Z:'01248cde',
  0:'10369cdeb8521', 1:'31ad cde', 2:'01258769cde', 3:'0125878bedc',
  4:'03678 258be', 5:'2103678bedc', 6:'210369cdeb876', 7:'01247ad',
  8:'103678521 69cdeb87', 9:'876301258bedc', '-':'678', '_':'cde', '.':'dd'
}

export function silkStrokes(marking,draw){
  const {text,height,width=height,angle=0,align,vertical,mirror}=marking
  if(typeof text!=='string'||!text||text.length>24||!(height>0&&width>0))return
  const label=text.toUpperCase()
  const letterWidth=.58*width,spacing=.23*width,weight=Math.min(width,height)*.105
  const extent=label.length*(letterWidth+spacing)-spacing
  const left=align==='left'?0:align==='right'?-extent:-extent/2
  const top=vertical==='top'?0:vertical==='bottom'?-height:-height/2
  const rad=angle*Math.PI/180,cs=Math.cos(rad),sn=Math.sin(rad)
  for(let i=0;i<label.length;i++){
    const glyph=glyphs[label[i]]
    if(!glyph)continue
    const start=left+i*(letterWidth+spacing)
    for(const path of glyph.split(' ')){
      for(let j=1;j<path.length;j++){
        const a=parseInt(path[j-1],16),b=parseInt(path[j],16)
        const direction=mirror?-1:1
        const x1=direction*(start+(a%3)*letterWidth/2),x2=direction*(start+(b%3)*letterWidth/2)
        const y1=top+Math.floor(a/3)*height/4,y2=top+Math.floor(b/3)*height/4
        const x=(x1+x2)/2,y=(y1+y2)/2
        draw(marking.x+x*cs-y*sn,marking.y+x*sn+y*cs,
          Math.hypot(x2-x1,y2-y1)+weight,weight,rad+Math.atan2(y2-y1,x2-x1))
      }
    }
  }
}
