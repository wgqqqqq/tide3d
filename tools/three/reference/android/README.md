# Android WebView 参考宿主

把一个可信的单文件 HTML 放在独立的开发包 `dev.tide3d.reference` 中，供原版 three.js 与 Tide3D 原生宿主对照。页面通过 `file:///android_asset/index.html` 加载，依赖、字体、模型和脚本都需内联。WebView 启用 JavaScript、DOM 存储和硬件加速。应用不请求网络权限，不注入原生桥，也不读取外部 URL。

从引擎仓库根目录执行。使用本地 Android SDK、API 35、Build Tools 36.0.0、Android Studio 自带 JDK 或 `JAVA_HOME`。无需下载 Gradle 依赖。

```sh
sh tools/three/reference/android/run.sh /path/to/page.html --build-only
ANDROID_SERIAL=emulator-5554 REFERENCE_READY='Tide3D sample ' \
  sh tools/three/reference/android/run.sh /path/to/page.html
```

只在已启动的 arm64 模拟器上安装。默认选择 `emulator-5554`，使用 `adb install -r` 更新独立的开发包并保留其数据。与 Tide3D 游戏包不共享存档。首次进入全屏可能出现系统手势说明，比较画面前先关闭提示。

每次运行在 `target/reference/android/run-*/` 下记录 HTML、调试 APK、摘要和清单。启动时额外记录 `launch.txt`、当前进程的 `console.log` 和屏幕截图 `capture.png`。`REFERENCE_READY` 为要等待的控制台文本片段，最多等待约 120 秒。省略时仅等待页面加载结束。性能对比要等样本完成，并核对画布实际像素、时间窗口及场景状态。系统 WebView 的 RAF 间隔含宿主调度和呈现开销，无法直接与引擎内部的 GPU 或编码耗时对比。
