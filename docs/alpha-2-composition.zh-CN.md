# Alpha-2 第三十五轮 · 组件、所有权与固定步

以 `c6d8764` 为基线，沿用 [RFC v1](architecture-rfc-v1.zh-CN.md) 的单一写入方原则。此次调整 TypeScript SDK 的组合、存储和调度边界，Rust 仍独立计算物理，继续使用已有 v2 批量协议。所有游戏和专项均来自仓库现有样例，四处样例调用调整由 Web 和原生共用。

## 如何装配

在关卡里声明行为。工厂同步返回原有对象，可以继续操作它的材质、子节点和旋转。无需组件基类、全局注册或专用更新循环。

```ts
import { Group } from '@tide3d/three';
import type { Level } from '@tide3d/engine';

function attachRotor(level: Level) {
  return level.use('rotor', scope => {
    const rotor = new Group();
    scope.add(rotor);
    scope.onTick(({ delta }) => { rotor.rotation.y += delta; });
    return rotor;
  });
}
```

调用 `level.remove('rotor')` 会取消回调并移除节点。旧 `scope.dispose()` 无法移除同名的新实例。[组件手册](../packages/engine/COMPONENTS.md) 说明存档、输入、观察、清理顺序及内置组件 ID。

## 分工与不变量

| 边界 | 写入方 | 会阻止的错误 |
| --- | --- | --- |
| 组件 | `level.use` 为每次挂载分配独立作用域，固定步按订阅实例取消 | 同一函数绑定两次互相注销、失败挂载留下物理体、同名重挂收到旧回调 |
| 共享资产 | `Resource` 认领对象，引用者持有租约。原持有方退出后，最后一个租约释放时销毁 | 关卡重复认领 GLB 的几何体和材质、迟到的加载重新挂回场景、直接卸载实例仍占用缓存 |
| 存档 | `Progress` 协调同步快照、验证、进度恢复、存储和提交 | 递归写入、切关时保存半成品、保存过程中更换写入方、恢复失败覆盖旧存档 |
| 位姿 | Rust 提交刚体世界位置，动画独立驱动已声明的轨道 | 同一位置由两边写入、失效句柄写入新对象、未提交的刚体污染下一代命令 |
| 时钟 | `Game` 统一调度已订阅的模型。手动 `AnimationPlayer` 由调用方传入秒数 | 补帧时漏采样、同一模型自动加手动重复推进、镜头跟随上一帧位置 |

固定步从输入、`onTick` 开始。Rust 完成姿态结算后执行就绪与物理事件，再采样自动动画。祖先节点变化时恢复子刚体世界位置，最后执行 `afterPhysics`。第三人称控制器在此时跟随。需要读取最终机位的回调应在创建控制器后注册。详见[物理](../packages/engine/PHYSICS.md)、[动画](../packages/engine/ANIMATION.md)和[相机](../packages/engine/THIRD-PERSON.md)。

## 破坏性变更

- `NPC`、`Party`、`Escort` 只作为类型导入。通过 `addNPC`、`addParty`、`addEscort` 装配。具名内置组件和自定义组件共用挂载机制。
- `game.physics` 只公开命令、查询和只读观测。用 `get(node)`、`size`、`tick` 查状态。旧映射、直接提交和同步入口已经移除。未提交就撤销的句柄不消耗 Rust 代次。
- `game.models` 自动采样。手动驱动时用 `new Models()` 或 `new AnimationPlayer(root, clips)`。物理控制根节点时，位置动画应绑定视觉子树。占用冲突报 `TIDE_POSITION_OWNER`。
- [流送资源](../packages/engine/STREAMING.md)默认由流持有，外部持有的值用 `borrowed: true`，跨作用域共享用 `await ref.acquire(scope)`。`GameAssets.load` 只缓存借用值。SDK 无法拦截调用者绕过所有权直接销毁借用对象。
- 挂载、退出和检查点操作要求同步。清理时遇到异常仍释放其余项，最后报告 `AggregateError`。`save/load/loadOr/restart` 不可重入或在切关中调用。自定义进度必须能恢复自己的快照，存储实现须在写入失败时保持旧值。外部回调已产生的任意副作用无法自动回滚。
- [角色分层](../examples/motion-lab/main.ts)、[骨骼](../examples/rigging-lab/main.ts)和[通行与镜头](../examples/clearance-lab/main.ts)在 `afterPhysics` 读取位姿。[日落双港](../examples/stream-lab/main.ts)显式声明借用字节数据。

## Web 与 macOS 实测

[结构化记录](composition/verification.json)含各项构建标识和验证口径。使用同一份业务代码，自动化输入由验证包注入，原生使用 Apple M4 的 QuickJS 和 Metal 窗口。每端 12 个样例共 184 个窗口检查点。两端按事件匹配，输入到达时间、分辨率和截帧时刻可能不同。

| 样例 | 每端检查点 | 核验内容 |
| --- | ---: | --- |
| 天穹突袭 | 21 | 锁定、闪避、移动平台、首领战、通关、坠落、重开。逐点比较生命、受击、击杀、掉落、护盾、结局和首领状态 |
| 风灯群岛 · 救援 | 70 | 每端四次启动。比较队伍、任务、装备、NPC 和救援结果等选定状态，验证读档 |
| 夜港 · 暴雨断航、赤峡 · 沙暴前哨 | 11 + 11 | 每个样例先运行再重启。两端逐点模拟状态相同，恢复生产后产量分别为 19、28 |
| 角色分层与挂点、飞行员操作台 | 10 + 8 | 动画分层、拆装、重复播放、骨骼和逆运动学 |
| 场景加载与卸载、日落双港、松岛营地 | 6 + 7 + 12 | 重入、故障重试、异步竞态、卸载、建造和恢复 |
| 通行与镜头、冲量试验台、双桥邮差 | 8 + 9 + 11 | 遮挡、扫掠、碰撞层、导航障碍和关卡切换 |

其余两项单列。中继电池用 WebGPU 和 Metal 离屏对照验证 11 步库存操作及两处画面区域。林火守夜使用原生无窗口逻辑，100 次建造和拆除后，建筑、孤立对象和记录均为零。未将二者纳入窗口检查点。场景专项按各自断言验收，未做逐像素一致性、人工操作、移动端或性能结论。

## 复现

在仓库根目录完成 [Alpha-1 环境准备](alpha-1.zh-CN.md)并构建 release 宿主。窗口脚本串行执行。输出路径由脚本打印，核实本轮 `report.json` 各项 `surface` 为真，经营样例的 `offscreenFramesDuringRun` 为零。

```sh
cargo build --locked --release -p tide3d-js --bins
cargo tide verify alpha-1
cargo test --locked -p tide3d -p tide3d-world -p tide3d-three -p tide3d-js --lib -- --include-ignored --test-threads=1
node tools/three/sdk-usage.mjs
node --unhandled-rejections=strict --test --test-concurrency=3 \
  packages/engine/*.test.mjs packages/engine/test.mjs packages/three/*.test.mjs \
  tools/three/native/game.test.mjs tools/three/reference/{trade,logistics,settlement,vault,traffic,freighters}.test.mjs \
  examples/nightport/operations.test.mjs examples/relay-battery/relay.test.mjs
TIDE_PREFAB_GPU=1 node --test packages/engine/prefabs.test.mjs
r=tools/three/reference
node "$r/skybreak.mjs"
node "$r/beacon.mjs" all rescue
for sample in motion rigging stream scene frontier clearance rigid barrier; do
  node "$r/$sample-lab.mjs"
done
node "$r/settlement/run.mjs" outpost 100 both hire
node "$r/settlement/run.mjs" nightport-storm 100 both hire
node "$r/relay-battery.mjs"
node "$r/emberwatch-lifetime.mjs"
```
