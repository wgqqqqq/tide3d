# 万人港城阶梯压测（Alpha-3 2,000 → 5,000 → 8,000 → 10,000 活跃实体）

按 [Alpha-3 万人港城](../docs/alpha-3.zh-CN.md#扩容与退出条件) 与 [1.0 条件](../docs/engine-plan.zh-CN.md#10-目标与里程碑--万人港城) 冻结行为比例（20% 车辆 / 80% 行人）、画质与固定步输入，验证单一连通 7×7 路网、**576 栋 BC7 4:1 纹理建筑 + 两级 HLOD**、高达 **10,000 个活跃实体**在 WebGPU、macOS Metal 与 iOS Simulator 上的帧耗时、跨区稳定性与跨进程存档一致性。

## 复跑命令

```sh
node tools/three/sdk-usage.mjs harbor-10k
node tools/three/reference/alpha3-scale-ladder.mjs target/alpha-3/scale-ladder
cargo tide play examples/harbor-10k/main.ts --platform macos
cargo tide play examples/harbor-10k/main.ts --platform web
TIDE_GAME_SAMPLE=1 node tools/three/native/game.mjs play examples/harbor-10k/main.ts --platform ios
```
