# 暮色石廊 · Dusk Gallery

穿过一条暮色下的石廊。灯笼、石材、黄铜门、浮空钥匙和远方塔楼都由代码绘制。浏览器和 macOS 使用[同一个入口](main.ts)。

```sh
cargo tide play examples/dusk-gallery/main.ts --platform web
cargo tide play examples/dusk-gallery/main.ts --platform macos
```

WASD 或方向键移动，正对走廊即可。靠近钥匙按 E，走到月印按 F 切至夜晚，再按 E 点亮。月印点亮后可以切回白天。靠近大门按 E，等待门扇打开，向前走过拱门。进度自动保存，重启回到入口。R 清除本关存档。

用 `T.Scene`、`T.PerspectiveCamera` 和 `T.WebGLRenderer` 搭建场景，`Game` 接管固定步、输入、提示与存档。`SkyDome` 绘制天空。关卡用轴向边界和半径判定处理墙与交互，没有接入刚体模拟。照明用半球光、方向光和四个点光源，反射图由代码生成。没有外部素材、投影或后处理。

## 重放与画面对照

仓库根目录需要同级的 three.js 检出，须包含 r188 提交 `9f751867`。按[原生工具说明](../../tools/three/native/README.md)准备编译依赖和 Chrome。若 Playwright 不在默认位置，设置 `PLAYWRIGHT_PATH` 指向它的入口。采集期间保持屏幕唤醒，允许原生窗口显示。

```sh
node tools/three/build.mjs
cargo build --release --locked -p tide3d-js --bin tide-view --bin tide-js
node tools/three/reference/sampling-check.mjs
node tools/three/reference/dusk.mjs
node tools/three/reference/dusk.mjs gallery
python3 -m http.server 47857 --bind 127.0.0.1 --directory target/dusk/gallery
```

浏览 [本机对照页](http://127.0.0.1:47857/)。选择 `three`、`web`、`macos`、`matched` 可单独复跑，例如 `node tools/three/reference/dusk.mjs macos`。两种 WebGL2 对照各有用途。

- `three` 使用另一位作者的[纯 three.js 作品](../../tools/three/reference/dusk-vanilla/main.ts)。只比较创作过程、玩法和各自的体验。
- `matched` 使用本关原样代码和 Tide3D 玩法，渲染器替换成上游 WebGLRenderer。只在相同场景、相同相机和进度下算像素差。

[回放脚本](../../tools/three/reference/dusk-probe.mjs)仅在测量包注入。它按固定步驱动作者自己的更新与绘制函数，每步模拟键盘输入，重新启动进程读档。交互版使用各自的实时主循环。可用 `DUSK_V1_DIR` 指向冻结的 `engine/main.ts` 与 `vanilla/main.ts` 所在父目录复测首版。另加 `DUSK_UPGRADE=1` 可让首版写入胜利存档，新版在同一宿主下读取并复位。

[第十七轮测量记录与限制](../../docs/alpha-2-dusk.zh-CN.md) · [PBR 与纹理用法](../../packages/three/PBR.md)
