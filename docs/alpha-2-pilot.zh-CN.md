# Alpha-2 第六轮 · 独立创作与双端验证

## 盲测怎样做

让一名独立 agent 从空目录创作一款不同于既有 RPG 和驾驶样例的原创 3D 游戏。指令限制它只阅读 `798119f` 版本的 [three 包说明](../packages/three/README.md)、[engine 包说明](../packages/engine/README.md) 和[游戏入门](gameplay-foundations.zh-CN.md)的本地副本，不查引擎源码、示例或外部资料。新会话没有父会话记录。约束由任务指令和独立工作目录提供，未做操作系统访问隔离。文档包含公开片段。

创作者提交一份 [Puddle Pilot 入口](../examples/puddle-pilot/main.ts)，共 292 行，未引入平台分支。交付时先保存原件，再由验收者打包、运行和写输入。首次启动 Web 和 macOS 都成功。Web 按下空格首次命中得到 150 分。原件和仓库入口 SHA-256 都为 `5fef83fc389a5b45c9f315b3abac18cbf4fca8cedc8c1ec5af6318bdc57e144c`，游戏源码修改 0 行。首版和本轮 SDK 分别通过双端回归。此结果只覆盖一次创作任务。首版使用既有箱体、预设音效和 Lambert 材质，本轮新接口的验证放在两个独立样例中。

首次创作反馈促成了[公开文档](../packages/engine/README.md)补充，涵盖模拟顺序、速度和接地查询、面板清空与按钮样式、键盘和触控共享动作的规则。下一轮可让另一名创作者只拿更新后的公开文档完成带移动障碍和采样音效的游戏。

## 双端回归

本轮在 Apple M4 上运行，WebGPU 浏览器视口 1280 × 800，原生窗口经 QuickJS 和 Metal 呈现 1920 × 1200。《荷塘跳跳鸭》的 Web 画布为 1280 × 720，原生扩展视野。取景和 HUD 边距允许不同。检查点按玩法事件对齐，不做逐帧性能推断。

| 入口 | Web 与 macOS 每端通过 | 观察 |
| --- | ---: | --- |
| [Puddle Pilot](../examples/puddle-pilot/README.md) | 16 | 起跳、七次正中、1,575 分通关、重开、三次落水、失败、再次重开。另用同一份动作文件，两个宿主第 1,134 步的 pilot 字段一致 |
| [Ramp Yard](../examples/ramp-yard/main.ts) | 8 | 左右键往返，空格跳跃。前缘射线的命中高度与车底吻合，上下坡法线 X 约为 −0.31623。两次到站播放打包 WAV，原生设备写入非静音采样且失败计数为零 |
| [Forge Lab](../examples/forge-lab/main.ts) | 4 | 同一转子分别使用标量、法线、法线加粗糙度和金属度。空格暂停、保持、恢复。Web 另测触控按钮和单项贴图对照 |
| [珊瑚中继站](../examples/reef-relay/README.md) | 13 | 既有关卡开闸、退出、恢复、结算、重开 |

窗口脚本在单独的验证包末尾追加观察器，向宿主派发键盘或触摸事件。Puddle Pilot 的操控器读取公开的 `components.pilot`，无游戏状态写入。每次运行的 `report.json` 分开记录原包与验证包的标识。浏览器截图在状态读取后异步采集，移动物体可能继续运动。普通发行包不带回放逻辑。另行运行了三个样例的未注入 Web 及原生包。音频检查区分 Web 排队、原生混音输出与人耳听感，未测扬声器声压。

[Web 材质对照脚本](../tools/three/reference/forge-lab.mjs)暂停光源，逐项撤下最右转子的贴图。三项都只在右转子区域产生差异，恢复后与初始暂停画面一致。按任一 RGB 通道差值大于 2 统计，排除界面。暂停时刻随运行变化。原生另有[离屏像素测试](../tests/three_pbr.rs)。详见 [PBR 边界](../packages/three/PBR.md)。

## 复跑

按[宿主准备](../tools/three/native/README.md)安装工具链，按[浏览器说明](compare.md)准备 Playwright 和 WebGPU。需要桌面会话及可用音频输出。建议串行启动窗口。

```sh
cargo build --locked --release -p tide3d-js --bin tide-view
node tools/three/build.mjs
node --test packages/engine/physics.test.mjs packages/engine/sample.test.mjs
cargo test --locked -p tide3d --test three_pbr -- --ignored
node tools/three/reference/puddle-pilot.mjs all
node tools/three/reference/ramp-yard.mjs all
node tools/three/reference/forge-motion.mjs all
node tools/three/reference/forge-lab.mjs
node tools/three/reference/reef-relay.mjs all
```

前三个窗口脚本可把 `all` 换成 `web` 或 `macos`。结果在 `target/<样例名>-check/run-*/` 下，Web 贴图对照在 `target/forge-lab-check/web/` 下。纯逻辑动作文件及命令见[游戏说明](../examples/puddle-pilot/README.md#如何复测)。

## 手机真机验收仍待执行

```sh
node tools/compare/devices.mjs list
cargo tide build --platform android examples/puddle-pilot/main.ts --device
cargo tide build --platform ios examples/puddle-pilot/main.ts --device
```

`--device` 仅构建并检查包名、游戏字节、清单和许可。Android 生成 arm64 调试 APK，iOS 生成须配置开发签名的 arm64 应用。两个包与 Web、macOS 的原始游戏脚本逐字节相同。本轮发现的物理 iPhone 不可用，ADB 无设备，未装机。模拟器结果不计入真机验收。

接入可用手机后，记录机型、系统、分辨率、图形后端、包摘要、冷启动到首个可交互画面的时间和进程内存。先用触控过七关、故意落水并重开。再用 Ramp Yard 检查坡面、位置音效与切后台恢复。用珊瑚中继站核对中文、贴图、开闸、杀进程恢复和结算。保留 HUD 截图和音频状态。开发包共用 `dev.tide3d.game`，换项目会替换同 ID 的开发应用，先确认存档用途。
