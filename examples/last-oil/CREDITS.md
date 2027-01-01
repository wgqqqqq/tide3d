# 素材与授权说明（《最后一车灯油》外部两岸建筑）

以下独立外部资产存放于 `examples/last-oil/assets/`，通过 `asset-pack.json` 打包为版本化外部清单 `asset-manifest.json` 并在运行时按逻辑 ID 按需读取，不内联进入 `game.js`：

| 逻辑 ID | 文件 | 用途 | 作者与许可 |
| --- | --- | --- | --- |
| `harbor-masonry` | `assets/harbor-masonry.png` | 西岸与东岸建筑**共用**的石砌基座与黄铜饰条纹理（128×128 RGBA8 PNG） | Tide3D 原创生成（`build-bank-assets.mjs`），CC0 1.0 |
| `west-facade` | `assets/west-facade.png` | 西岸仓库**私有**红木波纹墙与暖光窗格纹理（128×128 RGBA8 PNG） | Tide3D 原创生成（`build-bank-assets.mjs`），CC0 1.0 |
| `west-warehouse` | `assets/west-warehouse.glb` | 西岸港口仓库**私有**静态 glTF 2.0 几何（基座、主库、气楼、装卸雨棚、烟囱） | Tide3D 原创生成（`build-bank-assets.mjs`），CC0 1.0 |
| `east-facade` | `assets/east-facade.png` | 东岸油库**私有**青钢板、警示带与仪表窗纹理（128×128 RGBA8 PNG） | Tide3D 原创生成（`build-bank-assets.mjs`），CC0 1.0 |
| `east-depot` | `assets/east-depot.glb` | 东岸油库**私有**静态 glTF 2.0 几何（基座、泵房、双柱油罐、管廊栈桥） | Tide3D 原创生成（`build-bank-assets.mjs`），CC0 1.0 |
