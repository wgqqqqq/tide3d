# 一次保存多个模拟系统

关卡内的 `level.world(id, options)` 会把一组模拟器和游戏自己的 JSON 字段放进同一个版本化存档。加载时先验证存档字段和系统名，再构造各系统，最后做跨系统校验。它复用 [关卡组件](COMPONENTS.md) 和 `game.save()` 的生命周期。没有第二份更新循环或单独的存储。

## 一辆工厂推车

以下入口使用一条生产线。应用保存操作开关与选中 ID。路网拥有位置、路权和固定步时钟，[Delivery](DELIVERY.md) 独占库存和到货记录。即使保存时推车正停在被封闭的出口，重建后它也只能在出口开放、抵达工位时结算。

```ts
import { Game, levels } from '@tide3d/engine';
import { Delivery, NetworkFlow, RoadNetwork } from '@tide3d/engine/kits';
import { PerspectiveCamera, Scene } from '@tide3d/three';

const game = new Game({
  scene: new Scene(), camera: new PerspectiveCamera(), systems: [levels],
  saveKey: 'workshop', keys: { KeyB: 'gate', KeyK: 'save' },
});
game.levels.add('workshop', (level) => {
  const road = level.own(new RoadNetwork({
    nodes: [{ x: 0, z: 0 }, { x: 20, z: 0 }, { x: 40, z: 0 }],
    edges: [[0, 1], [1, 2]],
  }));
  const agents = [{ id: 'cart', from: 0, to: 1, goal: 2, speed: 8 }];
  const { state, systems } = level.world('line', {
    version: 1,
    state: { closed: true, selected: 'cart' },
    systems: {
      motion: saved => new NetworkFlow(road, { agents }, saved),
      cargo: saved => new Delivery({
        sites: [
          { id: 'rack', x: 0, z: 0, radius: 2, stock: 3 },
          { id: 'bench', x: 40, z: 0, radius: 2 },
        ],
        orders: [{ id: 'parts', from: 'rack', to: 'bench', carrier: 'cart', quantity: 2 }],
      }, saved),
    },
    validate({ state, systems }) {
      if (typeof state.closed !== 'boolean' || !systems.motion.get(state.selected))
        throw Error('Mismatch in workshop state');
      systems.cargo.assertAt(systems.motion.stats.tick);
    },
  });
  const { motion, cargo } = systems;
  level.onTick(() => {
    if (game.input.pressed('gate')) state.closed = !state.closed;
    const { tick } = motion.step(state.closed ? 1 : -1);
    cargo.observe(tick, 'parts', 'cart', motion.get('cart')!);
    if (game.input.pressed('save')) game.save();
  });
  level.inspect('line', () => ({
    ...state, tick: motion.stats.tick, cart: motion.get(state.selected),
    rack: cargo.stock('rack'), bench: cargo.stock('bench'), arrival: cargo.arrival('parts') ?? null,
  }));
});
game.load();
game.levels.go('workshop');
game.start();
```

这里仅演示逻辑。按 B 切换出口，按 K 保存。可在 `level.world` 返回后立即用 `motion.get(state.selected)` 重建画面。恢复时不需要等待第一帧。每个模拟器只归一个组件所有，不要再交给 `level.own`。

## 恢复和校验

- `game.save()` 返回 `SaveSnapshot<null>`。有同步存储时同时写入 `saveKey`。用 `JSON.stringify(game.save())` 导出文本，下一进程在进入关卡前调用 `game.load(JSON.parse(text))`。也可由应用用 `game.save({ level: name })` 保存当前关卡名，用 `game.load()` 取回该数据。没有存档时 `load()` 返回 `undefined`。
- `game.load` 校验外层 v2 格式，为下一次 `game.levels.go` 选择存档。每个世界以关卡名与组件 ID 定位。缺少整个组件记录时按新组件初始化。已存在的记录必须匹配正整数版本、初始对象的顶层字段和系统名。动态字典放到嵌套对象中。换数据结构时更新版本，应用如需迁移，在加载前显式转换。
- `state` 是从初值或存档分离出的 JSON 对象。工厂收到该系统自己的不透明非空字符串或新建时的 `undefined`，同步返回新的、可 `dispose()` 且能 `snapshot(): string` 的实例。单个系统负责解释数据和检查拓扑或清单。系统名不依赖注册顺序。
- `validate` 在创建和保存时获得已构造的世界。检查游戏字段类型、取值和系统间约束，发现不一致应抛错或返回 `false`。回调须同步、只读。保存只在所有校验与快照成功后写入存储。构建失败时新系统反序释放，旧关卡继续存活。若已选择坏档，应重新 `load` 有效存档后重试，或用 `restart` 开新局。
- 应在所有系统完成同一个固定步后保存。重启进程从新的宿主时钟开始，持续模拟使用保存的逻辑时钟。没有内置时钟的业务可把自己的时钟放在 `state`。只存权威数据，画面、异步资源、场景句柄、输入队列、JS 闭包及着色器都由应用或宿主重新构建。没有注册的模拟器不会自动存储。

## 无头验证

在仓库根目录运行以下命令。第一组检查 Wasm 连续模拟、错误档拒绝和关卡释放。第二组直接运行上面的 TS 代码，三个独立的 QuickJS 进程在临时目录保存、恢复在途推车、恢复签收记录，再与从头连续跑满 1,100 步的第四个进程逐字节比较磁盘档。这里验证逻辑与存储，没有 GPU、窗口或真实用户存档参与。

```sh
node tools/three/build.mjs
node --unhandled-rejections=strict --test packages/engine/level-world.test.mjs
cargo build --locked --release -p tide3d-js --bin tide-agent
node --unhandled-rejections=strict --test --test-name-pattern='world checkpoint' tools/three/native/check-save.test.mjs
```
