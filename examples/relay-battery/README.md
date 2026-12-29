# 一块电池，建中继站还是抢修？

Alpha-2 第 34 轮复用的库存互通样例。关卡创建时把底面中心位于原点的静态模型传给 [relayBattery(level, model)](relay.ts)。`addRPG` 管理唯一可用库存，一次性掉落发放一块电池。抢修与建造按同步调用顺序竞争，先成功的操作占用电池。

| 操作 | 电池去向 |
| --- | --- |
| `preview(at)` | 不扣电池。缺电时模型变红，返回 `resources`。已占用的位置优先返回 `occupied` |
| `build(at)` | 重新检查位置和库存，挂载成功才扣一块并返回建筑 ID。位置不可用或挂载抛错都不扣款 |
| `dismantle(id)` | 按 ID 成功拆除才退一块。旧 ID 无法拆掉重建后的中继站 |
| `reserve()` | 从背包取出一块，抢修进入 `reserved` |
| `cancel()` 或 `finish()` | 仅对预留生效。取消退回一块，完工消耗已预留的电池 |

背包拥有电池库存，建造点使用同一份库存且只保存建筑记录。`level.persist` 只保存抢修阶段。读档后可撤销预留，也可直接完工。

## 复跑

在仓库根目录使用 Node 22.15+ 及现有的 `target/tide3d-three`。首次准备可按[宿主说明](../../docs/gameplay-foundations.zh-CN.md)安装依赖，再运行 `node tools/three/build.mjs` 构建 Wasm。

```sh
node --experimental-strip-types --experimental-default-type=module --test examples/relay-battery/relay.test.mjs
```

[测试](relay.test.mjs)用新建的 Game 读取 JSON 快照，检查两种操作顺序、重复操作、挂载失败和存档恢复。测试直接读取预览模型材质，仅覆盖 Node/Wasm 逻辑与场景树。未验证渲染像素、窗口输入、磁盘存档或跨进程重启。

## WebGPU 与 macOS Metal 同包验收

已构建上述 Wasm、`target/release/tide-js` 并安装 Playwright 与 Chrome 时运行：

```sh
node tools/three/reference/relay-battery.mjs
```

[探针](../../tools/three/reference/relay-battery.ts)把同一份样例和测试模型打包一次。两个宿主都用样例的公开方法做预留、撤销、建造、拆除、完工和 JSON 读档，核对 11 个检查点。分别采集建成和拆除后的真实画面，检查青色中继站消失且红色参照物仍然可见。`target/relay-battery/summary.json` 保存构建 ID、逻辑检查点和两端像素计数。该验收不检查手动输入、磁盘存档、进程重启或完整画面的一致性。

## 共享规则

[relay.ts](relay.ts) 直接传入 `inventory: bag.inventory`。建造点按 `cost: { battery: 1 }` 验证并扣款，拆除时传 `{ refund: true }`。预览和落地共用同一套数量检查，无需额外的阻挡回调或消费失败后的手动拆除。

本例验证一个模型与一项抢修。更多边界由 [Inventory 测试](../../packages/engine/inventory.test.mjs)和[建造测试](../../packages/engine/building.test.mjs)覆盖，包括多种材料、转账序号去重、退款溢出和跨站点重入。
