# 最后一车灯油

![守住东岸的灯塔](../../docs/rendering-54/macos-reopen.png)

港里只剩一份灯油。守住栈桥三分钟，让油车抵达东库，亲手点灯。出发时两座桥都开放。试试在前十秒封闭主桥，观察油车绕行。再试两座桥一起封，在东岸等到车队停住，保存并退出。重新进入后及时开放主桥，才能赶上最后一班。

## 运行

按[宿主说明](../../tools/three/native/README.md)准备环境，任选一个平台在仓库根目录启动。

```sh
cargo tide play examples/last-oil/main.ts --platform web
cargo tide play examples/last-oil/main.ts --platform macos
```

| 按键 | 操作 |
| --- | --- |
| A / D | 沿栈桥左右移动。看到 GO WEST、MID 或 EAST，先走到红色晶体下方 |
| F | 每波最后 6 秒出现 HIT。此时在晶体附近攻击，青色圆环代表出手。漏防三次失败 |
| 空格 / X | 切换主桥或北桥。O 开放，X 封闭。已有通行权的车辆可驶出 |
| V | 在人物和金色标记的油车之间切换镜头。跟车时人物仍可移动 |
| E | 出现 LIGHT EAST 后走到东岸按键点灯，守到倒计时结束 |
| K / R | 保存到当前宿主的单一槽位，或清档重开。再次启动自动读档 |

**两端使用同一个 [TS 入口](main.ts)**。重启会重建摄像机、分区、模型和 HUD。路网持有交通状态和时钟，签收由订单系统负责。游戏只保存守灯人、开关、战斗、镜头选择和点灯状态。按键按住状态不跨进程传递。Web 与 macOS 的本地存储各自独立，验收脚本显式搬运存档。

[集市](district.ts)另有 1,000 名独立搬运工。模拟关注区跟随镜头，整批实例由 Rust 直接提交。地板使用本地生成的木板纹理，经后台解码后挂载。原有 97 名行人和 3 辆车各自保留独立身份。新版存档使用 `last-oil.v2`，不会读取或覆盖旧槽位。

## 无头验收

```sh
node tools/three/reference/oil-replay.mjs
node tools/three/reference/oil-profile.mjs
```

主路线执行 10,800 个固定步，逐步绘制。额外覆盖直通、绕行、持续阻断、失守、失败前存档和重开。跨进程从等待、运输和签收三个节点交接，逐字节核对终档。详见[验收报告](../../docs/alpha-2-rendering-54.zh-CN.md)。
