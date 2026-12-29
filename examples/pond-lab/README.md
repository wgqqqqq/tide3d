# Frog Pond · 蛙鸣莲池

按 Q 发射小泡泡，E 发射大泡泡，也可以直接点底部按钮。再次发射会替换当前的泡泡。两种泡泡沿同一条路线，用[球形扫掠](../../packages/engine/PHYSICS.md)预先决定落点，飞行动画与开花由 [TS](main.ts) 驱动。

```sh
cargo tide play examples/pond-lab/main.ts --platform web
cargo tide play examples/pond-lab/main.ts --platform macos
node tools/three/reference/pond-lab.mjs all
```

小泡泡从粉花旁边经过，移动约 4.13 米命中远处的紫花。大泡泡先碰到粉花的碰撞盒，球心只移动约 1.434 米。水滴从接触点散开。检查点分别记录球心行程和实际接触点。花朵使用简化的静态盒体，花瓣张开时不改变碰撞范围。

这个独立创作样例只给作者公开文档与类型声明。首次双端运行成功。严格检查发现 `CylinderGeometry` 的 `openEnded` 参数漏传，补入 `false` 后通过，详见[专项记录](../../docs/alpha-2-labs.zh-CN.md)。
