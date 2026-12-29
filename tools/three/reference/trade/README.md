# 群岛商路双端验收

按[宿主说明](../../native/README.md#开始)准备本地三方依赖、Playwright、Chromium 和 macOS 可见窗口，运行同一份[游戏入口](../../../../examples/nightport-trade/main.ts)。

```sh
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-view
node tools/three/sdk-usage.mjs nightport-trade
node tools/three/reference/trade/run.mjs both both
node tools/three/reference/trade/verify.mjs
```

运行器的两个参数分别为平台（`web`、`macos`、`both`）和首选港（`yard`、`mill`、`both`）。回放仅加入键盘和观测器，使用独立存档目录。保持 Metal 窗口可见。两端完成后执行 verify，核对正常游戏脚本和回放脚本摘要，并比较同帧画面。

- 第 26 步指定优先港，第 121 步三艘船启航。第 147 步切换优先港，确保已经装载的订单继续驶向原岛。第 173 步开启市场，核对买入、观望和卖出决策。第 210 步检验三船移动与位置区分。
- 第 254 步跟船时保存，结束进程。重新打开后第 255 步核对每艘船的剩余航程、价格、收入和载货量。第 305 步观察两岛到货和空船返航，第 353 步切换海图。第 420 步结算首班。
- 两组第 460 步都选择 D。第二批装船后按空格进入自动模式，不能改动已经出发的订单。第 780 步核对第二班，第 812 步按 R 重置。所有采样点检查货物、在途承诺、采购与销售、运费和三个商户与商队的资金守恒。

| 首选港 | 第一班 A / D 到货 | 第二班船载 | 两班交付 | 余额 / 净现金流 | 履约 |
| --- | --- | --- | ---: | --- | --- |
| 船厂 A | 8 / 4 | 4、4、4 | 24 | 432 / +192 | 2 |
| 电厂 D | 4 / 8 | 4、2、4 | 22 | 420 / +180 | 0 |

D 首选组第二次装船前电厂余两份库存，目标为八份。NPC 将已有库存和在途订单计入采购量，第二艘船只能再卖两份。

输出到 `target/trade/<yard|mill>/<web|macos>/`。`result.json` 区分存档前后的状态，原生另存 Metal 表面采样信息。`target/trade/summary.json` 汇总两个策略各 14 对 1280 × 800 截图，MAE 按 RGB 分量平均，pixelsOver2 统计至少一条通道绝对差大于 2 的像素数。固定步回放在采样点暂停，不能用来推断正常游戏帧率。
