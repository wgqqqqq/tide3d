import * as T from '@tide3d/three'
import { StaticScatter, type Level } from '@tide3d/engine'

const pi = Math.PI
const pine = 0x144952, bark = 0x5a3542, birch = 0xffce86, dark = 0x22243e, brass = 0xf7a951
const mist = 0xfff1c1, coral = 0xd9483e, fur = 0xf48139, sea = 0x287272
const gleam = -0xffae43, ice = -0x6bfdff, rose = -0xff486b
type Shape = 'rock' | 'box' | 'drum' | 'cone' | 'gem' | 'rim' | 'ring'
type Parent = T.Object3D | null

export function group(parent: Parent, x = 0, y = 0, z = 0) {
  const g = new T.Group()
  g.position.set(x, y, z)
  parent?.add(g)
  return g
}

export function workshop(level: Level) {
  const geo = {
    rock: level.own(new T.DodecahedronGeometry(.5)),
    box: level.own(new T.BoxGeometry(1, 1, 1)),
    drum: level.own(new T.CylinderGeometry(.5, .5, 1, 8)),
    cone: level.own(new T.ConeGeometry(.5, 1, 8)),
    gem: level.own(new T.OctahedronGeometry(.5)),
    rim: level.own(new T.CylinderGeometry(.37, .5, 1, 8)),
    ring: level.own(new T.TorusGeometry(.48, .02, 5, 28)),
  }
  const palette = new Map<number,T.MeshStandardMaterial>()
  // Negative swatches are luminous. All groups and instances share these materials.
  function piece(parent: Parent, shape: Shape, swatch: number, x: number, y: number, z: number,
                 w: number, h = w, d = w, rx = 0, ry = 0, rz = 0) {
    let mat = palette.get(swatch)
    if (!mat) {
      mat = level.own(new T.MeshStandardMaterial({
        color: swatch < 0 ? 0x100708 : swatch, roughness: .9, flatShading: true,
        emissive: swatch < 0 ? -swatch : 0, emissiveIntensity: swatch < 0 ? 1.85 : 0,
      }))
      palette.set(swatch, mat)
    }
    const m = new T.Mesh(geo[shape], mat)
    m.position.set(x, y, z)
    m.scale.set(w, h, d)
    m.rotation.set(rx, ry, rz)
    m.castShadow = swatch > 0
    m.receiveShadow = swatch > 0
    parent?.add(m)
    return m
  }
  return piece
}
type Part = ReturnType<typeof workshop>

export function glade(level: Level<'physics'>, piece: Part) {
  const ground = piece(level.root, 'box', 0x80a955, 0, -.45, 0, 29, .9, 29)
  level.body(ground, { type: 'static', size: [29, .9, 29] })
  const wild = level.own(new StaticScatter(level.root, {cellSize: 96}))
  // One continuous ring of rocks marks the edge of the clearing.
  function prop(...args: Parameters<Part>) {
    const m = piece(...args)
    wild.add(m)
    return m
  }
  let seed = 11723
  function rand() {
    seed = seed * 16807 % 2147483647
    return seed / 2147483647
  }
  const range = (s: number) => (rand() * 2 - 1) * s
  for (const s of [-1, 1]) {
    for (const axis of [0, 1]) {
      const block = group(level.root, axis ? 14.25 * s : 0, .2, axis ? 0 : 14.25 * s)
      level.body(block, {type:'static', size: axis ? [1, 1, 30] : [30, 1, 1]})
      for (let i = -14; i <= 14; i++) {
        const q = (14.4 + rand()*.8) * s
        const x = axis ? q : i, z = axis ? i : q
        prop(null, 'rock', rand()>.35 ? 0x627875 : 0x425669, x, .08, z, 1.7, .8+rand(), 1.6, range(.35), range(3))
        if (i%3 === 0) prop(null, 'rock', 0x5e974e, x, .57, z, 1.6, .88, 1.8, 0, range(3))
      }
    }
  }
  piece(level.root,'box',0x47b4b4,0,-.95,0,110,.3,110)
  for (let i = 0; i < 58; i++) {
    const a = i*2.4, r = 34+rand()*22, h = 8+rand()*23
    const x = Math.sin(a)*r, z = Math.cos(a)*r
    prop(null,'cone', i%2 ? 0x3f687e : 0x516083, x, h*.5-2, z, 17, h, 20,0,a)
    if (h>20) prop(null,'cone',0xffefd6, x, h*.88-1.95, z, 4.19,h*.24,4.93,0,a)
  }
  for (let i = 0; i < 156; i++) {
    const a = i*2.399, r = 18+rand()*14, s = .52 + rand()*.88
    let x = Math.sin(a)*r, z = Math.cos(a)*r
    if (Math.max(Math.abs(x),Math.abs(z))<16) continue
    // Keep the near edge open behind the camera.
    if (z > 14 && Math.abs(x)<15 && z<23) continue
    prop(null,'rock',0x3d7860,x,-1,z,8,4,7,0,a)
    prop(null,'rim',bark, x,2*s,z,.83*s,5*s,.83*s)
    if (i%5 === 0) {
      for(let j = -1; j <= 1; j++) {
        prop(null,'rock', j === 0 ? 0xffbf49 : 0xe47234, x+j*1.25*s,(6-Math.abs(j)*1.13)*s,z+range(.7),3.5*s,4.8*s,3.8*s,0,a)
      }
    } else {
      for (let j=0; j<3; j++) {
        const w = (5.7 - j*1.15)*s
        prop(null, 'cone', [pine,0x217764,0x4a965f][j],x,(3.9+j*1.55)*s,z,w,4.8*s,w,0,a)
      }
    }
  }
  // Ochre path, stone compass in the middle, and islands of wildflowers.
  for (let i=-13; i<=13; i++) {
    const x = .33*Math.sin(i*.5)
    prop(null,'drum',i%4 ? 0xd3ae69 : 0xe0bb72,x,.005+rand()*.003,i,2.2+rand()*.7,.012,2.25,0,range(1))
    for (let j=0; j<2; j++) {
      prop(null,'rock',0xf0d08a,x+range(1.15),.014,i+range(.43),.1+rand()*.38,.045,.11,0,range(2))
    }
  }
  for (let i=0; i<28; i++) {
    const a = 2*pi*i/28
    prop(null,'box', i%7 ? 0xaba282 : 0xfbe3a2, Math.sin(a)*3,.024,Math.cos(a)*3,.56,.057,i%7?.27:.62,0,a)
  }
  for (let i=0; i<275; i++) {
    const x=range(13.8), z=range(13.8)
    if (Math.abs(x)<1.65 || Math.hypot(x,z)<3.25) continue
    const blade = i%3?0xc3ce53:0x588f43
    if (i%3===0) prop(null,'drum', i%2?0x74a24d:0x97b34f, x,.004+rand()*.002,z,1.2+rand()*2,.009,.8+rand()*.76,0,range(3))
    for(let j=-1;j<=1;j++) {
      const h=.16+rand()*.29
      prop(null,'gem',blade,x+.12*j,h*.35,z+range(.1),.112,h,.1,0,range(2),-.5*j)
    }
    if(i%4===0) {
      for(let j=0;j<3;j++) prop(null,'rock', i%8===0?0xffdf6b:mist,x+range(.22),.24+rand()*.13,z+range(.14),.14,.11,.14)
    } else if(i%7===0) {
      prop(null,'drum',mist,x,.14,z,.1,.28,.1)
      prop(null,'rim',0xde4b33,x,.3,z,.43,.18,.43)
      prop(null,'rock',mist,x-.045,.41,z+.05,.075,.05,.07)
    }
  }
  // Slim guardian poles on the corners and at the trailhead.
  for (const x of [-11.5,11.5,-2.6,2.6]) {
    for (const z of [-12,12]) {
      const h = Math.abs(x)>4?3.7:2.1
      prop(null,'rim',bark,x,h/2,z,.37,h,.37)
      prop(null,'box',coral,x+.59,h-.47,z,1.25,.48,.09)
      prop(null,'gem',mist,x+.72,h-.47,z,.35,.38,.13)
      prop(null,'drum',brass,x,h-.1,z,.46,.16,.46)
      prop(null,'gem',gleam,x,h+.2,z,.29,.49,.29)
    }
  }
  wild.build()
}

export function ranger(piece: Part) {
  const root = group(null)
  root.rotation.y = pi
  const rig = group(root,0,-.9,0)
  const torso = group(rig,0,.61,0)
  piece(torso,'rim',sea,0,.29,0,.77,.68,.5)
  piece(torso,'drum',brass,0,.02,0,.78,.077,.52)
  piece(torso,'drum',dark,0,.23,0,.704,.104,.49)
  piece(torso,'box',brass,0,.23,.245,.17,.117,.04)
  const legs: T.Group[] = [], arms: T.Group[] = []
  for(const s of [-1,1]) {
    const leg=group(rig,.153*s,.59,0)
    piece(leg,'rim',dark,0,-.18,0,.235,.36,.237)
    piece(leg,'box',bark,0,-.447,.046,.236,.283,.354)
    piece(leg,'drum',brass,0,-.33,0,.265,.057,.26)
    legs.push(leg)
    const arm=group(torso,.368*s,.51,0)
    piece(arm,'rock',sea,0,-.128,0,.3,.393,.332)
    piece(arm,'rim',birch,0,-.285,0,.23,.13,.22)
    piece(arm,'rock',dark,0,-.415,.053,.224,.22,.24)
    arms.push(arm)
  }
  // An oversized split axe and a bedroll strapped over the pack.
  const axe = group(arms[0],-.116,-.43,.123)
  axe.rotation.x = .61
  axe.rotation.z = .41
  piece(axe,'drum',bark,0,.173,0,.073,1.01,.073)
  piece(axe,'box',brass,0,.58,0,.16,.211,.136)
  piece(axe,'gem',0xb5e1d9,-.18,.609,0,.55,.421,.151)
  piece(axe,'box',ice,-.37,.609,0,.056,.328,.1)
  piece(torso,'box',bark,0,.35,-.273,.54,.54,.24)
  piece(torso,'box',0xbf6332,0,.35,-.397,.44,.36,.063)
  piece(torso,'drum',birch,0,.586,-.34,.194,.688,.194,0,0,pi/2)
  for(const s of [-1,1]) piece(torso,'drum',dark,s*.174,.586,-.34,.22,.057,.216,0,0,pi/2)
  piece(torso,'gem',gleam,0,.35,-.436,.13,.18,.04)
  const tail=group(torso,0,.045,-.157)
  piece(tail,'rock',fur,0,.02,-.348,.329,.36,.693,.21)
  piece(tail,'rock',mist,0,.16,-.676,.28,.28,.441,.6)
  const head=group(torso,0,.9,0)
  piece(head,'rock',fur,0,.01,0,.84,.795,.756)
  piece(head,'rock',mist,0,-.09,.282,.49,.293,.33)
  piece(head,'rock',dark,0,-.055,.425,.14,.118,.11)
  for (const s of [-1,1]) {
    piece(head,'cone',dark,s*.245,.309,-.02,.306,.46,.249,0,0,-s*.22)
    piece(head,'cone',fur,s*.239,.251,-.019,.322,.35,.258,0,0,-s*.22)
    piece(head,'cone',mist,s*.24,.284,.051,.151,.197,.117,0,0,-s*.22)
    piece(head,'rock',dark,s*.168,.04,.312,.085,.147,.065)
    piece(head,'rock',mist,s*.166,.068,.341,.027,.042,.021)
    piece(head,'rock',mist,s*.257,-.112,.163,.313,.201,.289)
  }
  piece(torso,'drum',coral,0,.642,0,.826,.184,.658)
  const scarf=group(torso,.246,.664,-.23)
  piece(scarf,'box',coral,.126,-.112,-.262,.183,.077,.67,-.37,-.42)
  piece(scarf,'box',brass,.241,-.215,-.544,.193,.086,.077,-.37,-.42)
  return {
    root,
    pose(time: number, walk: boolean, swing: number, hurt: number) {
      const wave = walk ? Math.sin(time*14) : 0
      for(let i=0;i<2;i++) {
        const step = wave*(i?1:-1)
        legs[i].rotation.x = .62*step
        arms[i].rotation.x = -.46*step - (i===0 ? 1.53*swing : .13)
      }
      torso.position.y = .61+.055*Math.abs(wave)+.018*Math.sin(time*3)
      torso.rotation.y = .13*wave+1.21*swing
      torso.rotation.x = .105*Math.abs(wave)-hurt*.33
      head.rotation.y = .08*Math.sin(time*2)-.65*swing
      tail.rotation.y = .39+.373*Math.sin(time*5)
      scarf.rotation.x = .23*Math.sin(time*8)
    },
  }
}

export function cache(piece: Part, wood: boolean) {
  const root=group(null)
  const stock=group(root)
  if(wood) {
    piece(root,'rim',bark,0,.135,0,.825,.27,.825)
    piece(root,'drum',birch,0,.28,0,.591,.035,.591)
    for(const x of [-.21,0,.21]) {
      const y = x===0 ? .81 : .49
      piece(stock,'drum',0x9b5131,x,y,0,.379,.98,.379,pi/2)
      for (const s of [-1,1]) piece(stock,'drum',birch,x,y,s*.496,.326,.035,.326,pi/2)
    }
    for(const z of [-.255,.255]) piece(stock,'box',coral,0,.668,z,.817,.71,.087)
  } else {
    piece(root,'rock',0x536479,0,.105,0,1.16,.43,.961)
    for(const s of [-1,0,1]) {
      const h= s===0 ? 1.269 : .82
      piece(stock,'gem',brass,.28*s,.14+h*.39,0,.47,h,.483,0,0,-s*.37)
      piece(stock,'gem',gleam,.328*s,.16+h*.5,.09,.256,h*.62,.309,0,0,-s*.37)
    }
  }
  const mark=group(stock,0,1.43,0)
  piece(mark,'gem',wood?ice:gleam,0,0,0,.267,.349,.267)
  return {root,stock,mark}
}

export function campKit(piece: Part) {
  const fire=group(null), lantern=group(null), fence=group(null)
  for(let i=0;i<10;i++) {
    const a=i*.2*pi
    piece(fire,'rock', i%2 ? 0x706670 : 0x544c61,Math.sin(a)*.804,.192,Math.cos(a)*.804,.578,.52,.478,0,a)
  }
  for(const s of [-1,1]) {
    piece(fire,'drum',bark,0,.33,0,.35,1.45,.35,pi/2,s*.797)
    piece(fire,'gem',gleam,s*.264,.756,0,.52,1.115,.592,0,0,-s*.27)
  }
  piece(fire,'gem',-0xff7037,0,1,0,.724,1.842,.734)
  piece(fire,'gem',-0xffee75,0,.826,.215,.549,1.12,.674)
  piece(lantern,'rim',0x53546a,0,.192,0,1.267,.385,1.26)
  piece(lantern,'rim',bark,0,.876,0,.627,1.436,.627)
  for (const y of [.54,1.36,1.62,2.421]) piece(lantern,'drum',brass,0,y,0,y>1.5?.99:.686,.118,y>1.5?.99:.686)
  piece(lantern,'drum',ice,0,2,0,.58,.695,.58)
  for (const x of [-.31,.31]) for (const z of [-.31,.31]) piece(lantern,'box',dark,x,2,z,.097,.812,.097)
  piece(lantern,'cone',pine,0,2.676,0,1.363,.572,1.363)
  piece(lantern,'gem',ice,0,2.981,0,.19,.37,.19)
  for(let i=-2;i<=2;i++) {
    const h=i%2===0?1.1:.937
    piece(fence,'drum',bark,i*.43,h/2,0,.399,h,.394)
    piece(fence,'cone',birch,i*.43,h+.17,0,.399,.34,.395)
    piece(fence,'drum',coral,i*.43,h-.067,0,.422,.092,.417)
  }
  piece(fence,'box',0xa96646,0,.384,.196,2.26,.16,.164)
  piece(fence,'gem',gleam,0,.6,.284,.237,.404,.153)
  return {
    hearth: {model: fire, size: [2,1.23,2] as const, cost: {wood:4,amber:2}},
    lantern: {model: lantern, size: [1.2,2.82,1.2] as const, cost: {wood:3,amber:2}},
    fence: {model: fence, size: [2.26,1.32,.557] as const, cost: {wood:2}},
  }
}

export function wraith(piece: Part, boss: boolean) {
  const root=group(null)
  const shell=group(root)
  const wings: T.Group[]=[]
  const shade=boss?0x6a234c:0x362b55
  piece(shell,'rock',shade,0,0,0,.99,.91,.853)
  piece(shell,'rock',dark,0,-.034,.197,.826,.714,.626)
  piece(shell,'gem',rose,0,-.359,.29,.219,.433,.257)
  for(const s of [-1,1]) {
    piece(shell,'cone',shade,s*.318,.376,0,.271,.617,.252,0,0,-s*.39)
    piece(shell,'gem',rose,s*.152,.051,.491,.239,.155,.073,0,0,s*.28)
    const wing=group(shell,s*.36,0,0)
    piece(wing,'gem',shade,s*.276,.08,0,.893,.586,.214,0,0,s*.47)
    piece(wing,'gem',0xa83769,s*.513,.134,-.07,.605,.258,.184,0,0,s*.74)
    wings.push(wing)
  }
  if(boss) {
    piece(shell,'ring',rose,0,.592,-.103,1,1,1,pi/2)
    root.scale.setScalar(1.43)
  }
  return {
    root,
    pose(t: number, hurt: number) {
      shell.position.y = Math.sin(t*6)*.127
      shell.rotation.x = -.34*hurt+.132*Math.cos(t*5)
      wings[0].rotation.z = .53*Math.sin(t*12)
      wings[1].rotation.z = -.53*Math.sin(t*12)
    },
  }
}
