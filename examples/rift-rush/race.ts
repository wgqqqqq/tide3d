export type Phase = 'ready'|'play'|'pause'|'win'|'loss'
export interface Run {
  phase:Phase; tick:number; lane:number; x:number; from:number; turn:number
  hp:number; cores:number; score:number; shield:number; cooldown:number
  sector:number; hits:number; blocks:number; effect:string; effectAt:number
}
export function fresh():Run {
  return { phase:'ready',tick:0,lane:0,x:0,from:0,turn:0,hp:4,cores:0,score:0,
    shield:0,cooldown:0,sector:1,hits:0,blocks:0,effect:'',effectAt:-100 }
}
// o = sun cell, X = breakwater, ! = laser fence, * = guarded cell.
export const chart:[number,string][] = [
  [160,'oX.'], [330,'!.o'], [510,'.oX'], [705,'X!.'], [880,'.X*'], [1060,'o.!'],
  [1230,'Xo!'], [1380,'!X.'], [1530,'.!o'], [1680,'oXX'], [1810,'!*.'],
  [1950,'.!X'], [2090,'X.o'], [2230,'!oX'], [2360,'oX.'],
  [2490,'X!.'], [2610,'.X*'], [2730,'!oX'], [2850,'oX!'], [2960,'XX.'],
  [3070,'Xo!'], [3170,'!Xo'], [3270,'o!X'], [3370,'X.!'], [3470,'.*X'], [3550,'X!o']
]
export const period=420, duration=102
export function advance(s:Run,dir:number,protect:boolean,sound:(name:string)=>void) {
  if(s.shield) s.shield--
  if(s.cooldown) s.cooldown--
  if(protect && !s.cooldown) {
    s.shield=duration; s.cooldown=period; sound('arm')
  }
  if(dir && Math.abs(s.lane+dir)<=1){
    s.lane+=dir; s.from=s.x; s.turn=17; sound('turn')
  }
  if(s.turn) {
    const f=1-(--s.turn)/17
    s.x=s.from+(s.lane-s.from)*f*f*(3-2*f)
  }
  s.tick++
  s.score++
  s.sector=1+Number(s.tick>=1200)+Number(s.tick>=2400)
  function effect(id:string) {s.effect=id; s.effectAt=s.tick; sound(id)}
  for(const [at,row] of chart){
    if(s.tick!==at) continue
    const lane=Math.round(s.x)
    const what=row[lane+1]
    if(what==='o' && Math.abs(lane-s.x)<.46){
      s.cores++; s.score+=500; effect('sun')
    } else if(what!=='o' && what!=='.'){
      if (s.shield){
        s.blocks++; s.score+=200
        if(what==='*'){s.cores++; s.score+=800; effect('steal')}
        else effect('guard')
      } else {
        s.hits++; s.hp=Math.max(0,s.hp-(what==='!'||what==='*'?2:1))
        effect(what==='X'?'crash':'burn')
      }
    }
  }
  if(!s.hp || s.tick===3600){
    s.phase=s.hp && s.cores>=6?'win':'loss'
    if(s.phase==='win') s.score+=s.hp*400
    sound(s.phase)
  }
}
