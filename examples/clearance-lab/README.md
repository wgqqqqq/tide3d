# Clearance · 通行与镜头

按空格循环切换门宽，E 改变球形货舱的直径，C 切换跟随镜头。三个按钮也能点击或触摸。[控制逻辑](main.ts)和[造型](dock.ts)分开，适合替换自己的场景。

```sh
cargo tide play examples/clearance-lab/main.ts --platform web
cargo tide play examples/clearance-lab/main.ts --platform macos
node tools/three/reference/clearance-lab.mjs all
```

两扇运动学闸门沿 Z 轴开合，探测沿 X 轴前进 10 米。薄荷色是射线，金色标出货舱两侧。距离读自最近一次物理步，白点标在障碍表面。货舱直接显示探测结果，不施加物理冲量。

```ts
const limits = { maxDistance: 10, exclude: body };
const sight = game.physics.raycast(origin, forward, limits);
const hit = game.physics.sweepSphere(origin, radius, forward, limits);
pod.position.copy(origin).addScaledVector(forward, hit?.distance ?? 10);
```

这里 `forward` 为单位向量。门宽 1 米时，射线可以通过。半径 0.84 米的货舱能移动 `4.6 − √(0.84² − 0.5²) ≈ 3.925` 米，半径 0.36 米的小货舱能通过。按 C 时 [第三人称控制器](../../packages/engine/THIRD-PERSON.md)采用独立的 `cameraRadius: 0.7`。窄门让镜头靠近观察目标，宽门恢复原始距离。关门时中心射线也被阻挡。

[球形扫掠规则](../../packages/engine/PHYSICS.md) · [另一个用途](../pond-lab/README.md)
