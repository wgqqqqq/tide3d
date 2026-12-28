# OX Alpha · 原入口和多遍渲染回归

[Alpha-2 双端可玩入口、操作和验证边界](../../../docs/playable-games.zh-CN.md) 覆盖求是之城、OX Alpha 和原创样例《云港空邮》。

本地使用 [固定版本](https://github.com/Imirushik/ox-alpha-3d-game/tree/20e5ca2299e95b0a99a01241e7b14db5e5786836) 的干净仓库。测试读取 Git 里的 index.html、src/style.css 和工作树内 TS 文件，构建时把 src/core/audio.ts 替换为静音接口。游戏仍使用上游世界生成、赛道、物理、追逐相机、界面、AI、后处理和键盘输入。测试只在内存中链接，所有页面请求限定在本地白名单。

运行前安装 tools/campus 的锁定依赖并按 docs/compare.md 配好 Playwright、Chrome 和 WebGPU。

```sh
node tools/three/build.mjs
node --test tools/three/reference/targets.test.mjs
node tools/three/reference/post.mjs ../ox-alpha-3d-game
node tools/three/reference/ox.mjs ../ox-alpha-3d-game three tide
```

- 目标测试覆盖附件重用、调整大小、非法自采样和释放。模块测试将上游 PostFX 应用于独立彩色方块，改变分辨率，再校验中心像素和默认目标恢复。
- 原入口测试默认通过上游自带的固定步录制入口关闭动态分辨率，固定随机种子。每个浏览器动画回调调用一次 stepDemoFrame，推进 1/30 秒模拟。自动点击开始并按 W，进入 racing 后第 96 帧截图，取第 36 到第 96 帧间的 60 个最终画布提交间隔。游戏内计时与墙钟可不同，指标是提交频率。页面截图包含上游 DOM HUD。此路径只覆盖开赛与移动。
- 设置 `TIDE_FIXED=0` 测量原作时钟和自适应分辨率，单列实际画布宽高。设置 `TIDE_JS_OUT` 改变默认的 target/reference/ox 输出目录。切换测试顺序只需交换 three 和 tide 两个参数。
- `TIDE_CAPTURE=1` 在 Tide3D 模式记录一帧供本地跨端 GPU 回放，产生包含着色器及几何的 view.tide。只使用可信本地数据，保留在测试机。录制开销不混入无录制性能比较。回放中不包括 DOM、音频、脚本或模拟，不能据此推断移动端游戏帧率。
- 每帧由场景颜色、法线和深度编码、亮部提取、四遍模糊和合成共 8 遍组成。法线和深度预通过颜色附件写入编码结果，通用 depthTexture 仍未接入。着色器使用 Rust Naga 编译，贴图目前使用基础 LOD。着色器浮点精度、纹理过滤和屏幕坐标会影响最终画面。

## 原生输入回放

复用上面的 Web 默认双端输出。设置新的本地打包目录，入口和多遍绘制保持不变，输入由宿主发送。原作录制接口执行倒计时和前 60 个比赛步，预滚期间暂停绘制，随后在完整的游戏模拟中绘制最后 36 步，前 6 步预热。验证器核对 96 步总位移、每步 8 遍渲染、脚本包摘要和第 6、36 帧像素变化。原生 DOM 只负责事件和画布纹理，浏览器界面没有合成进截图。

```sh
npm ci --prefix tools/three/native
export TIDE_SCENE=probe TIDE_JS_OUT="$PWD/target/reference/ox-native"
node tools/three/reference/ox.mjs ../ox-alpha-3d-game native
cargo build --release --locked -p tide3d-js --bin tide-js
node --test tools/three/reference/targets-native.test.mjs
target/release/tide-js "$TIDE_JS_OUT"
sh examples/mobile/build-ios.sh
node examples/mobile/js.mjs ios "$SIM"
TIDE_ANDROID_EMULATOR=1 sh examples/mobile/build-android.sh
node examples/mobile/js.mjs android "$ANDROID_SERIAL"
node tools/three/reference/verify-ox.mjs target/reference/ox/tide.json
```

如只验证部分宿主，可在最后一条命令末尾追加 `macos ios`。本地包仅用于受信任测试，保留在本机。固定绘制包使用同一编码器记录整帧，原生 QuickJS 宿主合并离屏提交，再提交主画布。Android GFXStream 模拟器的两次提交都走宿主的时间线同步路径。
