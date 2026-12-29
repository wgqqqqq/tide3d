# PARCEL / 07 · 七号分拣仓

你负责一班包裹出库。左侧青色装卸桥上货，右侧黄色装卸桥发货。试着在第一批机器人抵达前关闭外侧检修道，等两车排队后再放行，观察出库时间与始终开放时相差多少。

在仓库根目录运行以下任一命令。

```sh
cargo tide play examples/warehouse/main.ts --platform desktop
cargo tide play examples/warehouse/main.ts --platform web
```

| 按键 | 操作 |
| --- | --- |
| Enter | 派单。结算后再按一次，新一班从初始车位发车 |
| 空格 | 关闭或放行外侧检修道。红色表示封闭，青色表示开放 |
| C | 切换仓库总览和一号车跟拍 |
| B | 切换 6 台与 100 台并清空当前订单。再次派单后发车 |
| R | 按当前车队规模重置本班 |

也可点击底栏按钮。右上角显示已交付数量和用时，完成后出现 `ORDER COMPLETE`。`YIELDING` 包括受前车或封道影响正在让行的车，不一定已经停稳。红色车灯表示正在制动。封道期间另一条车道仍可出库。

## 玩法与场景

- [dispatch.ts](dispatch.ts) 以 [Route](../../packages/engine/ROUTE.md) 采样封闭的 CatmullRomCurve3。全长约 69.10 米，两条车道离中心线各 1.1 米。右道里程 14 到 22 米为检修段。每个模拟步推进一次 Rust Flow，移动、让行与换道由它决定。
- 订单记录每台车越过的工位。里程 11.4 米领一箱，向前再行驶 12 米即交付。经过接缝或停在工位都不会重复计数。6 台模式需要 4 箱。100 台模式使用同一条环线，车体和箱体缩至 45%，最小纵向间距由 2.85 米调至 1.25 米，目标改为 16 箱。
- [depot.ts](depot.ts) 用同一条路径放置道线、箭头和信号。货架、月台和输送带由几何实例组成。[fleet.ts](fleet.ts) 用 `flow.sync` 把车身和车灯写入两个 InstancedMesh，另用实例绘制货箱和伸缩吊具。中央分拣臂是场景动画。装卸按过站计数，不结算机械臂碰撞或库存。
- [main.ts](main.ts) 将当前订单和车流统计写入 `scene.userData.trial`。其中 `picked = delivered + onboard`，`tick` 只计派单后的移动步，`cleared` 记录放行次数，`peakWaiting` 记录同时让行峰值，`violations` 记录封道违例。

## 回归

使用包含 Flow 的本地 SDK 构建。首次构建或 Rust/Wasm 变更后在根目录运行 `node tools/three/build.mjs`。使用支持 TypeScript 类型擦除和 `registerHooks` 的 Node.js 运行以下测试。

```sh
node --test examples/warehouse/dispatch.test.mjs packages/engine/route.test.mjs
node tools/three/reference/mobility/run.mjs warehouse
```

第一条命令执行逻辑和几何检查。按每秒 60 步记录本轮订单完成时刻，临时封道从第 2 步开始，第 210 步放行。

| 车队 | 全程开放 | 临时封道 | 全程封道 |
| --- | ---: | ---: | ---: |
| 6 台 | 462 步 | 553 步 | 687 步 |
| 100 台 | 543 步 | 651 步 | 798 步 |

测试检查逐步货箱守恒、封道违例和交付先后，并从车身、灯组的实际几何和实例矩阵计算水平有向包围盒，逐步检查车辆之间是否分离。范围限于上述发车与封道时序，不检查两步之间的连续碰撞、货箱或建筑物。上述数据为模拟时长，不代表渲染性能。

第二条命令运行带截图的宿主回放，覆盖发车、封道、近景、放行、交付、切换规模和重开。输出位于 `target/mobility/warehouse/`。
