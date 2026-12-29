# Alpha-2 第九轮 · 通用能力专项验证

[研发计划](engine-plan.zh-CN.md) · [能力清单](capabilities.zh-CN.md) · [接口基线](sdk-usage-4b0084c.csv)

本轮以真实小场景验证四条 P0，只验证单项和小范围组合。暂缓扩充游戏内容、整局回归和移动专项。TypeScript 通过公开 SDK 使用 three.js 对象，Rust 物理仍可独立构建。没有给特定项目增加引擎分支。

## 窗口验收

同一台 Apple M4。WebGPU 的浏览器窗口为 1280 × 800，画布按相机比例居中。QuickJS 与 Metal 原生窗口为 1920 × 1200。每个样例的两个发行包使用相同的 `game.js`。验收包单独注入输入脚本和状态读取器，报告中分别保留 `build` 和 `verificationBuild`。以下数字是本轮每个检查点的结果，截图时刻允许相差几个模拟步。

| 专项 | Web | macOS | 验证内容 |
| --- | ---: | ---: | --- |
| [通行与镜头](../examples/clearance-lab/README.md) | 8/8 | 8/8 | 关门时射线和球都被挡住。门宽 1 米时射线通过，直径 1.68 米的货舱移动 3.925 米后擦到门角。小球能过，镜头仍会缩距。宽门恢复原距离 |
| [模型展台](../examples/scene-lab/README.md) | 6/6 | 6/6 | 从同一个 GLB 取模型和两座灯塔，切换、卸载、故意引用缺失节点、重试、加载中切关。核对标签、当前对象和碰撞体状态 |
| [输入台](../examples/input-lab/README.md) | 9/9 | 9/9 | 摇杆、转向、面板三指并用，拖出按钮后继续按住，取消、键盘与触控混合、失焦通知、恢复、松手。核对面板比例和边距 |
| [蛙鸣莲池](../examples/pond-lab/README.md) | 5/5 | 5/5 | 独立作者用同一查询和锚定面板实现两种泡泡。小泡命中远处花，大泡先命中偏离中心的近处花，反复发射可重现 |

四个样例每端各 28 个检查点。正式窗口验收分别使用相同脚本驱动两种宿主，无逐像素一致性或帧率结论。

## 接口边界与独立创作

- [空间查询](../packages/engine/PHYSICS.md)直接解决射线无法代表物体宽度的问题。[相机](../packages/engine/THIRD-PERSON.md)默认仍用单射线。正半径启用球形扫掠，查询盒体、直立胶囊和四向坡面，读取最近一次完成的物理步。Rust 由 `character` 特性提供。没有预测另一运动体的未来轨迹，也没有把相机近裁面当作精确碰撞体。
- [场景](../packages/engine/SCENES.md)可用 `await level.loadScene(layout, files)` 自动随关卡回收，或用 `game.loadScene` 保留跨关模板。`stage.dispose()` 可手动提前卸载。单测补充了同名并发、100 次重复装卸及部分失败回滚。底层解码仍会完成，本轮未测量驱动释放显存的时刻。初版展台使用两盏平行光，当前路径只支持一盏，改用一盏平行光和一盏点光。
- [面板](../packages/engine/CONTROLS.md)支持九种锚点和分边边距，边距由作者指定。脚本中的失焦通知是模拟的。另在普通 Web 包上关闭自动化工具的焦点模拟，按住空格切换标签，确认焦点丢失、返回后按钮取消。将浏览器改为 840 × 900 后，实际画布为 840 × 525，再用触摸事件验证点击和释放。另一次原生试验在按键按住时启动第二扇真实窗口，首个窗口的宿主收到失焦事件，取消计数增加一次，再次输入生效。按键由脚本发送。两项额外观察不计入 28 项，也没有验证手机系统安全区。
- **创作盲测**只提供当时的公开说明和声明文件，在独立上下文完成 140 行 TS。作者未读 SDK 实现、其他游戏源码或构建日志。首版在两个窗口都通过 5 项。严格 TS 检查指出荷叶几何少传第六个布尔参数。补一个 `false` 后类型和窗口复验均通过。作者不确定 `panelInput` 与 `touch` 的关系，已在 SDK 指南补充。通行与池塘共用查询，面板布局在四个场景中复用。关卡内加载和新相机选项仍缺更多不同类型项目的证据。

## 复跑

在仓库根目录按[宿主准备](../tools/three/native/README.md)配置固定的 three.js、Rust、Wasm 与 Playwright。先构建，再安装所需类型。运行时避免让其他窗口干扰测试。

```sh
node tools/three/build.mjs
cargo build --locked --release -p tide3d-js --bin tide-view
npm ci --prefix tools/campus
npm install --prefix target/tide3d-three --ignore-scripts --no-package-lock
node tools/three/sdk-usage.mjs
node tools/three/reference/labs.mjs all
npm test --prefix packages/engine
```

上面的 `labs.mjs` 也接受 `web` 或 `macos`。第一行打印汇总目录，其中 `labs.json` 列出每个专项的结果路径和构建哈希。各专项目录含 `report.json` 和两端截图。按需单独运行 `node tools/three/reference/pond-lab.mjs all`。复跑命令不包含额外切窗观察。

## 如何决定下一批

以相同工具重算上轮 10 个入口，仍是 131 个被调用的方法或构造器，其中 51 个至少出现在两个入口。加入四个专项后为 139 个和 61 个。样本构成变化，不能据此推断开发效率提升。

本轮两种用途需要的球形查询已能表达，暂不追加形状或武器框架。后续整局验收时检查关卡内加载与存档恢复的组合，以及新场景中镜头和触控的一致性。若发现两个玩法重复实现同一规则，再决定下一批通用接口。
