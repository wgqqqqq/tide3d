# 预加载、共享与场景切换

只需载入一次静态场景时用 [level.loadScene](SCENES.md)。需要预热相邻区域、复用依赖或控制闲置资源占用时用 `AssetStream`。加载器是普通 TS 函数，可以同步返回，也可以返回 Promise。

同时管理多个地块时，使用 [bank.regions(level, options)](BUILDING.md) 自动预取、挂载和退场。

## 预取下一片区域

下面的 `game` 是 [Game](README.md)。`kit` 是导入的 GLB 字节。`eastLayout` 和 `westLayout` 是两份 [SceneLayout](SCENES.md)，各自有不同的节点 ID。

```ts
import { AssetStream } from '@tide3d/engine';

game.levels.add('harbor', level => {
  const bank = level.own(new AssetStream({ budgetBytes: 8 * 1024 * 1024 }));
  const source = bank.define('file', () => kit, { bytes: kit.byteLength });
  const east = bank.define('east', data => game.loadScene(eastLayout, { kit: data }),
    { needs: [source], bytes: 65536 });
  const west = bank.define('west', data => game.loadScene(westLayout, { kit: data }),
    { needs: [source], bytes: 65536 });
  const slot = bank.slot(level);
  slot.show(east).catch(console.error);
  west.preload().catch(console.error);
  level.onInput('interact', () => slot.show(west).catch(console.error));
});
```

- `preload()` 会加载并放开占用，预算不足时可能被回收。对同一个定义的并发请求仅加载一次。请先定义依赖，`needs` 中的值按声明顺序传入加载器。同一流内每个键只能定义一次。上例复用源字节，两个布局分别解码。
- `slot.show(ref)` 接收返回 `SceneAsset` 的资源定义，返回挂载好的实例。新场景挂载成功后才释放前一个实例。两个区域有短暂的共存期，因此 ID 不能相同。加载或挂载出错时 Promise 拒绝，之前的场景仍可用。再次调用可重试加载失败的资源。
- 快速切换时最后一次请求生效。被覆盖的请求、调用 `slot.clear()` 或关卡退出后才返回的请求会得到 `undefined`。底层工作可以继续完成。`slot.current` 与 `slot.key` 表示当前实例和键。用 `clear()` 卸载，关卡退出会自动关闭槽位。
- 需要跨关共享时，将 `new AssetStream()` 放在关卡外，仍为每个关卡调用 `bank.slot(level)`。释放所有者时调用 `bank.dispose()`，停止发放新引用并清掉空闲缓存，现有占用归还后再释放。

## 加载任意资源

```ts
const bank = new AssetStream({ budgetBytes: 4096 });
const numbers = bank.define('weights', () => new Float32Array(64), { bytes: 256 });
const lease = await numbers.acquire();
try {
  lease.value[0] = 1;
} finally {
  lease.dispose();
}
bank.budgetBytes = 0;
bank.dispose();
```

`acquire()` 取得一次占用。使用后调用 `lease.dispose()`，重复调用安全。缓存保留期间也会占用依赖。回收时默认执行资源的 `dispose?.()`，可用 `define` 的 `dispose(value)` 选项自定义同步清理。借用外部所有的对象时传 `dispose: () => {}`。不要手动销毁仍在缓存中的共享对象。

`budgetBytes` 是软上限。超出时按最近一次归还顺序，优先回收闲置最久的资源。正在使用的资源保留。`stats` 给出 ready、loading、pinned 数量、声明的 bytes、预算与累计 evictions。省略 bytes 按 0 计，实际堆内存和 GPU 显存需要单独测量。回收缓存不会删除已经打进 JS 包的源文件。示例中的 65536 是演示权重。

[双港切换专项](../../examples/stream-lab/README.md)包含连续切换、注入故障与收紧预算的完整用法。
