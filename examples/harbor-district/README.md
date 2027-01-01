# 港湾城区（Alpha-3 城区档扩容样例）

验证 [Alpha-3 城区档](../docs/alpha-3.zh-CN.md#扩容与退出条件) 核心负载指标：

- **384 栋带纹理建筑**：16 个 48m × 48m 分区格（4×4），每格 24 栋建筑，接入 `streamPartition` + `StaticCluster` 两级 HLOD（`near` 详细屋顶/窗格 + `far` 远景代理），全部共享 **Forge `TFORGE2` BC7 4:1 压缩 PBR 纹理**并直传 GPU 显存。
- **2,000 活跃人车**：`400` 辆车辆（含可追踪油罐车 `freight-0` 与 `Delivery` 订单签收）+ `1,600` 名行人，60 Hz 固定步驱动，直接绑定 Rust Render World 实例缓冲；繁忙中心路口常驻 ≥100 可见实体与 ≥20 近场可查询干预实体。
- **跨进程存档与 10 轮跨区往返**：支持 `K` 存档、`R` 重开、`Space`/`X` 封路绕行、`F` 近场干预。

## 复跑命令

```sh
node tools/three/sdk-usage.mjs harbor-district
node tools/three/reference/alpha3-district.mjs target/alpha-3/district
cargo tide play examples/harbor-district/main.ts --platform macos
cargo tide play examples/harbor-district/main.ts --platform web
```
