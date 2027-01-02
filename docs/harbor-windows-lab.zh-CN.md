# Beta-4 · Windows ARM64 原生窗口测试

用于测试分支的交互式 Adreno 真机，无 RFC 偏离。所有入口使用同一份 Tide Harbor 源码和资源。打包器不会登录云平台或上传文件。真机程序限 Windows 11 ARM64、Windows PowerShell 5.1 和前台交互会话。设备需要允许 PresentMon 使用 ETW。不能用 WARP 工作流的截图为硬件性能背书。

## 本机与打包

在仓库根目录安装原有 native 工具依赖。local 会运行播放器单测、测试计划反例、1,600 步逻辑和包括雾效对照的桌面 GPU 回归。macOS 或 Windows 使用本机 GPU。

```sh
npm ci --prefix tools/three/native
node tools/three/reference/beta4-harbor-windows.mjs local
```

先取 [Harbor Windows 工作流](../.github/workflows/harbor-windows.yml) 中的 harbor-hardware-arm64。该包在配置 WARP 前上传，后续检查继续执行。使用 [rust-cache v2.9.3](https://github.com/Swatinem/rust-cache/tree/v2.9.3) 分架构缓存第三方依赖。工具链、依赖和构建配置参与缓存键计算。保留发布构建原有的 CARGO_INCREMENTAL=0，禁用工作区 crate 和 Cargo bin 缓存。

准备两到五组包含原生变窗探针的 ARM64 tide-view.exe。第一组为对照，第二组为默认候选。每组使用不同的小写短名。每个进程单独启动，共用同一份游戏、驱动脚本和资产，隔离存档。将 [PresentMon 2.6.1 官方 x64 控制台](https://github.com/GameTechDev/PresentMon/releases/tag/v2.6.1) 和许可文件放在 monitor 目录，分别命名为 PresentMon.exe、PresentMon-LICENSE.txt。打包器固定校验这个辅助程序的 SHA-256。游戏本身必须是原生 ARM64。macOS 使用 zip，Windows 使用系统 tar.exe。

```sh
node tools/three/reference/beta4-harbor-windows.mjs pack target/HarborLab.zip monitor \
  base=baseline/tide-view.exe next=candidate/tide-view.exe extra=experiment/tide-view.exe

node tools/three/reference/beta4-harbor-windows.mjs pack target/TideResize.zip monitor \
  current=current/tide-view.exe ready@ready=new/tide-view.exe \
  lean@lean=new/tide-view.exe deep@deep=new/tide-view.exe renew=renew/tide-view.exe
```

第二例用同一份新程序分别请求 2、1、3 帧的 FIFO 最大帧延迟。带 @ 的组会启用 v2 清单，设置进程级 `TIDE_ADRENO_RESIZE`，离线复核会从 adapter.txt 检查实际选项。首尾对照分别用预备表面的旧实现和重建表面的旧实现。禁止重复的二进制与策略组合。保持同一雾效、水面、分辨率和游戏输入。

保留同名 .zip.json 清单。把 zip 作为应用包交给高通交互会话，连接后在云机 PowerShell 运行下列一条命令。go.cmd 默认 quick，不认识的模式报错。只在专用测试桌面运行。脚本尝试[临时调整分辨率](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-changedisplaysettingsw)为 1920×1080，结束后恢复，不写注册表。如果串流客户端覆盖了设置，在 DCV 的 Display 选择 1920×1080 后重试。记录实际 DPI 和客户区，缩放不同的测试独立比较。

```powershell
C:\Temp\File\go.cmd quick
C:\Temp\File\go.cmd compare
C:\Temp\File\go.cmd race
C:\Temp\File\go.cmd full
C:\Temp\File\go.cmd manual
```

| 模式 | 计时 | 画面和交互 |
|---|---|---|
| quick | 前两版各 900 帧，96、330、420、810 帧后交替放大、还原 | 另起候选 240 帧进程采样一次最大化 |
| compare | 所有版本各 900 帧，固定输入和变窗位置 | 计时后每版另起 240 帧进程取图 |
| race（v2） | 全部版本各两局 1,600 帧，按清单顺序跑完再按反序跑，另在 1,010、1,450 帧后放大、还原 | 不抓图，保留每局任务数据 |
| full | 保留 12 次启动，前两版各 4,930 帧，8 对变窗，包含固定小窗和 1,600 步任务 | 第 13 次运行完整候选任务，三段取图。核对任务获胜、签收、零违规、零离屏和还原后末帧一致性 |
| manual | 不计时 | 候选 1,800 帧，用鼠标双击标题栏、切换跟踪、拖回小窗并核对订单，再还原到原尺寸 |

v2 可按组序号指定候选。上述示例的 `full3` 和 `manual3` 选 lean，`full4` 和 `manual4` 选 deep。无后缀选 ready。full 的对照始终为第一组。

## Adreno Vulkan 最大化

旧版在父窗口放大后才绘制大画面。上一轮抓图的五次放大均出现初始黑边。目的是消除这段暴露，必须同时比较显示间隔与完整任务吞吐量，避免把延迟移到窗口放大之前就算成功。

- [Win32 子类回调](../packages/native-js/win32/src/maximize.rs)按 [WM_SYSCOMMAND 约定](https://learn.microsoft.com/en-us/windows/win32/menurc/wm-syscommand)屏蔽低四位，拦截可见普通窗口的 SC_MAXIMIZE。用 [SetWindowSubclass](https://learn.microsoft.com/en-us/windows/win32/api/commctrl/nf-commctrl-setwindowsubclass) 注册，在 HWND 属性中保存状态，避免依赖需要新版公共控件的 [GetWindowSubclass](https://learn.microsoft.com/en-us/windows/win32/api/commctrl/nf-commctrl-getwindowsubclass)。变窗、显隐、新命令与销毁会清除待处理状态。winit 0.30.13 的 windows/window.rs 与 event_loop.rs 通过 ShowWindow 执行程序化最大化，故探针显式发送同一系统命令。
- [显示层](../packages/native-js/src/bin/tide-view/display.rs)核对普通表面、当前显示器与预备客户区尺寸。[切换路径](../packages/native-js/src/bin/tide-view/adreno.rs)先向隐藏子窗口提交目标尺寸的完整帧，等 GPU 完成后显示该窗口，再放大父窗口。只有切换等待 GPU。命令处理期间提前退出仍执行放大。挂钩不可用、尺寸失配或未经过系统命令的变窗沿用原有路径。同尺寸重试不能重新选中失败的交换链。日志中的 maximize applied 从开始处理待执行命令计到放大调用返回，遗漏输入排队和后续桌面合成。
- wgpu-types 30.0.2 的 src/surface.rs 中 desired_maximum_frame_latency 是提示。wgpu-hal 30.0.2 的 src/vulkan/swapchain/native.rs 会按表面能力选取图像数。结合 PresentMon 的 MsUntilDisplayed 评估排队代价，不能把请求值当成实际队列深度或把该列当成点击延迟。

## 判读

在 TIMING 时即可看到计时结果。MAX/REST 是各动作附近最长 Windows 显示事件间隔，单位毫秒。display/s 使用该进程去掉前 60 和后 5 行后可用的显示时间，包括中间变窗，不能作为稳态帧率或面板刷新率。NA 记录没有显示时间的行。原始 CSV 必须来自同一个游戏 PID，覆盖超过 92% 应用帧，至少 95% 行有显示时间。

[统计脚本](../tools/three/reference/harbor/windows-lab/measure.ps1)依照 [PresentMon 字段定义](https://github.com/GameTechDev/PresentMon/blob/v2.6.1/README-ConsoleApplication.md)将 TimeInMs 排序，取动作前后 14 行并向前补足总缺行数，再对 TimeInMs + MsUntilDisplayed 排序去重。缺失记录会放大间隔。两个动作样本只用于筛查，不作性能签收。

离线 report 另算 `maximizedInterior`，从每段最大化到还原的区间两端各去掉 20 帧，末端额外扣除该进程全部缺行数，保留对齐位置不确定时仍落在段内的记录。每段内独立计算相邻显示间隔，汇总时用总间隔数除以各段用时之和，避免跨段计时。报告同时给出间隔 P95、超过 100 ms 的次数及 MsUntilDisplayed 中位数。任何一段不足两个不同时间戳时返回 null。用 job 字段区分 race 中同一配置的两次启动。带策略的计时任务额外核对 `maximizeAppliedMs` 和原始日志。

取图仅在非计时进程执行。对前台游戏最大化客户区按物理坐标采样，JPEG 缩至 1/3 尺寸。dark、white 统计中下部近黑或近白超过 20% 的样本数，late 统计首次观察最大化 350 ms 之后的异常样本数。firstFill 是第一张正常样本的相对采样时间，无法精确确定实际填满时刻。截图可能漏掉很短的白闪或花屏。终端 DONE 仅表示自动检查通过。正式签收还要检查原始录像、客户区截图、长间隔和手动操作，不能只看自动摘要。FAIL 时检查各任务的 error 和附件。

高通归档后取 UserCollectedLogs/QDC_logs 下与终端 lab 编号相符的 ZIP。展开后每个 lab 目录有 manifest.json、summary.json、逐个进程的 adapter.txt 和结果，以及计时 CSV 或单独采集的 JPEG。保留测试包、时间、硬件、画质和关联的屏幕录制。PresentMon 的停止命令即使成功也可能写入警告。控制程序的日志单独保存为 pm-close-err.txt，并检查[停止退出码](https://github.com/GameTechDev/PresentMon/blob/v2.6.1/PresentMon/MainThread.cpp)。记录程序的 pm-err.txt 仍须为空。

下列 report 命令会核对各进程的 result.json，并独立从原始 CSV 复算显示事件率和变窗间隔。截图轮检查文件数量及首张正常样本是否存在，完整任务还会复核签收数据与末帧 RGBA 摘要。只复制 summary.json 无法生成趋势。输出是按时间排列的 JSON 记录，分组键含驱动、DPI、分辨率、内容哈希和变窗计划。仅比较同组结果，保留异常和失败的原始证据，失败任务不能进入趋势。

```sh
node tools/three/reference/beta4-harbor-windows.mjs report path/to/lab-xxxxxxxx path/to/lab-yyyyyyyy > history.json
node --test tools/three/reference/harbor-windows.test.mjs
powershell.exe -NoProfile -File tools/three/reference/harbor/windows-lab/test.ps1
```
