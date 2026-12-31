# 潮汐之城 · 港湾疾驰

从南港码头出发，沿 620 米的单向路线抵达东岸。倒计时 42 秒。每穿过一道青色信标加 3 秒，明显碰撞扣 1 秒，持续接触同一障碍只扣一次。桥上右侧施工，前车会向左并线。撞停在施工挡板前，松开刹车点一下 A 或左方向键，车会短暂倒车避让再继续巡航。

## 试玩

用支持 WebGPU 的桌面 Chrome 或 Edge 打开 `target/tide-city/潮汐之城.html`。点「开始驾驶」会自动巡航，按 A / D 或左右方向键转向，W 加速，S 或空格刹车。C 切到车头视角，Esc 暂停，R 重开。点「看演示」或按 B 自动跑完全程，按方向键接管。V 切换车漆，Q 切换画质，M 返回首页。

## 构建和回归

在仓库根目录按[宿主说明](../../tools/three/native/README.md)准备依赖。单文件版使用同一份 TS 入口，包装网页菜单、倒计时、触屏按钮和合成音效。所有内容都在文件里，打开后无需联网。标准宿主走键盘控制，保留三维画面、车流与玩法，网页界面和音效仅在单文件版提供。

```sh
node tools/three/build.mjs
node examples/tide-city/pack.mjs
node tools/three/sdk-usage.mjs tide-city harbor-kit
node examples/harbor-kit/verify-bounds.mjs
node examples/harbor-kit/check.mjs
node --experimental-strip-types --test examples/tide-city/drive.test.mjs
node examples/tide-city/replay.mjs
cargo tide play examples/tide-city/main.ts --platform macos
```

[回放](replay.mjs)使用 Chrome 和 Playwright，固定时间步推进真实游戏。检查自动与键盘通关、追尾、被后车跟随时急刹、撞停和单击倒车脱困。运行 `sh examples/tide-city/video.sh` 另需 FFmpeg，输出 1440 × 810 的 30 帧每秒 MP4。视频按模拟时间采集，不能据此推断实际设备帧率。

[驾驶规则](drive.ts)按 60 Hz 更新。车流按预设车道、车速和施工区位置并线，没有模拟全城路网。此版验证短关卡的观感和玩法，资源随包载入。Alpha-3 的外部资产按需读取、万人世界和真机验收仍单列。打包同时生成“港城资产展厅.html”，可查看同一套[港城资产](../harbor-kit/README.md)的 12 件样品。车辆和材料复用仓库的[弧光试车道](../apex-drive/)和[雨巷](../neon-rain/)，灯光来源见[素材说明](CREDITS.md)。
