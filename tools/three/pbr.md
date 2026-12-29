# 光照与阴影验证

[星环仪](pbr.js) 在 JS 中创建一盏平行光、两盏点光源和一盏半球光，动态旋转三层星环并移动暖色点光源。相机、灯光和材质都使用 three.js 的对象。引擎将它们转换到原生和 Web 共用的光照缓冲，使用 GGX 计算直接光。半球光与环境光叠加为漫反射辐照度，不覆盖金属度或粗糙度。

## 打开平行光阴影

```js
renderer.shadowMap.enabled = true;
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.normalBias = 0.015;
object.castShadow = true;
floor.receiveShadow = true;
```

平行光的正交相机决定阴影覆盖范围。需要更大范围时调整 `sun.shadow.camera` 的左右、上下和远近裁剪面。光源相机的矩阵使用同一套深度转换，屏幕外物体也能投影到画面内。投射和接收标志按对象区分，即使多个物体复用同一个材质。

- 支持不透明的基础色贴图、金属度、粗糙度、自发光、线性雾、环境光、一个 +Y 半球光、一盏平行光和最多八盏平方反比点光源。可使用透视或正交相机。
- 阴影使用一张正方形平行光深度图，最大边长 2048，固定 3×3 PCF。支持 `bias`、`normalBias`、`intensity`。逐帧更新，暂不支持独立过滤类型、缓存控制、点光源阴影或级联阴影配置。
- 当前材质计算与 three.js 存在高光、金属反射和阴影过滤差异。标准材质支持[法线、粗糙度与金属度贴图](../../packages/three/PBR.md)，暂不提供按材质设置的环境反射。

## 回归检查

在仓库根目录准备好 [兼容包](../../packages/three/README.md) 所需的浏览器与工具后运行以下命令。

```sh
cargo test -p tide3d --lib app::bridge
node tools/three/build.mjs
node tools/three/pbr-smoke.mjs
```

浏览器检查将时间固定在 800 毫秒，分别关闭全局阴影、物体投射、物体接收、平行光投影，验证这四种方式得到的无阴影画面逐像素一致。另检查动画、半球光和粗糙度各自改变画面，以及恢复原设置后重绘的一致性。截图保存在 `target/three-lighting`。
