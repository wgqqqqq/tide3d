# 本地应用兼容性实测

`runtime.mjs` 在单独的 Chrome 测试页中直接加载本地 [求是之城 4e04504](https://github.com/jc371115833-cmd/qiushi-city/tree/4e04504aff259f905a7be6004753080e827ae1d7/game) 的 `index.html` 和 `src/main.ts`。用原作自带的开发模式检查入口判断标题页、进入游戏和角色位置。游戏代码不写回，构建产物只在内存中使用。仓库中不包含原作或其资产。[静态审计](audit.md) 是更早的声明快照，不能代替运行验证。

## Web

使用可信本地检出目录和新的浏览器上下文。需要游戏入口、TypeScript、CSS、JSON、字体、图片、NOTICE 和 LICENSE。音频导入在读取文件之前被排除。页面资源由 Playwright 拦截器直接响应，外部请求被阻止。参见[上游声明](https://github.com/jc371115833-cmd/qiushi-city/blob/4e04504aff259f905a7be6004753080e827ae1d7/game/NOTICE.txt)。

先按[引擎说明](../three/native/README.md)安装构建依赖和 Playwright。在 Tide3D 根目录执行。

```sh
npm ci --prefix tools/campus
node tools/three/build.mjs
TIDE_JS_OUT=target/compatibility node tools/campus/runtime.mjs ../qiushi-city/game strict three diagnostic
```

- `strict` 记录 Tide3D 默认接口的首个不兼容点。诊断脚本退出成功仅表示已取得报告，需要检查帧数和错误。
- `three` 运行项目使用的 three.js r180 和 WebGL2。
- `diagnostic` 显式开启 Tide3D 的不透明几何诊断模式。使用真实 Rust/Wasm/WebGPU 后端，基础材质或 Lambert 光照、顶点色和实例变换。跳过自定义着色器、透明和 alphaTest 等对象，忽略材质贴图、着色器钩子和复杂材质参数，超出范围的 RGB 被限制在 [0, 1]。这一模式用于检查运行路径、姿态、场景同步和控制，不能判断完整移植性能。

后两种模式会断言标题页进入游戏、按 W 后有非零位移、至少采集 30 个间隔且无脚本错误。诊断模式还要求 WebGPU 后端实际提交实例。进入游戏后先拍静止图，再开始移动，丢弃前 10 个提交样本。取相邻 30 个主画布提交完成时刻的间隔，不把离屏渲染当作新帧。该时间含应用逻辑和帧调度，未测量真实屏幕呈现时刻。时钟没有锁定，移动距离可能不同。

## 实测断点

初始失败点为 [ContactLight 的离屏采样数探测](https://github.com/jc371115833-cmd/qiushi-city/blob/4e04504aff259f905a7be6004753080e827ae1d7/game/src/art/core/contactLight.ts#L131-L135)。现在查询返回空的离屏多采样集合，应用会自行走单次渲染路径。默认模式的后续失败点是 ShaderMaterial。原生 QuickJS 端补上 atob 后，macOS、iOS 模拟器与 Android 模拟器都在 [el()](https://github.com/jc371115833-cmd/qiushi-city/blob/4e04504aff259f905a7be6004753080e827ae1d7/game/src/ui/ui.ts#L4) 查找页面节点时停止。宿主还需要真实 DOM、样式布局、字体、Canvas 2D 和对应的输入事件能力。

本程序不会部署游戏，亦不代表已完成多平台移植。复测结果仅适用于实际执行的脚本、渲染路径和测试机器。
