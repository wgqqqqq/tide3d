import * as T from '@tide3d/three';
import { studioLight } from './lighting';
import { assets, measure } from './index';
// An independent consumer of the same constructors as the driving game.
type Model = { root: T.Object3D; paint?: T.MeshStandardMaterial };
type Entry = [string, string, string, number, () => Model];
const exhibits: Entry[] = [
  ['运动轿车', '车辆', '多辐轮毂 · 分体尾灯 · 金属漆', -0.97, assets.sedan],
  ['港区货车', '车辆', '双开尾门 · 反光条 · 货厢锁扣', 0.92, assets.truck],
  ['双门跑车', '车辆', '碳纤维尾翼 · 四出排气 · 独立车轮', -0.9, assets.coupe],
  ['岸桥吊机', '港口', '桁架吊臂 · 操作舱 · 悬吊装置', -0.45, assets.crane],
  ['远洋货轮', '港口', '弧形船艏 · 甲板护栏 · 多层货舱', -1.2, assets.ship],
  ['集装箱', '港口', '瓦楞箱板 · 锁杆 · 做旧涂装', -0.99, assets.container],
  ['斜拉桥塔', '基建', '斜拉索 · 通航灯 · 双柱塔身', 0.77, assets.bridge],
  ['车道指示架', '基建', '分道信号 · 警示灯 · 横梁', -0.36, assets.gantry],
  ['滨海路灯', '基建', '悬挑灯臂 · 发光灯带 · 加固底座', 0.53, assets.lamp],
  ['东岸骑楼', '街区', '霓虹招牌 · 玻璃幕墙 · 沿街商铺', -1.06, assets.arcade],
  ['滨海写字楼', '街区', '分层窗灯 · 屋顶机房 · 航空障碍灯', 0.68, assets.tower],
  ['雨后路面', '材质', '积水 · 车辙 · 路面标线', -0.66, assets.asphalt],
];
type UI = {
  list?: (rows: string[][]) => void;
  change?: (n: number, dim: string, color?: string) => void;
  select?: (n: number) => void;
  orbit?: (x: number, y: number) => void;
  scale?: (delta: number) => void;
  repaint?: (c: number) => void;
  spin?: boolean;
  reset?: () => void;
};
const ui = (globalThis as { harborUI?: UI }).harborUI ?? {};
const scene = new T.Scene(),
  camera = new T.PerspectiveCamera(32, 1.6, 0.02, 140);
const renderer = new T.WebGLRenderer({ antialias: true });
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.92;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
document.body.appendChild(renderer.domElement);
scene.background = new T.Color(0x0e1a27);
scene.fog = new T.Fog(0x0e1a27, 10, 23);
scene.environment = studioLight();
scene.environmentIntensity = 0.21;
const key = new T.DirectionalLight(0xffebd0, 2.45);
key.position.set(-4, 7, 5);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
Object.assign(key.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 0.1, far: 24 });
key.shadow.camera.updateProjectionMatrix();
key.shadow.normalBias = 0.004;
key.shadow.bias = -0.00018;
const rim = new T.DirectionalLight(0xa1e5ff, 2.61);
rim.position.set(2, 4, -6);
scene.add(key, rim, new T.HemisphereLight(0xcbdefc, 0xb7aca2, 1));
const podium = new T.Group();
const ground = new T.Mesh(
  new T.PlaneGeometry(100, 100),
  new T.MeshStandardMaterial({ color: 0x152231, roughness: 0.74 }),
);
ground.rotation.x = -Math.PI / 2;
ground.position.y = -0.129;
ground.receiveShadow = true;
podium.add(ground);
for (const [r, h, y, color] of [
  [2.82, 0.124, -0.068, 0x243543],
  [2.824, 0.009, -0.056, 0x60caba],
]) {
  const disc = new T.Mesh(
    new T.CylinderGeometry(r, r, h, 128),
    new T.MeshStandardMaterial({ color, metalness: 0.32, roughness: 0.42 }),
  );
  disc.position.y = y;
  disc.receiveShadow = true;
  podium.add(disc);
}
scene.add(podium);
const cache = new Map<number, Model>();
let index = 0,
  yaw = 0,
  pitch = 0.24,
  zoom = 1,
  extent = 1;
function frame() {
  yaw = exhibits[index][3];
  pitch = index === 11 ? 0.68 : index > 2 ? 0.28 : 0.217;
  zoom = index === 11 ? 0.64 : index === 5 ? 0.85 : index === 6 ? 1.12 : 0.95;
}
function select(n: number) {
  const old = cache.get(index);
  if (old) scene.remove(old.root);
  index = (n + exhibits.length) % exhibits.length;
  let item = cache.get(index);
  if (!item) {
    const model = exhibits[index][4]();
    const box = measure(model.root);
    const size = box.getSize(new T.Vector3());
    const center = box.getCenter(new T.Vector3());
    const k = 4 / Math.max(size.x, size.y, size.z);
    const root = new T.Group();
    root.add(model.root);
    model.root.position.sub(center);
    root.scale.setScalar(k);
    root.userData.label = [size.x, size.y, size.z].map((d) => d.toFixed(2)).join(' × ') + ' m';
    root.userData.height = size.y * k;
    item = { ...model, root };
    cache.set(index, item);
  }
  podium.position.y = -item.root.userData.height / 2;
  extent = item.root.userData.height;
  scene.add(item.root);
  frame();
  ui.change?.(index, item.root.userData.label, item.paint?.color.getHexString());
}
ui.list?.(exhibits.map(([label, section, description]) => [label, section, description]));
ui.select = select;
ui.reset = frame;
ui.orbit = (x, y) => {
  yaw -= x * 0.009;
  pitch = Math.max(0.035, Math.min(1.42, pitch + y * 0.009));
};
ui.scale = (delta) => {
  zoom = Math.min(2.35, Math.max(0.62, zoom * Math.exp(-delta * 0.0012)));
};
ui.repaint = (c) => cache.get(index)?.paint?.color.setHex(c);
addEventListener('keydown', (e) => {
  if (e.code === 'ArrowRight') select(index + 1);
  if (e.code === 'ArrowLeft') select(index - 1);
  if (e.code === 'KeyR') frame();
});
function resize() {
  renderer.setPixelRatio(Math.min(1.75, 1950 / innerWidth, 1260 / innerHeight));
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
resize();
addEventListener('resize', resize);
select(0);
let last = 0;
renderer.setAnimationLoop((now) => {
  if (ui.spin) yaw += Math.min(0.06, (now - last) / 1000) * 0.28;
  last = now;
  const radius =
    Math.max(5.8, 5.42 + extent * 1.66, 5.4 / Math.min(1, camera.aspect * 0.73)) / zoom;
  camera.position.set(
    radius * Math.sin(yaw) * Math.cos(pitch),
    radius * Math.sin(pitch),
    radius * Math.cos(yaw) * Math.cos(pitch),
  );
  camera.lookAt(0, 0, 0);
  renderer.render(scene, camera);
});
