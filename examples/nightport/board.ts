import * as T from '@tide3d/three';
import { upgradeCost, type Ledger } from './operations';

// A single small cut-out atlas in the final display pass. Fixed glyphs keep
// the bridge display legible and identical without canvas or a font package.
const font: Record<string, string> = {
  A: '25755',
  B: '65656',
  C: '34443',
  D: '65556',
  E: '74647',
  F: '74644',
  G: '34553',
  H: '55755',
  I: '72227',
  J: '11152',
  K: '55655',
  L: '44447',
  M: '57755',
  N: '57775',
  O: '25552',
  P: '65644',
  Q: '25573',
  R: '65655',
  S: '34216',
  T: '72222',
  U: '55557',
  V: '55552',
  W: '55775',
  X: '55255',
  Y: '55222',
  Z: '71247',
  '0': '75557',
  '1': '26227',
  '2': '71247',
  '3': '71317',
  '4': '55711',
  '5': '74617',
  '6': '64757',
  '7': '71122',
  '8': '75757',
  '9': '75713',
  '-': '00700',
  '/': '11244',
  '+': '02720',
  '.': '00002',
  ':': '02020',
};
const aqua = 0x67ffde,
  orange = 0xffb467,
  paper = 0xffedcf,
  navy = 0x0c2036;
const w = 384,
  h = 48;
type Report = { active: number; tick: number; deliveries: number; detours: number };

export class HarbourBoard {
  private readonly pixels = new Uint8Array(w * h * 4);
  private readonly image = new T.DataTexture(this.pixels, w, h);
  private readonly mesh: T.Mesh<T.BufferGeometry, T.ShaderMaterial>;
  private flash = '';
  private timeout = 0;
  private last = '';
  constructor(root: T.Scene) {
    // The 16:10 world is laid out on a 432 x 270 logical grid.
    const xyz: number[] = [],
      uv: number[] = [],
      indices: number[] = [];
    function strip(x: number, y: number, u: number, v: number, width: number, height: number) {
      const n = xyz.length / 3;
      for (const [i, j] of [
        [0, 0],
        [0, height],
        [width, height],
        [width, 0],
      ] as const) {
        xyz.push((x + i) / 216 - 1, 1 - (y + j) / 135, 0);
        uv.push((u + i) / w, (v + j) / h);
      }
      indices.push(n, n + 1, n + 2, n, n + 2, n + 3);
    }
    strip(7, 7, 0, 0, 117, 30);
    strip(309, 7, 128, 0, 116, 30);
    strip(31, 249, 0, 32, 370, 14);
    const geometry = new T.BufferGeometry();
    geometry.setIndex(indices);
    geometry.setAttribute('position', new T.Float32BufferAttribute(xyz, 3));
    geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
    const material = new T.ShaderMaterial({
      uniforms: { panel: { value: this.image } },
      vertexShader:
        'varying vec2 coords; void main(){ coords=uv; gl_Position=vec4(position,1.0); }',
      fragmentShader:
        'varying vec2 coords;uniform sampler2D panel;void main(){gl_FragColor=texture2D(panel,coords);}',
      depthTest: false,
      depthWrite: false,
      transparent: true,
      toneMapped: false,
    });
    this.mesh = new T.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10001;
    root.add(this.mesh);
  }
  private rect(x: number, y: number, width: number, height: number, color: number, alpha = 255) {
    for (let j = 0; j < height; j++) {
      let p = ((j + y) * w + x) * 4;
      for (let i = 0; i < width; i++) {
        this.pixels[p++] = color >> 16;
        this.pixels[p++] = color >> 8;
        this.pixels[p++] = color;
        this.pixels[p++] = alpha;
      }
    }
  }
  private text(x: number, y: number, label: string, color: number) {
    for (const c of label) {
      const rows = font[c];
      if (rows)
        for (let j = 0; j < 5; j++)
          for (let i = 0; i < 3; i++)
            if (+rows[j]! & (4 >> i)) this.rect(x + i, y + j, 1, 1, color);
      x += 4;
    }
  }
  notify(message: string) {
    this.flash = message;
    this.timeout = 100;
  }
  update(p: Ledger, r: Report, broken: boolean, overview: boolean) {
    const cost = upgradeCost(p);
    const job = p.contract;
    const line =
      this.timeout-- > 0
        ? this.flash
        : job
          ? 'LOAD ' +
            Math.min(8, job.loaded) +
            '/8  ' +
            (r.detours > job.detoursAtStart ? 'ROUTED' : 'C DIVERT') +
            '  ' +
            Math.ceil((job.deadline - r.tick) / 60) +
            'S'
          : cost
            ? 'U CRANE ' + cost + ' CR'
            : 'CRANES AT MAX';
    const lane = p.closed ? 'DETOUR' : 'OPEN';
    const action = broken ? 'WASD PILOT' : 'W MOVE   E BREAK';
    const tools =
      action +
      '   M ' +
      (overview ? 'HELM' : 'MAP') +
      '   C ' +
      (p.closed ? 'OPEN' : 'DIVERT') +
      '   B JOB 40   U UPGRADE   P SAVE   R RESET';
    this.paint(
      [
        'NIGHTPORT / 07',
        r.active + ' SHIPS  /  ' + lane,
        r.deliveries + ' LOADS  /  ' + p.contracts + ' JOBS',
        p.credits + ' CR',
        'CRANE LV ' + p.level + '  /  ' + p.level * 4 + ' CR',
        line,
      ],
      tools,
      p.closed,
    );
  }
  paint(lines: [string, string, string, string, string, string], tools: string, alert: boolean) {
    const stamp = [...lines, tools, alert].join('|');
    if (stamp === this.last) return;
    this.last = stamp;
    this.pixels.fill(0);
    for (const [x, y, width, height] of [
      [0, 0, 117, 30],
      [128, 0, 116, 30],
      [0, 32, 370, 14],
    ] as const) {
      this.rect(x + 2, y, width - 4, height, navy, 235);
      this.rect(x, y + 2, 2, height - 4, navy, 235);
      this.rect(x + width - 2, y + 2, 2, height - 4, navy, 235);
    }
    this.rect(0, 2, 1, 26, aqua);
    this.rect(243, 2, 1, 26, orange);
    this.rect(6, 7, 9, 1, orange);
    this.rect(7, 8, 7, 1, orange);
    this.rect(8, 4, 3, 3, orange);
    this.rect(12, 5, 2, 2, orange);
    this.text(19, 4, lines[0].slice(0, 23), orange);
    this.text(6, 13, lines[1].slice(0, 26), alert ? orange : aqua);
    this.text(6, 21, lines[2].slice(0, 26), paper);
    this.text(134, 4, lines[3].slice(0, 26), orange);
    this.text(134, 13, lines[4].slice(0, 26), paper);
    this.text(134, 21, lines[5].slice(0, 26), aqua);
    tools = tools.slice(0, 90);
    this.text(Math.floor((370 - tools.length * 4) / 2), 37, tools, paper);
    this.image.needsUpdate = true;
  }
  dispose() {
    this.mesh.removeFromParent();
    this.mesh.material.dispose();
    this.mesh.geometry.dispose();
    this.image.dispose();
  }
}
