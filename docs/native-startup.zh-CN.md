# Alpha-2 · 原生资源解包和纹理内存

[架构基线](architecture-rfc-v1.zh-CN.md) · [原生宿主](../tools/three/native/README.md) · [原生回放](native-execution.zh-CN.md)

原生应用仍使用原有的 `THREE.TextureLoader` 和 `Image.src`。本轮只改 QuickJS 可选宿主和原生应用打包器。浏览器自己加载资源，纯 Rust 项目不需要 JS 或 DOM。没有引入新的创作 API。

## 资源路径

1. `application.mjs` 保留本地单文件脚本格式和逐包校验。字体和 WebP 用标准 Base64 内嵌，启动时通过每个资源一次的 `__native.unpack` 调用，由 Rust 解包成 Uint8Array。该测试包需要与本版原生宿主配套。
2. 为保留载入失败的时机，图片在赋值 `src` 时解码，成功后排队派发 load。对于无透明通道的 WebP，解码器写入最终 RGBA8 缓冲区的前部，随后从尾到头补齐 alpha。每张图的输出上限为 16,777,216 像素。超过上限会报错。
3. 第一次上传普通材质贴图时，Rust 将已解码像素直接移交给纹理。此后原生图片对象只保留压缩内容，用于纹理再次上传或脚本读取像素。纹理的版本号和生命周期仍由原有上传逻辑管理。
4. 脚本访问 `.data` 时会获得可写且引用稳定的像素数组。读取、覆盖像素属性或改变图片尺寸后，上传回到兼容路径。必要时重新解码。重新设置 `src` 可以建立新的原生图片。GIF、Canvas 和 DataTexture 沿用各自的原有处理。

当前路径仅优化可直接上传的 WebP。Shader 采样、Canvas 绘制和其他需要 CPU 像素的代码可能先触发 `.data`。重复销毁再创建同一张纹理可能产生额外解码。未上传也没有被脚本读取的图片会保留已解码像素，直至图片被回收。压缩副本和包中的原始字节也占用内存。改动没有覆盖程序化赛道、其他地形生成和脚本执行。

## 如何核对

对照游戏《求是之城》版本 `4e04504`。独立核对本地打包内容，8 张 WebP 共 1,583,166 字节，展开为 RGBA8 共 54,525,952 字节。加上两份字体，解包结果共 1,796,814 字节。上述数值只描述输入及像素规模，节省的进程内存需单独实测。

`entry.json` 的 `nativeImages` 记录原生宿主统计。初始化分段和资源计时有重叠，不能直接相加。

| 字段 | 含义 |
| --- | --- |
| `unpackedBytes`、`unpackMs` | 累计解包的二进制字节数及 Rust 解码、TypedArray 创建耗时，排除脚本解析和入参转换 |
| `preparedImages`、`prepareMs` | WebP 初次解码次数与累计耗时，按成功加载计数，不包含后续上传 |
| `repeatDecodes` | 初次像素移交之后的额外解码次数 |
| `pendingBytes` | 回放结束时仍在等待首次移交的 RGBA8 字节数 |
| `retainedSourceBytes` | 回放结束时由原生准备对象持有的压缩源字节数 |

每个渲染遍的 `imageUploadBytes` 按直接上传的 RGBA8 图像大小累计，已计入 `textureBytes`。该值和 `nativeImages` 都不能用来推断峰值 RSS、显存或每帧的实际复制量。QuickJS 末值也不包含完整的 Rust 缓冲区。

在仓库根目录执行独立检查，均无需 GPU。覆盖 Base64 校验、RGB 反向扩展、透明像素、重复解码、图片释放、脚本改写与原生上传路径选择。

```sh
cargo test --locked -p tide3d-js --lib packed_texture_lifetime_and_repeat_read
cargo test --locked -p tide3d-js --lib webp_textures_have_straight_rgba_bytes
node tools/three/native/document-test.mjs
```

如需验证实际渲染，请按[校园回放流程](../tools/campus/replay-probe.md)生成本地包和三端回放，然后执行以下命令。上游游戏、字体、纹理及临时脚本包仅用于本机兼容性测试。

```sh
node tools/three/native/profile.mjs "$TIDE_JS_OUT"/results/{macos,ios,android}/entry.json
```
