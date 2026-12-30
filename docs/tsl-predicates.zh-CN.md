# Alpha-2 第四十五轮 · TSL 条件与分量选择

[研发计划](engine-plan.zh-CN.md) · [节点测试](../packages/three/node-surfaces.test.mjs) · [三路场景](../tools/three/reference/node-surfaces.js)

同一张材质图可以用标量控制分支，也可以按通道选择结果。下面的 `style` 是实时 uniform，改值后下一次绘制就能看到变化。

```ts
import { MeshStandardNodeMaterial } from '@tide3d/three/webgpu';
import { Fn, Switch, positionWorld, uniform, uv, vec3 } from '@tide3d/three/tsl';

const style = uniform(1);
const material = new MeshStandardNodeMaterial({
  colorNode: Fn(() => {
    const tint = vec3(1).toVar();
    Switch(style)
      .Case(1, 2, () => {
        tint.assign(positionWorld.greaterThanEqual(0).select(0.2, 1));
      })
      .Default(() => {
        const inside = uv().greaterThanEqual(0.2).all();
        tint.assign(inside.select(vec3(0.7), vec3(0.1)));
      });
    return tint;
  })(),
});
```

## 语义和边界

- 对齐 three.js r188 固定修订 `9f7518675` 的 `StackNode.Case`、`OperatorNode` 和 `ConditionalNode`。在 `Fn` 中，`Switch` 捕获选择表达式的当前版本，依序比较各组标签。首个匹配组生效，未命中可用 `Default`。没有贯穿执行。循环里的 `Break` 和 `Continue` 仍作用于最近一层循环。
- `equal`、`notEqual`、`lessThan`、`lessThanEqual`、`greaterThan` 和 `greaterThanEqual` 支持函数及链式写法。标量可广播到向量。向量 `select` 逐分量选择，`all` 和 `any` 将 2–4 个分量归约成一个条件，跳过寄存器填充位。
- `If`、`Switch`、`and`、`or` 和材质遮罩使用标量条件。混用不同宽度的向量、对标量归约、在 `Switch` 中写入存储缓冲区会报错。这里覆盖材质浮点表达式，未扩展整数精度、动态循环和计算节点。分支合并为选择表达式，不能依赖短路求值来保护无效运算。
- JS 生成表面指令或独立 GLSL，Rust 校验指令的操作数、归约宽度和寄存器引用，WGSL 在光照前后分别求值。遵循 RFC v1 的宿主与渲染边界。每个外层 `Fn` 共享 32 次循环展开预算，表面程序每阶段最多 48 条指令，每视图最多 128 行 `vec4`。

## 验证

按[三路对照说明](../tools/three/official/README.md#复跑)构建 SDK 和离屏宿主后执行以下命令。

```sh
node --test packages/three/node-surfaces.test.mjs packages/three/node-expressions.test.mjs
cargo test --lib --features app node_predicates_validate_reduction_widths_and_registers
node tools/three/reference/node-surfaces.mjs
```

**编译与逻辑。** 循环展开产生的常量条件按 f32 精度折叠。每阶段按操作、宽度、操作数复用纯表达式，按值复用数字常量，各个显式 uniform 保持独立。测试把独立构造的 `uv().x.mul(0.25).sin()` 相加 16 次，光照前共 21 条指令。光照后再次读取时单独计算。指令数量不代表帧率。

**离屏图像。** `target/node-surfaces/report.json` 分别记录 r188 WebGPU、Tide3D WebGPU 和 QuickJS + Metal 的 8 种状态，640 × 400，4× MSAA。新增的 `lanes` 使用多标签分支和按分量选色，`reduce` 通过默认分支合并两个 UV 归约条件。三路相对各自基准图有通道变化超过 2 的像素分别为 199,290 和 119,455。两个状态均保持 2 个表面程序、0 个独立 GLSL 绘制。结果只覆盖受测图像，窗口、手机、功耗与性能未在本项验收。
