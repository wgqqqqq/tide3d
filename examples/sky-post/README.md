# 云港空邮 · Sky Post

一个原创的单键投递小游戏。控制邮机依次给三座浮岛送包裹，投递次数越少越好。三维物体都由 three.js 几何体组合而成，音效由引擎合成。无需额外下载模型、字体或音频。

按[宿主准备说明](../../docs/gameplay-foundations.zh-CN.md)配置环境，在仓库根目录启动。

```sh
cargo tide play examples/sky-post/main.ts --platform web
cargo tide play examples/sky-post/main.ts --platform macos
```

1. 点击起飞，或按空格。金色平台是当前投递点。
2. 飞机下方的虚线变绿时按空格或点击投递。错过目标后等飞机返航。
3. 按 P 暂停或继续，按 M 静音，按 R 重开。失焦后需手动继续。三件都送达后在本地保留最低投递次数。

在 [main.ts](main.ts) 查看如何用 `game.ui.mount()` 和 `game.ui.hit()` 组织三个面板，配合 `GameSession`、`game.audio.sustain()`、`game.quests` 和 `game.save()`。美术部分在 [harbor.ts](harbor.ts)。中文由 Web 和 macOS 的宿主字体绘制，其他环境需要可用的中文字形。

## 可重复验证

下列命令使用[按键记录](replay.json)运行 320 个固定步。第 1 步起飞，第 41、140、239 步投递。最终应出现 `final.quests.deliveries === 3`。这项检查只验证逻辑。检查画面和声音时请使用上面的可玩入口。

```sh
cargo tide simulate --entry examples/sky-post/main.ts --input examples/sky-post/replay.json --host macos --ticks 320 --headless --json
```
