# Orrery · 天球仪

固定镜头观察一组黄铜轨道、金属球和瓷质刻度盘。按键和屏幕按钮可互换。[场景搭建](orrery.ts)使用标准 three.js 对象，[交互逻辑](main.ts)使用[通用渲染组件](../../packages/engine/RENDERING.md)。

| 按键 | 用途 | 画面判据 |
| --- | --- | --- |
| S | 切换平行光阴影 | 轨道、立柱和球体在盘面右前方的投影消失或重现 |
| E | 切换环境图 | 比较铜环和蓝色球体的高光，平行光与半球光保留 |
| M | 切换后处理 | 场景与 HUD 一起变灰，边缘变暗 |
| 空格 | 启动爆发和持续发射，再按停止 | 火花从球心向外扩散，停止后已有粒子逐渐消失 |
| R | 卸载组件，再按恢复 | 灯光组与粒子池移除，原有展台和局部点光保留。恢复后仅有一套组件 |

```sh
cargo tide play examples/light-lab/main.ts --platform web
cargo tide play examples/light-lab/main.ts --platform macos
node --test packages/engine/effects.test.mjs tools/three/reference/targets.test.mjs
node tools/three/reference/light-lab.mjs all
```

最后一条命令执行九站验证。对比 `studio → flat → direct` 的投影和反射，`mono` 记录一次全屏绘制。`burst → stream → drained` 观察瞬发、稳态和停止发射，`off → restored` 检查移除和恢复后场景里实际存在的组件数。状态与画面保存在 `target/light-lab-check/run-*/`。采样时刻受帧调度影响，动态粒子的坐标和数量允许不同。脚本对状态做断言，画面变化需结合截图核对。
