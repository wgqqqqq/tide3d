# 子午仪 · Meridian

用同一套程序化几何、灯光和相机，观察镜面、光束、软阴影与调色如何共同改变画面。入口是 [main.ts](main.ts)，无需外部模型或贴图。

从仓库根目录启动，任选一条命令。

```sh
cargo tide play examples/cinematic-lab/main.ts --platform desktop
cargo tide play examples/cinematic-lab/main.ts --platform web
```

可将平台换成 `ios` 或 `android`，先启动相应的模拟器。使用独立测试设备，默认的移动试玩命令可能替换已安装的测试包。

| 输入 | 操作 |
| --- | --- |
| 单击、轻触或空格 | 在基础与高画质间切换。启动时为高画质 |
| P | 暂停或恢复相机、水纹与几何动画。曝光、采样和颗粒继续更新 |
| R | 打开或关闭动态分辨率。默认关闭，开启后按 20 ms 帧间隔预算在 60% 到 100% 之间调整 |

建议先按 P，再切换。观察水面的星环倒影、柱间透光和发光刻度周围的亮度过渡。基础画质保留相同的 PBR、水面法线、灯光和 PCF 阴影。高画质采用 PCSS、平面镜像、体积雾、时间抗锯齿、运动模糊、自动曝光、多尺度泛光和 AgX 调色。示例把请求的绘图尺寸限制到 1280 × 800 以内，实际尺寸由宿主决定。

本例只打开部分效果。查看[完整能力表与测试命令](../../docs/alpha-2-cinematic.zh-CN.md)和[分项测试场景](../../tools/three/reference/cinematic.js)，可单独检查 SSR、局部探针、前景相机、LUT、深度纹理和多附件绘制。
