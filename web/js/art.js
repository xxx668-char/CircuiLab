const paths={
 robot:'M4 9h16v8H4zM8 9V5h8v4M2 11v5m20-5v5M7 17v3m10-3v3M8 12v2m8-2v2',
 W:'M6 17h3l7-10h2M2 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0M18 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
 G:'M2 7h5l5 10h10M12 7h8m-3-3 3 3-3 3',
 cube:'M12 2l9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M8 5l9 5',
 D:'M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4',
 rotate:'M20 10a8 8 0 1 0-1 7M20 4v6h-6M9 9h6v6H9z',
 diff:'M3 5h12v14H3zM18 5h3v3m0 3v2m0 3v3h-3M6 12h6m-3-3v6',
 delivery:'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10M8 5l9 4v4',
 catalog:'M3 5h7v15H3zM6 8h1m6-3 5-1 4 15-5 1z',
 launchpad:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 workbench:'M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
 tasks:'M10 5h11M10 12h11M10 19h11M3 5l1 1 3-3M3 12l1 1 3-3M3 19l1 1 3-3',
 settings:'M4 6h8m4 0h4M4 18h4m4 0h8M4 12h3m4 0h9 M12 4h4v4h-4z M7 10h4v4H7z M8 16h4v4H8z',
 sun:'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
 moon:'M20 15A9 9 0 0 1 9 3a9 9 0 1 0 11 12Z',
 folder:'M3 18V5h6l2 3h9v3M3 19l3-8h16l-3 8Z',
 arrow:'M4 12h16m-6-6 6 6-6 6',run:'M6 4v16l14-8Z',
 plus:'M12 4v16M4 12h16',clock:'M3 12a9 9 0 1 0 2-6L3 9m0-5v5h5m4-2v6l4 2',
 pulse:'M2 12h5l3-8 4 16 3-8h5', terminal:'M4 6l6 6-6 6m9-1h7',link:'M9 14l6-6M6 11l-2 2a5 5 0 0 0 7 7l3-3M10 7l3-3a5 5 0 0 1 7 7l-2 2',
 search:'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
 V:'M5 3l15 9-7 1-4 7Z',B:'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M3 12h.1M21 12h.1M12 3h.1M12 21h.1',
 M:'M3 16L16 3l5 5L8 21ZM7 12l3 3m1-7 2 2m1-5 3 3',K:'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M9 9h6v6H9z',
 layers:'M2 8l10-5 10 5-10 5ZM2 12l10 5 10-5M2 16l10 5 10-5',
 ai:'M10 3c0 6-3 9-8 9 5 0 8 3 8 9 0-6 3-9 8-9-5 0-8-3-8-9Zm9-1v6m-3-3h6',
 clip:'M20 11l-9 9a5.5 5.5 0 0 1-8-8l10-10a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9',
 close:'M5 5l14 14M5 19 19 5',file:'M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6m-6 4h5',
 chip:'M3 7h18v10H3zM7 3v4m5-4v4m5-4v4M7 17v4m5-4v4m5-4v4',
 panelLeft:'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM9 3v18',
 panelRight:'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM15 3v18',
 focus:'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
 sliders:'M4 21v-7m0-4V3m8 18v-9m0-4V3m8 18v-5m0-4V3M2 14h4m4-6h4m4 8h4'
}
export const icon=k=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[k]+'"/></svg>'
export const logo='<svg class="logo" viewBox="0 0 256 256" fill="none" aria-hidden="true"><defs><linearGradient id="cl-bg" x1="20" y1="16" x2="236" y2="244" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#192235"/><stop offset="1" stop-color="#090C12"/></linearGradient><linearGradient id="cl-cu" x1="48" y1="42" x2="188" y2="210" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#FBBF24"/><stop offset="0.52" stop-color="#D97736"/><stop offset="1" stop-color="#EA580C"/></linearGradient><linearGradient id="cl-sig" x1="128" y1="128" x2="216" y2="128" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#6366F1"/><stop offset="1" stop-color="#38BDF8"/></linearGradient></defs><rect x="8" y="8" width="240" height="240" rx="56" fill="url(#cl-bg)" stroke="#334155" stroke-width="5"/><path d="M180 86 L128 54 L68 88 L68 168 L128 202 L180 170" stroke="url(#cl-cu)" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/><path d="M150 105 L128 92 L98 109 L98 147 L128 164 L150 151" stroke="url(#cl-cu)" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" opacity=".92"/><circle cx="180" cy="86" r="11" fill="#0F172A" stroke="#FBBF24" stroke-width="5.5"/><circle cx="180" cy="170" r="11" fill="#0F172A" stroke="#EA580C" stroke-width="5.5"/><path d="M132 128 H198" stroke="url(#cl-sig)" stroke-width="12" stroke-linecap="round"/><circle cx="132" cy="128" r="15" fill="#0F172A" stroke="#6366F1" stroke-width="6"/><circle cx="132" cy="128" r="6" fill="#38BDF8"/><circle cx="200" cy="128" r="12" fill="#38BDF8"/></svg>'
const repeat=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('')
export function artwork(){
  const W=196,H=124,T=11
  const iso=(x,y,z=0)=>[+(34+x*1.04+y*.88).toFixed(1),+(122-x*.46+y*.44-z).toFixed(1)]
  const pts=list=>list.map(([x,y,z])=>iso(x,y,z).join(',')).join(' ')
  const poly=(list,fill,extra='')=>'<polygon points="'+pts(list)+'" fill="'+fill+'"'+extra+'/>'
  const line=(list,stroke,sw=1.1,extra='')=>'<polyline points="'+pts(list)+'" fill="none" stroke="'+stroke+'" stroke-width="'+sw+'" stroke-linecap="round" stroke-linejoin="round"'+extra+'/>'
  const box=(x,y,w,h,z0,z1,top,left,right,stroke='')=>{
    const st=stroke?' stroke="'+stroke+'" stroke-width=".55" stroke-linejoin="round"':''
    return poly([[x,y,z0],[x,y+h,z0],[x,y+h,z1],[x,y,z1]],left,st)+
      poly([[x,y+h,z0],[x+w,y+h,z0],[x+w,y+h,z1],[x,y+h,z1]],right,st)+
      poly([[x,y,z1],[x+w,y,z1],[x+w,y+h,z1],[x,y+h,z1]],top,st)
  }
  const padRect=(x,y,w,h,fill='url(#pcb-gold)',op=1)=>poly([[x,y,0],[x+w,y,0],[x+w,y+h,0],[x,y+h,0]],fill,op<1?' opacity="'+op+'"':'')
  const via=(x,y,r=1.8,ring='#E5B15B',inner='#091916')=>{
    const [cx,cy]=iso(x,y,0)
    return '<ellipse cx="'+cx+'" cy="'+cy+'" rx="'+r+'" ry="'+(r*.6).toFixed(2)+'" fill="'+ring+'"/>'+
      '<ellipse cx="'+cx+'" cy="'+cy+'" rx="'+(r*.44).toFixed(2)+'" ry="'+(r*.27).toFixed(2)+'" fill="'+inner+'"/>'
  }
  const hole=(x,y,r=5.2)=>{
    const [cx,cy]=iso(x,y,0)
    return '<ellipse cx="'+cx+'" cy="'+cy+'" rx="'+r+'" ry="'+(r*.56).toFixed(2)+'" fill="url(#pcb-gold)"/>'+
      '<ellipse cx="'+cx+'" cy="'+cy+'" rx="'+(r*.6).toFixed(2)+'" ry="'+(r*.34).toFixed(2)+'" fill="#071311" stroke="#5C4420" stroke-width=".6"/>'
  }
  const smd=(x,y,w,h,vert,body,z=2.3,cap='#C7D2DF',capSide='#8D9BAE',capTop='#E2E8F0')=>{
    const parts=[]
    if(vert){
      const e=Math.max(1.4,h*.24)
      parts.push(padRect(x-.6,y-1,w+1.2,e+1.2,'#D49D4A',.85),padRect(x-.6,y+h-e-.2,w+1.2,e+1.2,'#D49D4A',.85))
      parts.push(box(x,y,w,e,0,z,capTop,cap,capSide))
      parts.push(box(x,y+e,w,h-e*2,0,z-.1,body[0],body[1],body[2]))
      parts.push(box(x,y+h-e,w,e,0,z,capTop,cap,capSide))
    }else{
      const e=Math.max(1.4,w*.24)
      parts.push(padRect(x-1,y-.6,e+1.2,h+1.2,'#D49D4A',.85),padRect(x+w-e-.2,y-.6,e+1.2,h+1.2,'#D49D4A',.85))
      parts.push(box(x,y,e,h,0,z,capTop,cap,capSide))
      parts.push(box(x+e,y,w-e*2,h,0,z-.1,body[0],body[1],body[2]))
      parts.push(box(x+w-e,y,e,h,0,z,capTop,cap,capSide))
    }
    return parts.join('')
  }
  const capBody=['#B9824C','#8F6034','#704825']
  const resBody=['#2B3342','#1D2330','#131822']
  const lead=(x,y,w,h)=>box(x,y,w,h,0,1.2,'#DDE5EF','#94A3B8','#64748B')
  const qfpLeads=(x,y,w,h,n)=>{
    const out=[]
    for(let i=0;i<n;i++){
      const px=x+(i+1)*w/(n+1)-.7,py=y+(i+1)*h/(n+1)-.7
      out.push(padRect(px,y-3.6,1.4,3.4,'#D49D4A',.82),padRect(px,y+h+.2,1.4,3.4,'#D49D4A',.82))
      out.push(padRect(x-3.6,py,3.4,1.4,'#D49D4A',.82),padRect(x+w+.2,py,3.4,1.4,'#D49D4A',.82))
      out.push(lead(px,y-2.6,1.4,2.8),lead(px,y+h-.2,1.4,2.8))
      out.push(lead(x-2.6,py,2.8,1.4),lead(x+w-.2,py,2.8,1.4))
    }
    return out.join('')
  }

  // Board substrate with chamfered corners and 4-layer copper core stripes
  const boardOutline=[[4,0],[W-4,0],[W,4],[W,H-4],[W-4,H],[4,H],[0,H-4],[0,4]]
  const shadowPoly=poly([[4,0,-21],[W-2,0,-21],[W+2,6,-21],[W+2,H+2,-21],[W-4,H+4,-21],[4,H+4,-21],[-2,H-2,-21],[-2,6,-21]],'url(#pcb-shadow)',' filter="url(#pcb-blur)"')
  const sideL=poly([[0,4,0],[0,H-4,0],[0,H-4,-T],[0,4,-T]],'#0A1A17')
  const sideF=poly([[0,H-4,0],[4,H,0],[4,H,-T],[0,H-4,-T]],'#081513')
  const sideR=poly([[4,H,0],[W-4,H,0],[W-4,H,-T],[4,H,-T]],'#06110F')
  const sideC=poly([[W-4,H,0],[W,H-4,0],[W,H-4,-T],[W-4,H,-T]],'#050E0C')
  const coreStripes=
    line([[0,5,-3.6],[0,H-4,-3.6],[4,H,-3.6],[W-4,H,-3.6],[W,H-4,-3.6]],'#B4682E',.85,' opacity=".72"')+
    line([[0,5,-7.2],[0,H-4,-7.2],[4,H,-7.2],[W-4,H,-7.2],[W,H-4,-7.2]],'#8D5328',.8,' opacity=".58"')
  const topFace=poly(boardOutline,'url(#pcb-top)',' stroke="#2F665B" stroke-width=".85"')
  const sheen=poly([[4,0,0],[W-4,0,0],[W,4,0],[112,H*.52,0],[0,H*.42,0],[0,4,0]],'url(#pcb-sheen)')
  const silk=line([[10,6,0],[W-10,6,0],[W-6,10,0],[W-6,H-10,0],[W-10,H-6,0],[10,H-6,0],[6,H-10,0],[6,10,0],[10,6,0]],'rgba(226,232,240,.22)',.7)
  const copperPour=poly([[20,22,0],[64,22,0],[68,26,0],[68,78,0],[24,78,0],[20,74,0]],'rgba(217,119,54,.11)',' stroke="rgba(245,158,11,.24)" stroke-width=".6"')
  const grid=repeat(9,i=>line([[20+i*19,8,0],[20+i*19,H-8,0]],'rgba(94,234,212,.06)',.55))+
    repeat(6,i=>line([[8,18+i*18,0],[W-8,18+i*18,0]],'rgba(94,234,212,.06)',.55))

  // Traces (copper power/fanout + indigo/cyan AI-routed high-speed bus)
  const traces=[
    // Power & buck routing
    line([[46,42,0],[56,42,0],[64,50,0],[76,50,0]],'#D98A3C',2.1,' opacity=".86"'),
    line([[46,56,0],[58,56,0],[68,46,0],[76,46,0]],'#D98A3C',1.5,' opacity=".8"'),
    // Crystal differential pair
    line([[110,41,0],[118,33,0],[131,33,0]],'#E5B15B',1.05,' opacity=".88"'),
    line([[114,44,0],[121,37,0],[131,37,0]],'#E5B15B',1.05,' opacity=".88"'),
    // MCU fanout bus to edge header fingers
    repeat(7,i=>line([[78+i*4.6,82,0],[78+i*4.6,92-i*.6,0],[68+i*6.4,102,0],[68+i*6.4,111,0]],'#C9833C',1.0,' opacity=".82"')),
    // MCU left bus to decoupling & test points
    repeat(4,i=>line([[74,56+i*5,0],[60-i*2,56+i*5,0],[54-i*2,62+i*5,0]],'#C9833C',.95,' opacity=".76"')),
    // AI-routed high-speed bus (indigo → cyan, echoes CircuiLab brand mark)
    line([[116,52,0],[130,52,0],[138,44,0],[156,44,0],[166,54,0]],'url(#pcb-ai)',1.75),
    line([[116,56,0],[132,56,0],[140,48,0],[154,48,0],[166,60,0]],'url(#pcb-ai)',1.75),
    line([[116,60,0],[128,60,0],[132,64,0],[148,64,0]],'#6366F1',1.2,' opacity=".82"'),
    line([[96,36,0],[96,24,0],[108,14,0],[148,14,0],[156,22,0]],'url(#pcb-ai)',1.3,' opacity=".86"'),
    // Header trace return to right flash/USB
    line([[116,68,0],[124,68,0],[124,78,0],[132,86,0],[152,86,0],[160,78,0]],'#38BDF8',1.05,' opacity=".72"'),
    line([[32,96,0],[46,96,0],[54,88,0],[74,88,0]],'#C9833C',1.15,' opacity=".76"')
  ].join('')

  // Gold header edge pads & SWD test pads
  const headerPads=repeat(12,i=>padRect(24+i*7.6,109.5,4.2,8.5,'url(#pcb-gold)',.92))
  const swdPads=repeat(5,i=>{
    const [cx,cy]=iso(152,16+i*6,0)
    return '<ellipse cx="'+cx+'" cy="'+cy+'" rx="2.4" ry="1.35" fill="url(#pcb-gold)"/>'
  })
  const vias=[
    [26,28],[32,28],[62,28],[62,36],[62,46],[62,64],[62,74],
    [118,22],[124,22],[138,20],[156,44],[156,48],[148,64],
    [146,90],[152,90],[160,78],[50,94],[118,86],[124,86]
  ].map(([x,y],i)=>via(x,y,i===10||i===11?2.1:1.55,i>=10&&i<=12?'#67E8F9':'#E5B15B')).join('')

  // Corner mounting holes
  const holes=[[11,11],[W-11,11],[11,H-11],[W-11,H-11]].map(([x,y])=>hole(x,y)).join('')

  // Tiny PCB status LEDs with soft glow
  const [lgx,lgy]=iso(164,25,2.1)
  const [lbx,lby]=iso(164,34,2.1)
  const leds=
    smd(160,23,8,4.2,false,['#0F5132','#0A3622','#062014'],1.9)+
    '<circle cx="'+lgx+'" cy="'+lgy+'" r="7" fill="url(#pcb-led-g)"/>'+
    '<ellipse cx="'+lgx+'" cy="'+lgy+'" rx="1.6" ry=".95" fill="#6EE7B7"/>'+
    smd(160,32,8,4.2,false,['#1E3A8A','#172554','#0F172A'],1.9)+
    '<circle cx="'+lbx+'" cy="'+lby+'" r="7" fill="url(#pcb-led-b)"/>'+
    '<ellipse cx="'+lbx+'" cy="'+lby+'" rx="1.6" ry=".95" fill="#7DD3FC"/>'

  // 3D components painter-sorted back-to-front by (y - x)
  const comps=[
    // Crystal Y1
    {d:29-138,s:padRect(130.5,22,4,5,'#D49D4A',.85)+padRect(130.5,29,4,5,'#D49D4A',.85)+padRect(143.5,22,4,5,'#D49D4A',.85)+padRect(143.5,29,4,5,'#D49D4A',.85)+
      box(131.5,22.5,15,11,0,1.4,'#8B95A5','#5C6675','#434C59')+
      box(132.3,23.2,13.4,9.6,1.4,4.4,'url(#pcb-metal-top)','#98A4B3','#6D798A','rgba(255,255,255,.22)')},
    // Inductor L1 (shielded buck choke)
    {d:34-36,s:padRect(28,28,4.5,16,'#D49D4A',.85)+padRect(47.5,28,4.5,16,'#D49D4A',.85)+
      box(30,26.5,20,19,0,9.2,'url(#pcb-choke)','#242A36','#151A22','rgba(255,255,255,.08)')+
      box(29.2,32.5,1.2,7,0,3.2,'#CBD5E1','#94A3B8','#64748B')+
      box(49.6,32.5,1.2,7,0,3.2,'#CBD5E1','#94A3B8','#64748B')},
    // Central LQFP-48 MCU U1
    {d:58-96,s:qfpLeads(76,38,40,40,10)+
      box(76,38,40,40,0,5.2,'url(#pcb-ic)','#181E28','#0E121A','rgba(255,255,255,.08)')+
      poly([[80,42,5.2],[112,42,5.2],[112,74,5.2],[80,74,5.2]],'none',' stroke="rgba(148,163,184,.18)" stroke-width=".65"')+
      (()=>{const [dx,dy]=iso(83.5,45.5,5.3);return '<ellipse cx="'+dx+'" cy="'+dy+'" rx="1.8" ry="1.05" fill="#E5B15B"/>'})()+
      line([[88,58,5.3],[94,54,5.3],[102,54,5.3],[106,58,5.3]],'rgba(56,189,248,.48)',1.1)+
      line([[88,63,5.3],[104,63,5.3]],'rgba(229,177,91,.36)',.9)},
    // Buck Regulator U2
    {d:64-36,s:qfpLeads(32,58,14,14,4)+box(32,58,14,14,0,3.4,'#222836','#161B25','#0D1119','rgba(255,255,255,.08)')+
      (()=>{const [dx,dy]=iso(35,61,3.5);return '<ellipse cx="'+dx+'" cy="'+dy+'" rx="1" ry=".6" fill="#E5B15B"/>'})()},
    // SPI Flash U3
    {d:76-138,s:qfpLeads(130,68,18,14,4)+box(130,68,18,14,0,4.1,'#202634','#141923','#0C1018','rgba(255,255,255,.08)')+
      (()=>{const [dx,dy]=iso(133.5,71.5,4.2);return '<ellipse cx="'+dx+'" cy="'+dy+'" rx="1.2" ry=".7" fill="#94A3B8"/>'})()},
    // USB-C Receptacle J1 overhanging right edge
    {d:62-182,s:box(171,48,29,25,0,9.6,'url(#pcb-metal-top)','#8D99A8','#647082','rgba(255,255,255,.28)')+
      poly([[200,52.5,2.3],[200,68.5,2.3],[200,68.5,7.4],[200,52.5,7.4]],'#0B1018')+
      poly([[199.6,55,4.6],[199.6,66,4.6],[199.6,66,5.3],[199.6,55,5.3]],'#D49D4A')+
      line([[176,48,9.6],[195,48,9.6],[195,73,9.6]],'rgba(255,255,255,.32)',.65)+
      padRect(166,51,5,3,'#D49D4A',.9)+padRect(166,57,5,3,'#D49D4A',.9)+padRect(166,63,5,3,'#D49D4A',.9)+padRect(166,69,5,3,'#D49D4A',.9)},
    // Decoupling capacitors & resistors (0603)
    {d:20-80,s:smd(78,18,8.5,4.6,false,capBody)},
    {d:20-92,s:smd(90,18,8.5,4.6,false,capBody)},
    {d:26-114,s:smd(111,22,4.6,8.5,true,capBody)},
    {d:30-154,s:smd(152,22,4.6,8.5,true,resBody)},
    {d:42-22,s:smd(18,36,4.6,9,true,capBody)},
    {d:52-22,s:smd(18,48,4.6,9,true,capBody)},
    {d:62-22,s:smd(18,60,4.6,9,true,resBody)},
    {d:76-50,s:smd(48,74,9,4.6,false,capBody)},
    {d:84-54,s:smd(52,82,9,4.6,false,resBody)},
    {d:88-88,s:smd(84,86,9,4.6,false,capBody)},
    {d:88-100,s:smd(96,86,9,4.6,false,resBody)},
    {d:86-116,s:smd(113,82,4.6,8.5,true,capBody)},
    {d:94-136,s:smd(132,91,9,4.6,false,capBody)},
    {d:94-148,s:smd(144,91,9,4.6,false,resBody)},
    {d:40-154,s:leds}
  ].sort((a,b)=>a.d-b.d).map(c=>c.s).join('')

  // Pin 1 silkscreen triangle & tiny reference marks
  const pin1=poly([[71,36,0],[74,36,0],[72.5,33.5,0]],'#E5B15B',' opacity=".9"')

  return '<svg class="art" viewBox="0 0 420 242" fill="none" aria-hidden="true">'+
    '<defs>'+
      '<linearGradient id="pcb-top" x1="40" y1="30" x2="360" y2="200" gradientUnits="userSpaceOnUse">'+
        '<stop offset="0" stop-color="#194138"/><stop offset=".48" stop-color="#112E28"/><stop offset="1" stop-color="#0B201C"/>'+
      '</linearGradient>'+
      '<linearGradient id="pcb-sheen" x1="50" y1="10" x2="260" y2="160" gradientUnits="userSpaceOnUse">'+
        '<stop offset="0" stop-color="#6EE7B7" stop-opacity=".13"/><stop offset=".6" stop-color="#6EE7B7" stop-opacity=".02"/><stop offset="1" stop-color="#6EE7B7" stop-opacity="0"/>'+
      '</linearGradient>'+
      '<linearGradient id="pcb-gold" x1="0" y1="0" x2="1" y2="1">'+
        '<stop offset="0" stop-color="#FDE68A"/><stop offset=".48" stop-color="#E5B15B"/><stop offset="1" stop-color="#B4732A"/>'+
      '</linearGradient>'+
      '<linearGradient id="pcb-ai" x1="180" y1="30" x2="340" y2="110" gradientUnits="userSpaceOnUse">'+
        '<stop offset="0" stop-color="#818CF8"/><stop offset=".55" stop-color="#6366F1"/><stop offset="1" stop-color="#38BDF8"/>'+
      '</linearGradient>'+
      '<linearGradient id="pcb-ic" x1="0" y1="0" x2="1" y2="1">'+
        '<stop offset="0" stop-color="#2D3546"/><stop offset=".55" stop-color="#1F2532"/><stop offset="1" stop-color="#151923"/>'+
      '</linearGradient>'+
      '<linearGradient id="pcb-choke" x1="0" y1="0" x2="1" y2="1">'+
        '<stop offset="0" stop-color="#404A5E"/><stop offset=".6" stop-color="#2E3544"/><stop offset="1" stop-color="#1F2430"/>'+
      '</linearGradient>'+
      '<linearGradient id="pcb-metal-top" x1="0" y1="0" x2="1" y2="1">'+
        '<stop offset="0" stop-color="#E6EDF5"/><stop offset=".45" stop-color="#C0CAD8"/><stop offset="1" stop-color="#8F9DAE"/>'+
      '</linearGradient>'+
      '<radialGradient id="pcb-led-g"><stop offset="0" stop-color="#34D399" stop-opacity=".68"/><stop offset="1" stop-color="#10B981" stop-opacity="0"/></radialGradient>'+
      '<radialGradient id="pcb-led-b"><stop offset="0" stop-color="#38BDF8" stop-opacity=".68"/><stop offset="1" stop-color="#3B82F6" stop-opacity="0"/></radialGradient>'+
      '<linearGradient id="pcb-shadow" x1="0" y1="0" x2="1" y2="1">'+
        '<stop offset="0" stop-color="#05080F" stop-opacity=".28"/><stop offset="1" stop-color="#05080F" stop-opacity=".14"/>'+
      '</linearGradient>'+
      '<linearGradient id="pcb-fade-g" x1="0" y1="0" x2="1" y2="0">'+
        '<stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".16" stop-color="#fff" stop-opacity=".92"/><stop offset=".28" stop-color="#fff" stop-opacity="1"/><stop offset="1" stop-color="#fff" stop-opacity="1"/>'+
      '</linearGradient>'+
      '<mask id="pcb-fade"><rect width="420" height="242" fill="url(#pcb-fade-g)"/></mask>'+
      '<filter id="pcb-blur" x="-12%" y="-12%" width="124%" height="124%"><feGaussianBlur stdDeviation="8"/></filter>'+
    '</defs>'+
    '<g mask="url(#pcb-fade)" transform="translate(36 8)">'+
      shadowPoly+sideL+sideF+sideR+sideC+coreStripes+topFace+sheen+grid+copperPour+silk+headerPads+swdPads+traces+vias+holes+pin1+comps+
    '</g></svg>'
}
