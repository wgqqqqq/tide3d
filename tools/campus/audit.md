# three.js 项目静态兼容审计

从 Tide3D 仓库根目录执行，输入为已在本地的 TypeScript 源目录。工具只解析源码，在目标目录生成 `audit.json`，不加载应用模块、不发起网络请求、不运行游戏。

```sh
npm ci --prefix tools/campus
node tools/campus/audit.mjs ../qiushi-city/game/src

# 可选，另用历史版本的渲染器声明作对照
mkdir -p target/campus/before
git show 248d01d5b1693504ee489ba9c21e81318482045a:packages/three/index.d.ts > target/campus/before/index.d.ts
TIDE_JS_OUT=target/campus/before node tools/campus/audit.mjs ../qiushi-city/game/src target/campus/before/index.d.ts
```

用 TypeScript 5.9.3 和 `@types/three@0.180.0` 解析构造器、材料钩子和 WebGLRenderer 成员所属的声明。每个 `sites` 项依次记录相对路径、行号、列号，位置从 1 开始。浏览器全局对象访问仅按标识符统计。动态索引、动态装入、未能解析的类型、后续参数和运行时语义不在此次检查范围内。

## 《求是之城》只读快照

下表比较 248d01d 和 12bc77c。后续的[运行测试](runtime.md)补充了离屏采样数查询，使原作能够继续初始化。复查这一历史表格时请把 12bc77c 的声明文件作为脚本第二个参数。

[固定版本 4e04504](https://github.com/jc371115833-cmd/qiushi-city/tree/4e04504aff259f905a7be6004753080e827ae1d7/game/src) 的稀疏工作区只检出 `game/src/**/*.ts`、`game/package.json`、`LICENSE`。两次审计前后 Git 状态干净，源码摘要相同。449 个文件共 60,201 行，包含注释和空行，每个文件去除末尾空白。语法诊断为 0。符号解析识别出 799 处 three.js 构造表达式，覆盖 65 个类和 136 个文件。唯一的 [WebGLRenderer 构造位置](https://github.com/jc371115833-cmd/qiushi-city/blob/4e04504aff259f905a7be6004753080e827ae1d7/game/src/art/city.ts#L37) 位于城市初始化代码中。

| 静态检查 | 248d01d | 本次适配后 |
| --- | ---: | ---: |
| 使用到的渲染器成员路径、引用、文件 | 19 / 62 / 11 | 19 / 62 / 11 |
| 缺少声明的成员路径、引用、文件 | 8 / 31 / 7 | 4 / 12 / 5 |
| 已声明方法中首参类型不匹配的调用 | 2 | 10 |
| 两项合计涉及的引用位置 | 33 | 22 |

- 剩余未声明成员为 `clear`、`getContext`、`shadowMap.autoUpdate`、`shadowMap.type`。
- 原先两次直接传 Mesh 的 [全屏绘制调用](https://github.com/jc371115833-cmd/qiushi-city/blob/4e04504aff259f905a7be6004753080e827ae1d7/game/src/art/core/contactLight.ts#L174-L187) 现可通过 Object3D 首参检查。新声明的 `setRenderTarget` 只接受默认目标 null，故原先归入缺少声明的 10 处调用现在归入首参不匹配。其中包含恢复可能非空的旧目标。用到离屏目标的四个文件涉及接触光、幕墙、[雨天反射](https://github.com/jc371115833-cmd/qiushi-city/blob/4e04504aff259f905a7be6004753080e827ae1d7/game/src/art/core/weather.ts#L226-L236)和后视镜，共构造 5 个 WebGLRenderTarget。
- 此外有 9 处 ShaderMaterial 构造、32 个文件中 38 处 onBeforeCompile 赋值、6 处 CanvasTexture 构造和 3 处 Points 构造。表中计数仅覆盖渲染器成员，不涵盖材质编译、浏览器画布、完整多遍渲染、宿主输入或资产加载。静态引用数量不能用于推算游戏运行成功率、可见实例、性能或实际移植改动行数。
