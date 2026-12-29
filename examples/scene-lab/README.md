# Dock 09 · 场景加载与卸载

这个展台演示[场景资源的关卡归属](../../packages/engine/SCENES.md)。单个 TS 入口控制 Web 和 macOS。灯光与底座由应用创建。每次装载展品时，关卡从一个静态 GLB 取出一架无人机和两座共用模型的灯塔，并为中央展品添加一个碰撞盒。模型来自[天穹突袭的原创静态部件](../skybreak/kit.glb)。

```sh
cargo tide play examples/scene-lab/main.ts --platform web
cargo tide play examples/scene-lab/main.ts --platform macos
```

| 按键或底部按钮 | 作用 |
| --- | --- |
| N | 在 Wasp 和 Archon 间切换。展台空置或装载失败时，重新加载上一个有效模型 |
| X | 移除本次装载的展品、灯塔、标签和碰撞体，底座保留 |
| B | 故意引用不存在的 `MissingPart` 节点，触发错误。按 N 重试 |
| R | 发起一次新加载并立即重进当前关卡。旧结果应被丢弃，重进只显示一套 Wasp 展品 |

在仓库根目录按[宿主准备说明](../../tools/three/native/README.md)配置环境，再执行专项检查。

```sh
node --test packages/engine/scene-asset.test.mjs
node tools/three/reference/scene-lab.mjs all
```

[窗口检查](../../tools/three/reference/scene-lab.mjs)通过键盘事件驱动。六个检查点分别记录首次加载、切换、卸载、缺失节点、重试和晚到结果。`level.inspect('lab', …)` 读取中心节点、标签数量和物理射线命中。两个灯塔同时存在且射线命中当前展品的物理句柄时，才算挂载通过。窗口记录能观察挂载与清理效果，底层内存释放时机需单独测量。
