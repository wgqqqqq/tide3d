# Tide3D · three.js 兼容示例

解压后直接打开 `index.html` 可离线看截图。要运行真实场景，在这个目录执行 `node serve.mjs`，使用支持 WebGPU 的 Chrome 访问 http://127.0.0.1:8049/ 。点击图片下方的「运行示例」打开对应版本。按 Ctrl+C 关闭本地服务。无需安装 npm 依赖就能看这四个示例。

- `examples/webgl_*.html` 来自 three.js r188，`examples/tide_*.html` 仅换了 import map 中 `three` 对应的路径。随机布局和动画时间在手动打开时会变化。对比截图由测试端统一随机种子，执行 12 次动画回调后截取。
- `tide3d-three/` 是可直接部署的 ES 模块和 Wasm。真实项目保留 `three/addons/` 的映射，使用同一版本的插件。详见 `tide3d-three/README.md`。
- `starter/` 是独立 Vite + TypeScript 示例。进入 `starter` 目录，执行 `npm install` 和 `npm run dev`。它依赖上一级目录的本地 tgz 安装包。执行 `npm run build` 可做严格类型检查并打包。
- `sources.json` 记录上游提交与示例脚本摘要，`verification.json` 记录 Chrome 中的 API、绘制调用、截图差异与万实例验证。原版的 WebGL 调用数与 Tide3D 的绘制统计均取截图帧。剔除策略不同，不能从调用数推算性能倍数。
- 根目录 `LICENSE` 随 three.js 示例与核心库分发。`examples/jsm/` 保留原有插件。开发包沿用原始 three.js 核心、数学库与场景对象，渲染由 Tide3D Rust/Wasm 执行。
