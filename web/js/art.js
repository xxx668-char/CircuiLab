const paths={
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
 chip:'M3 7h18v10H3zM7 3v4m5-4v4m5-4v4M7 17v4m5-4v4m5-4v4'
}
export const icon=k=>'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[k]+'"/></svg>'
export const logo='<svg class="logo" viewBox="0 0 40 40" fill="none"><path stroke="currentColor" stroke-width="3" d="M33 11 21 4 6 12v16l15 8 12-7M34 20H20m6-6-6-3-8 4v10l8 4 6-3"/><circle cx="19" cy="20" r="3" fill="currentColor"/><circle cx="34" cy="20" r="2.4" fill="currentColor"/></svg>'
const repeat=(n,fn)=>Array.from({length:n},(_,i)=>fn(i)).join('')
export function artwork(){
  const grid=repeat(15,i=>'<path d="M'+(i*14)+' -14v160M-16 '+(i*10)+'h234" opacity=".16"/>')
  function chip(x,y,w,h,n){
    return '<g transform="translate('+x+' '+y+')">'+repeat(n,i=>{
      const a=(i+1)*w/(n+1),b=(i+1)*h/(n+1)
      return '<path stroke-width="1.65" d="M'+a+' -5v5M'+a+' '+h+'v5M-5 '+b+'h5M'+w+' '+b+'h5"/>'
    })+'<rect width="'+w+'" height="'+h+'" rx="2" fill="var(--surface)"/><rect x="4" y="4" width="'+(w-8)+'" height="'+(h-8)+'" opacity=".55"/><circle cx="8" cy="8" r="1.3"/></g>'
  }
  return '<svg class="art" viewBox="0 0 380 226" fill="none" stroke="currentColor" stroke-width="1.1"><g transform="matrix(1.18 -.6 1.05 .58 17 133)">'+grid+
    [22,13,4,0].map((v,i)=>'<rect x="0" y="'+v+'" width="181" height="112" rx="6" opacity="'+(.24+i*.24)+'" fill="var(--surface)"/>').join('')+
    [[8,8],[173,8],[8,104],[173,104]].map(p=>'<circle cx="'+p[0]+'" cy="'+p[1]+'" r="3.2"/>').join('')+
    repeat(7,i=>'<path d="M'+(19+i*5)+' 14v'+(17-i*2)+'l'+(16+i*2)+' '+(16+i*2)+'H74M100 '+(50+i*4)+'h'+(17+i*2)+'l14 -14h26"/><circle cx="'+(19+i*5)+'" cy="12" r="1.7"/>')+
    repeat(6,i=>'<path d="M'+(76+i*4)+' 76v'+(5+i*2)+'l-12 12h-28M'+(80+i*4)+' 35V'+(21+i*2)+'l9 -9h28"/>')+
    repeat(15,i=>'<rect x="'+(95+i*4.5)+'" y="98" width="2.6" height="10" fill="currentColor" opacity=".72"/>')+
    repeat(5,i=>'<rect x="12" y="'+(50+i*8)+'" width="11" height="5"/><rect x="150" y="'+(14+i*4)+'" width="11" height="2"/>')+
    chip(69,36,40,40,11)+chip(32,62,19,19,5)+chip(125,70,21,18,5)+'</g></svg>'
}
