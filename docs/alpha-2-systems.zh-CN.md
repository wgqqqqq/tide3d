# Alpha-2 第十轮 · 物理、动画、渲染与资源

[正式研发计划](engine-plan.zh-CN.md) · [通用能力清单](capabilities.zh-CN.md) · [上一批专项](alpha-2-labs.zh-CN.md)

## 先验证每一项能力

在同一台 Apple M4 上，先运行四个小样例。Web 使用 1280 × 800 的浏览器窗口和 WebGPU。macOS 使用 QuickJS、Metal 和 1920 × 1200 的原生窗口。每个项目都从一个 TS 入口打包，两个平台的普通版 `game.js` 逐字节相同。验收版在入口追加键盘驱动和状态观察器，窗口运行到目标状态再截图。`report.json` 分列普通版与验收版哈希。动作帧允许有时间差。

| 专项 | Web | macOS | 行为与画面 |
| --- | ---: | ---: | --- |
| [回声阵列](../examples/overlap-lab/README.md) | 8/8 | 8/8 | 两端返回的命中列表完全一致。近处斜板点亮，范围外斜板保持暗色。第 31 层和传感器一起过滤，全部开启命中 7 个目标 |
| [飞行员接力](../examples/motion-lab/README.md) | 10/10 | 10/10 | 一份 GLB 克隆出两套骨架。上身挥棒时，腿部与对照组的角度差小于 0.000003°。全身动作打断后差异超过 49°。拆装后腕部挂点跟随正确 |
| [天球仪](../examples/light-lab/README.md) | 9/9 | 9/9 | 依次验证阴影、环境反射、黑白调色、爆发与连续粒子、消散、卸载和恢复。恢复后只有一套灯光与粒子池 |
| [日落双港](../examples/stream-lab/README.md) | 7/7 | 7/7 | 预加载两套布局只取一次 GLB 源字节。第一次切换无需解码。错误节点不替换当前码头。过期请求不抢占，卸载后标签、碰撞与缓存均清空 |

天球仪的画面用各端自己的截图作对照。去掉上下各 18% 的 HUD 区域，比较任一 RGB 通道变化至少 8 级的像素占比。关掉阴影后分别有 7.16% 和 7.10% 的像素改变，再关闭环境图后为 50.46% 和 50.28%。黑白调色画面中三个通道完全相同。粒子消散和重新装载后的场景区域都与各端初始画面一致。这个指标只验证开关产生的效果，不能推断不同平台逐像素一致。

## 通过小样例暴露的问题

- 两个真实骨骼模型一起解码，触发了原生宿主每轮 4096 个微任务的上限。提高到 65536 并在达到上限时检查队列是否仍有任务。并发解码原始用例重跑通过，递归队列仍会中止。日常重复角色可用 `model.clone()` 共享模型素材与片段，骨架、挂件和播放进度保持独立。
- Web 的全屏调色已绘制，但只有原生路径报告了 `passDraws`。两条路径改为成功提交后记录绘制数，并增加非紧凑路径回归。第一次截取爆发时粒子还在球内，改为扩散后再检查可见效果。
- [空间查询](../packages/engine/PHYSICS.md)由 Rust 执行。绕 Y 轴旋转的盒体只用于查询，实体碰撞与触发区仍按轴对齐处理。[角色动画](../packages/engine/ANIMATION.md)支持一个基础循环和一个前台动作，混合留在 SDK。
- [调色](../packages/engine/RENDERING.md)同时影响 HUD，粒子由 TS 更新并实例化绘制。[资源预算](../packages/engine/STREAMING.md)使用申报的字节权重，外部持有和正在使用的资源不会被强制回收。示例从 168516 降至 102980 字节，卸载后降至 0。打包时嵌入的 GLB 字节仍在，GPU 显存需单独测量。

## 回归与复跑

第九轮四个专项两端各通过 28 个检查点。《天穹突袭》两端各通过 21 个检查点，包括胜利、坠落和重开。Rust 相关库 202 项及三项渲染集成测试、SDK 200 项及宿主与参考工具 58 项通过，另通过 `cargo tide verify alpha-1`、无默认特性构建、Clippy 和格式检查。移动真机与性能对比单列。

按[宿主准备](../tools/three/native/README.md#开始)装好工具与依赖，匹配 three.js 版本与 Wasm 绑定。先完成[第九轮的构建步骤](alpha-2-labs.zh-CN.md)，然后在仓库根目录运行以下命令。

```sh
node tools/three/sdk-usage.mjs
node tools/three/reference/labs.mjs all 10
node tools/three/reference/labs.mjs all 9
node tools/three/reference/skybreak.mjs all
```

`all` 可改为 `web` 或 `macos`，省略批次时保留第九轮。`labs.mjs` 第一行给出结果目录。打开其中的 `labs.json`，按 `dir` 找到每个项目的状态与实图。可独立运行 `node tools/three/reference/light-lab.mjs all`。日常体验用 `cargo tide play examples/light-lab/main.ts --platform web`，或将平台替换成 `macos`。
