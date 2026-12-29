# Relay · 角色分层与挂点

左侧飞行员只播放基础循环，右侧是从同一份 [Aviator GLB](../skybreak/aviator.glb) 克隆的独立角色。两个角色的起始步伐同步。可使用键盘或点按底部同名按钮。

| 操作 | 观察重点 |
| --- | --- |
| Space · Layer | 右侧仅从胸椎向上播放放慢的挥棒动作，腿部保持与左侧同步 |
| F · Full | 用相同片段进行全身动作，可打断上面的分层动作。此时两边腿部姿态出现差异 |
| E · Gear | 拆装右腕信号棒，重新装备后跟随当前手腕姿态 |
| C · Run | 两侧切换待机与跑步。全身动作结束会重新开始基础循环，可以用本键再次同步两侧步伐 |

查看 [TS 入口](main.ts)、[动画 API](../../packages/engine/ANIMATION.md) 和 [署名](CREDITS.md)。

在已准备好桌面与 Web 宿主的仓库根目录执行以下命令。

```sh
node tools/three/sdk-usage.mjs motion-lab
node tools/three/reference/motion-lab.mjs
```

检查脚本用键盘分别驱动两端，按状态取样。输出在 `target/motion-lab-check/run-*/`。报告的 `arm` 为右肩局部旋转之差，`leg` 为四个腿部关节局部旋转之差的最大值，单位均为度。`gap` 是握把原点和手腕间的世界距离。`pulses` 统计单次动作越过标记的次数。取样不要求两端同帧，不用于性能比较。
