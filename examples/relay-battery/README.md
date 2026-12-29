# 一块电池，建中继站还是抢修？

Alpha-2 第 23 轮 P1 D 的独立逻辑示例。关卡创建时把底面中心位于原点的静态模型传给 [relayBattery(level, model)](relay.ts)。`level.rpg` 管理唯一可用库存，一次性掉落发放一块电池。抢修与建造按同步调用顺序竞争，先成功的操作占用电池。

| 操作 | 电池去向 |
| --- | --- |
| `preview(at)` | 不扣电池。缺电时模型变红，返回 `resources`。已占用的位置优先返回 `occupied` |
| `build(at)` | 重新检查位置和库存，挂载成功才扣一块并返回建筑 ID。位置不可用或挂载抛错都不扣款 |
| `dismantle(id)` | 按 ID 成功拆除才退一块。旧 ID 无法拆掉重建后的中继站 |
| `reserve()` | 从背包取出一块，抢修进入 `reserved` |
| `cancel()` 或 `finish()` | 仅对预留生效。取消退回一块，完工消耗已预留的电池 |

背包和建筑由 SDK 各自存档，`level.persist` 只保存抢修阶段。读档后可撤销预留，也可直接完工。

## 复跑

在仓库根目录使用 Node 22.15+ 及现有的 `target/tide3d-three`。首次准备可按[宿主说明](../../docs/gameplay-foundations.zh-CN.md)安装依赖，再运行 `node tools/three/build.mjs` 构建 Wasm。

```sh
node --experimental-strip-types --experimental-default-type=module --test examples/relay-battery/relay.test.mjs
```

[测试](relay.test.mjs)用新建的 Game 读取 JSON 快照，检查两种操作顺序、重复操作、挂载失败和存档恢复。测试直接读取预览模型材质，仅覆盖 Node/Wasm 逻辑与场景树。未验证渲染像素、窗口输入、磁盘存档或跨进程重启。

## 组合成本和限制

[relay.ts](relay.ts) 共 62 行，含声明、空行和注释。其中预览、建造和拆除三个方法合计 16 行，另有 1 行库存检查和抢修时 2 处清除预览。建造点的 `cost` 和自动退款只操作其内部库存。此例省略 `cost`，自行扣款和退款，用 `blocked` 让预览和落地都查询背包。这里缺电是唯一的阻挡规则，才能把 `blocked` 映射到 `resources`。库存变化时清掉失效的预览，再次调用 `preview` 即可刷新。

仅示范一个模型、一项抢修及本例生成的存档。同步放置与扣款之间没有其他写入方。多种材料、额外禁建条件、异步订单和跨系统事务均未验证。没有改动 SDK 或偏离 RFC v1 的单一状态写入约定。
