# 峡谷矿轨（Alpha-3 第二张地图与非港口题材通用性验证）

以**红岩峡谷矿轨货运枢纽**替代港口题材与方格街区：采用分叉环形峡谷路网、外部版本化 `asset-pack.json`（西矿装载楼 + 东冶炼厂 GLB 共用玄武岩贴图）、Forge BC7 4:1 压缩岩体材质、两级 HLOD 峡谷台地、1,000 活跃矿车与矿工及南峡落石改道签收，全程**零引擎改动、零平台分支**。

## 复跑命令

```sh
node tools/three/sdk-usage.mjs canyon-rail
node tools/three/reference/alpha3-second-map.mjs target/alpha-3/canyon-rail
cargo tide play examples/canyon-rail/main.ts --platform macos
cargo tide play examples/canyon-rail/main.ts --platform web
```
