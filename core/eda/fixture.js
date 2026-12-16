export function createSyntheticLargeBoard() {
  const width=140,height=95,layers=['TOP','INNER_1','INNER_2','BOTTOM']
  const nets=['GND','3V3','5V','VIN','USB_DP','USB_DM','CAN_H','CAN_L','ETH_TX+','ETH_TX-','ETH_RX+','ETH_RX-','SWDIO','SWCLK','NRST','MOSI','MISO','SCK','SDA','SCL',...Array.from({length:40},(_,i)=>'IO_'+String(i).padStart(2,'0'))]
  const components=[],pads=[],tracks=[],vias=[]
  const holes=[[5,5],[135,5],[135,90],[5,90]].map(([x,y])=>({x,y,drill:3.2,w:6,h:6,round:true}))
  function part(ref,value,x,y,w,h,n,pitch,first=0) {
    const layer='TOP'
    components.push({ref,value,x,y,w,h,layer})
    for(let i=0;i<n;i++) {
      let dx,dy,pw,ph,drill=0
      if(ref.startsWith('J')){
        dx=(i% (n/2)-(n/2-1)/2)*pitch;dy=i<n/2?-1.27:1.27;pw=ph=1.65;drill=.9
      }else if(n===2){
        dx=(i?1:-1)*w*.4;dy=0;pw=w*.37;ph=h*.96
      }else{
        const side=Math.floor(i/(n/4)), a=(i%(n/4)-(n/4-1)/2)*pitch
        dx=[-w/2,a,w/2,-a][side];dy=[a,h/2,-a,-h/2][side]
        pw=side%2?pitch*.57:1.45;ph=side%2?1.45:pitch*.57
      }
      pads.push({ref,num:String(i+1),x:x+dx,y:y+dy,w:pw,h:ph,drill,round:!!drill,layer:drill?'ALL':layer,
        net:nets[n===2&&i===1?0:(first+i)%60]})
    }
  }
  part('U1','STM32F407VGT6',65,48,15,15,100,.5)
  part('U2','Buck 3V3',26,24,6,6,24,.8)
  part('U3','Ethernet PHY',108,32,10,10,48,.65,8)
  part('U4','CAN FD',108,69,7,7,24,.85,6)
  part('U5','USB',31,65,8,8,32,.8,4)
  part('U6','Flash',76,21,6,6,24,.75,15)
  part('L1','10 µH',15,24,9,9,2,0,3)
  part('Y1','8 MHz',50,48,6,3,2,0,14)
  for(const [i,x,y,n,start] of [[1,25,6,12,0],[2,67,6,30,12],[3,114,6,16,8],[4,29,89,20,4],[5,70,89,28,32],[6,114,89,16,6]])
    part('J'+i,'2.54 mm',x,y,n*1.27+2,6,n,2.54,start)
  for(let i=0;i<8;i++)part('U'+(i+7),'缓冲器',12+(i%4)*37,41+Math.floor(i/4)*14,5,5,16,.8,20+i*4)
  const banks=[[11,14],[33,14],[48,18],[84,16],[104,15],[121,23],[10,32],[34,28],[48,31],[80,30],[98,45],[119,47],[15,48],[30,46],[81,48],[9,65],[31,55],[51,63],[69,63],[90,61],[119,63],[14,76],[40,76],[63,76],[86,76],[111,76]]
  for(let i=0;i<128;i++){
    const [x,y]=banks[Math.floor(i/5)]
    part(i%2?'R'+(i+1)/2:'C'+(i/2+1),i%2?'10 kΩ':'100 nF',x+i%5*3.35,y,2.35,1.42,2,0,i%3?i%60:1)
  }
  // Five segments per route, grouped into shared routing channels.
  for(let i=0;i<280;i++) {
    const a=pads[i], choices=pads.filter(p=>p.net===a.net&&p.ref!==a.ref&&Math.abs(p.x-a.x)>.1&&Math.abs(p.y-a.y)>.1)
    const b=choices.sort((p,q)=>Math.hypot(p.x-a.x,p.y-a.y)-Math.hypot(q.x-a.x,q.y-a.y))[0]
    const layer=layers[[0,3,0,3,1,2,0][Math.floor(i/6)%7]]
    const dx=b.x-a.x,dy=b.y-a.y,ex=Math.sign(dx),ey=Math.sign(dy)
    const k=Math.min(Math.abs(dx),Math.abs(dy))*.28
    const points=[[a.x,a.y],[a.x+dx*.2,a.y],[a.x+dx*.2+k*ex,a.y+k*ey],[a.x+dx*.2+k*ex,b.y-k*ey],[a.x+dx*.2+2*k*ex,b.y],[b.x,b.y]]
    for(let j=0;j<5;j++){
      const [x1,y1]=points[j],[x2,y2]=points[j+1]
      tracks.push({x1,y1,x2,y2,layer,net:a.net,width:nets.indexOf(a.net)<4?.42:.175})
    }
    if(layer!=='TOP')for(const p of [a,b])if(!p.drill)vias.push({x:p.x,y:p.y,net:a.net,w:.56,h:.56,drill:.25,round:true,layer:'ALL'})
  }
  return {name:'STM32 · 多接口控制板',width,height,layers,nets,components,pads,tracks,vias,holes,
    outline:[[[0,0],[140,0],[140,95],[0,95],[0,0]]],fixture:true}
}
