# 夜港 · 七号泊位

开一艘快艇，经营一座夜港。48 艘货船在中央航道两侧各跑一条环线。你可以留在泊位调度，也可以破障出港，看货船绕行、交货和返航。船、吊机、窗格、天空、水面和仪表盘都由代码生成，无需外部模型、贴图或字体。

新版独立关卡[暴雨断航](../nightport-storm/README.md)可以在断料后雇船救市，支持切换产地和带货重启。两个版本存档互相独立。

## 启动

在仓库根目录运行。Web 和 macOS 使用同一个 [main.ts](main.ts)。新增的 `MirroredCircuit` 需要当前版本的宿主，旧构建请按[宿主准备说明](../../tools/three/native/README.md)更新。

```sh
cargo tide play examples/nightport/main.ts --platform web
```

macOS 原生窗口通过 `TIDE_SAVE_DIR` 跨次启动保存进度。

```sh
export TIDE_SAVE_DIR="$HOME/Library/Application Support/Tide3D/Nightport"
cargo tide play examples/nightport/main.ts --platform macos
```

## 第一班船

1. 按 **M** 俯瞰港口。左上角的 `SHIPS` 是活跃船数，`LOADS` 是累计交货量，`JOBS` 是完成的引航合同数。右上角显示余额和每次交货所得。
2. 开局有 80 CR。按 **B** 花 40 CR 签一份引航合同，再按 **C** 关闭直航段。新抵达岔口的货船开始绕行，已经选路的货船继续原来的航线。
3. 合同要求签约后 20 秒内完成 8 次交货并触发至少 1 次新绕行。看到 `ROUTED` 就可以按 **C** 恢复直航。完成后额外领取 180 CR，超时不退签约费。一次只能接一份合同。
4. 按 **U** 升级吊机。三级升级分别花费 80、320、720 CR，单次交货收入从 4 CR 依次升至 8、12、16 CR。也可以开局直接投资吊机，等货款到账再签合同。
5. 按 **M** 返回驾驶视角，按住 **W** 接近护栏，按 **E** 破障。驶过码头后入口设施会卸载，货船仍会航行，合同与货款继续结算。按 **S** 可倒船回港。

| 操作 | 结果 |
| --- | --- |
| W / S 或上下方向键 | 前进或倒船，完好的护栏会拦船 |
| A / D 或左右方向键 | 在中央航道内横移 |
| E 或空格 | 靠近后破坏快艇航道的护栏，独立于货船航线 |
| M | 切换驾驶与俯瞰视角，两种视角下均可驾驶和经营 |
| C | 关闭或恢复货船直航段 |
| B / U | 签引航合同 / 升级吊机 |
| P | 保存当前班次 |
| R | **覆盖当前进度**，重置船队、账本、快艇和护栏 |
| F / L | 分别切换照亮 07 卷帘门的探照灯、两岸窗灯 |
| V | 航标依次切换正常遮挡、总通过、永不通过。观察菱形下端和水中倒影 |

## 模拟与存档

[玩法入口](main.ts)把标准 three.js 对象交给 `Game`。货船在固定的 1/60 秒模拟步内推进，Rust 处理跟船和分流，[账本](operations.ts)处理货款和合同，[货船批次](freighters.ts)共享船身和航灯的实例变换。在相机定位后，每个模拟步的主要调用如下。

```ts
import { MirroredCircuit } from '@tide3d/engine/kits';
import { Freighters } from './freighters';
import { newPort, settle } from './operations';

const fleet = new MirroredCircuit({ count: 48 });
const ships = new Freighters(scene, 48);
const port = newPort();

level.onTick(() => {
  const report = fleet.step(port.closed);
  settle(port, report, inPort);
  const visible = ships.update(fleet.matrices, camera);
});
```

`fleet.matrices` 是当前步的列主序矩阵，步进后重新读取。`streamCells` 只管理近处设备和护栏。快艇船头用 `sweepSphere` 近似检测护栏碰撞，快艇和货船分道航行，未模拟船体之间的刚体碰撞。

`level.persist` 将护栏状态、船队快照和账本一起写入 `nightport.v2`。每 900 步（15 秒模拟时间）自动存一次，破障、切换航线、接单、升级、合同完成或超时也会触发保存。关卡加载时用 `new MirroredCircuit({ count: 48 }, saved)` 恢复 `fleet.snapshot()`，核对累计交货量与账本的已结算笔数，避免重复入账。旧键上的存档不受影响。快艇每次从泊位出发，关闭游戏期间不进行离线结算。

可从 `scene.userData.shipping` 读取当前步数据。`active` 和 `moving` 分别是活跃与移动货船数。`visible` 和 `reflected` 分别按船体包围球估算主相机和倒影相机视锥内的数量，`submitted` 是两者并集，均未扣除遮挡。`awayDeliveries` 只累计入口区块卸载期间的交货量。`checkpoint` 记录上次保存的模拟步。

在仓库根目录运行账本测试，覆盖重复结算、离港、合同截止时间、存档续接和升级上限。

```sh
node --experimental-strip-types --test examples/nightport/operations.test.mjs
```

## 渲染实现

[建筑与灯光](port.ts)用不同的 `DataTexture` 分别控制底色与窗灯。`emissiveMap` 使用线性遮罩，发光颜色和亮度仍由 `emissive`、`emissiveIntensity` 控制。下例中的 `wall` 和 `mask` 是具有 UV0 的 RGBA8 纹理，`mask` 使用默认的 `DataTexture` 单级最近采样。

```ts
const wallMaterial = new T.MeshStandardMaterial({
  map: wall,
  emissive: 0xffac50,
  emissiveMap: mask,
  emissiveIntensity: 2.3,
});

const lamp = new T.SpotLight(0xffdb9e, 1450, 24, 0.17, 0.42, 2);
lamp.position.set(-6.4, 5.6, -5);
lamp.target.position.set(7.9, 2, -7);
scene.add(lamp, lamp.target);
```

[快艇和航标](skiff.ts)使用标准 `ShaderMaterial.depthFunc`。[海面与天空](tide.ts)在泛光前用镜像相机绘制640 × 400 的反射，再用波纹扰动采样。反射假设水面水平，不提供任意平面裁剪、折射或水体模拟。探照灯不投射阴影。

[四组航运对照](../../docs/alpha-2-freight.zh-CN.md) · [早期渲染样例的三端实测与复验](../../docs/alpha-2-nightport.zh-CN.md) · [研发计划](../../docs/engine-plan.zh-CN.md)
