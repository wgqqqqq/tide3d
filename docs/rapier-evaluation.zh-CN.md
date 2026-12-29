# Alpha-2 第七轮 · 胶囊角色物理对照

玩家现在能跑上斜坡、跨过低台阶、随平台横移，再主动跳离。关卡只提交行走、起跳和平台目标，角色的世界坐标、接地与支撑对象由 Rust 按 60 Hz 更新。见 [SDK 物理接口](../packages/engine/PHYSICS.md)和[固定步协议](simulation-protocol.md#胶囊角色和运动学平台)。

**选型。** 新增的 `Kind::Character` 使用 Rapier3D 0.36.1 的 `KinematicCharacterController` 和形状查询。保留 `Kind::Dynamic` 的箱体求解、四向楔体和纯 Rust `Character::step_on`。新角色需要的圆角通过、台阶和平台随动已通过回放，箱体已有的堆叠、冲量与坡面语义继续独立测试。本轮只对照了行走控制，证据不足以替换整个刚体系统。

## 相同动作的结果

[回放测试](../src/simulation/character/tests.rs)使用同一 `Simulation::step`、同一场地、相同的世界中心、外尺寸和输入序列，只改变玩家类型。重力为 −18，箱体外长 0.6 × 1.8 × 0.6，胶囊半径 0.3、含两端全高 1.8。旧路径以已有 SDK 可用的动态箱体为对照。原来的纯 Rust 点角色已有上台阶能力，但点没有可比的半径，另跑原有回归。

以下为 Apple M4、macOS、Rust 1.98.1 的无窗口测试结果。位置取本步结束时的世界中心。旧箱体在平台目标处看到一个固定箱体，使用原有接触求解。角色依据完整支撑句柄运载。

| 输入和观测点 | 原动态箱体 | 新胶囊角色 |
| --- | --- | --- |
| 从地面上方 2 单位释放，第 61 步向上冲量 6 | 第 28 和 99 步落地 | 第 28 和 99 步落地 |
| 第 110 至 240 步静置，中心到理想位置的最大距离 | 0 | 0.002772，持续接地 |
| 从 X = −1 以 3 单位/秒走 60 步，台阶高 0.25 | 停在 X = −0.300 | 通过，X = 1.932、Y = 1.153 |
| 台阶改高到 0.55 | 停在 X = −0.300 | 停在 X = −0.303 |
| ±X、±Z 四向实心坡，水平长 4、高 2，从坡脚前 1 单位以速度 6 走 80 步、反向 80 步 | 四向都到上层并回到底面，途中 Y 速度为零 | 四向都到上层并回到底面，640 步均有支撑 |
| 平台宽 3.2、顶面高 2，每步横移 0.05，第 30 步观察 | 仍站在 X = 0 | 随平台到 X = 1.500 |
| 第 31 步向上冲量 6，平台持续离开 | 第 84 步落到地板，X = 0 | 起跳当步清空支撑，空中 X 保持 1.500，第 84 步落到地板 |
| 直线路径离外墙角最近 0.339，走 32 步 | 受方形轮廓阻挡，最终 X = 0.650 | 圆角通过，最终 X = 0.800 |
| 持续斜向挤压内墙角 90 步，墙面为 X = 1、Z = 1 | X、Z 均为 0.700 | X = 0.697、Z = 0.697 |

两条路径的速度语义保留差异。原箱体保持水平速度，胶囊的请求位移会投影到接触面。以 +X 坡为例，第 80 步箱体到 X = 5，胶囊到 X = 3.862。沿原路返回第 160 步分别到 X = −3 和 −4.138。游戏应当读实际位置与支撑来判定上下平台。

## 实现与问题定位

- [角色求解](../src/simulation/character.rs)在原有箱体步进后，把实心箱体与楔体同步到查询树，运动时只更新移动过的叶子。实体集合改变时重建，最后一个角色移除时释放。角色的位姿、速度和支撑留在 ECS 中。Rapier 类型不进入脚本或公共 Rust 接口。
- 试用 Rapier 的 `autostep` 时，在上述 0.25 台阶上，角色第 60 步仍在 X = −0.290 附近。固定步位移小于半径，抬起后落回了圆角外侧。现在先用控制器移动，遇到低箱体时再用胶囊依次向上、按本步实际请求距离向前、向下扫掠。头顶受阻、前方有障碍、落不到目标台阶时保留原碰撞结果。最大跨步高度取角色全高的 20%。
- 默认贴地只在部分运动方向上触发。初版在 +X 坡的 160 步往返中有 21 步失去有效支撑。现在前一步有支撑且未起跳时，沿 −Y 再扫掠最多全高的 8%，检查法线与支撑句柄。普通支撑要求法线向上分量至少为 √0.5，建议关卡坡度留在 45° 以内。控制器间隙取直径的 0.5%。平台运载时单独扫掠乘客位移，排除该平台，仍检查沿途墙体。
- 按[《天穹突袭》场地](../examples/skybreak/world.ts)的起跑尺寸测试时发现，半径 0.34 的胶囊在精确贴合地面处可能反复得到零时刻碰撞，连续按前进却短暂停住。现在平地行走先恢复控制器间隙，横向扫掠跳过脚下的支撑面，向下探测时再纳入。增加了 50 步连续起跑回归，每步与指令位置的误差都小于 0.01。
- 另测了坡面起跳、升降、平台抵墙、头顶空间不足、瞬移、删除与槽位复用、整批失败回滚、射线、圆角传感器及单步穿越触发区。QuickJS 单独验证了首帧支撑、横移、起跳和独立实例隔离。
- 遵循 [RFC v1](architecture-rfc-v1.zh-CN.md) 的单一状态归属。平台和角色独立挂接，渲染父子关系不传递物理运动。支撑是一次独立的批量只读查询，每次 3 个头字段、每角色 5 个 f32。已有的状态和事件包保持原长度。

**边界。** 当前角色按直立胶囊模拟，地形支持固定楔体、实心箱体和平移平台。角色接触动态箱时只读取本步箱体位置，无双向推箱、角色互推或旋转平台。高速平台侧向撞入乘客、夹压、复杂网格地形和极端坐标精度尚未验收。传感器路径按本步中心首尾连线近似。动作测试不能证明帧率、画面一致或手机触控体验。

## 构建代价

`tide3d` 默认启用 `character`，依赖 [rapier3d 0.36.1](https://docs.rs/rapier3d/0.36.1/rapier3d/control/struct.KinematicCharacterController.html)（Apache-2.0），开启 `enhanced-determinism`。锁文件新增 26 条包版本记录，含 Parry、nalgebra 和不同版本的 glam。纯 Rust 精简构建可禁用默认特性，需要保留战斗时加 `--features combat`。未启用角色特性却提交 op 14 时，宿主明确报 `TIDE_CHARACTER_DISABLED`。既有 op 1–13 和运动学箱体仍可使用。

为隔离依赖和角色实现的体积，临时建一个只导出 `submit`、`raycast_packet`、`character_states_packet` 的 cdylib，以同源代码和 Cargo release 默认配置分别禁用与启用 `character`。两组都关闭战斗，直接读链接产物字节数。没有引入 JS、wasm-bindgen 包装、图形入口、游戏资源或 App 签名。

| 产物 | 禁用 | 启用 | 增加 |
| --- | ---: | ---: | ---: |
| wasm32-unknown-unknown，原始字节 | 1,432,350 | 2,261,488 | 829,138 |
| 同一 Wasm，gzip -9 字节 | 307,772 | 566,965 | 259,193 |
| aarch64-apple-darwin，dylib 原始字节 | 530,144 | 1,381,520 | 851,376 |
| 同一 dylib，gzip -9 字节 | 216,643 | 578,802 | 362,159 |

这组数据只描述最小测试库。整包会受链接器裁剪、宿主依赖与压缩策略影响，不能据此推算游戏安装体积、启动时间或运行时内存。

## 复跑

在仓库根目录运行。首条打印上表对应位置、落地步与离地计数。Rust 物理和玩法合计 42 项、QuickJS 模拟 8 项通过。禁用默认特性、Wasm 绑定及 iOS、Android 的 arm64 库检查通过。移动端命令只检查 Rust 库能否编译，实际安装、启动与交互单列。

```sh
cargo test --locked -p tide3d --lib simulation::character -- --nocapture --test-threads=1
cargo test --locked -p tide3d --lib -- gameplay:: simulation::
cargo test --locked -p tide3d-js --lib simulation::
cargo check --locked -p tide3d --no-default-features
cargo check --locked -p tide3d-three --target wasm32-unknown-unknown
cargo check --locked -p tide3d --target aarch64-apple-ios
cargo check --locked -p tide3d --target aarch64-linux-android
```

<details>
<summary>最小体积实验</summary>

```sh
temp=$(mktemp -d)
mkdir -p "$temp/src"
cp Cargo.lock "$temp"
cat > "$temp/Cargo.toml" <<TOML
[package]
name = "motion-size"
version = "0.0.1"
edition = "2024"

[dependencies]
tide3d = { path = "$PWD", default-features = false }

[lib]
crate-type = ["cdylib"]
TOML
cat > "$temp/src/lib.rs" <<'RUST'
use tide3d::simulation::Simulation;
#[unsafe(no_mangle)]
pub fn run(sim: &mut Simulation, input: &[f32]) -> Option<Vec<f32>> {
    sim.submit(input).ok()
}
#[unsafe(no_mangle)]
pub fn ray(sim: &Simulation, input: &[f32]) -> Option<Vec<f32>> {
    sim.raycast_packet(input).ok()
}
#[unsafe(no_mangle)]
pub fn states(sim: &Simulation) -> Vec<f32> {
    sim.character_states_packet()
}
RUST
(
  cd "$temp"
  for target in wasm32-unknown-unknown aarch64-apple-darwin; do
    for feature in '' tide3d/character; do
      cargo build --release --target "$target" --features "$feature"
      case "$target" in
        wasm32-*) file=motion_size.wasm ;;
        *) file=libmotion_size.dylib ;;
      esac
      wc -c "target/$target/release/$file"
      gzip -9 -cn "target/$target/release/$file" | wc -c
    done
  done
)
```

</details>
