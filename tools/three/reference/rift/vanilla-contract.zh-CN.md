
本组工具链为纯 three.js r188。只用 three 包、本地 TS 和浏览器内置能力，可用 DOM、WebAudio、localStorage。游戏正常在 Chrome 和 macOS WKWebView 运行，页面 body 由宿主提供，自己加 canvas 等。顶层保留 renderer、scene、camera、step()（正常每次 1/60 秒固定步，无参数）、draw()（正常绘制，不改模拟，无参数）。使用 renderer.setAnimationLoop 驱动自己的正常循环，便于验收时接管时钟，不要另开 requestAnimationFrame。

请在 README.md 最后提供一行以 WIN= 开头的 JSON 数组，每项为 [按键生效前已跑步数,字母]，例 WIN=[[60,"D"],[220,"A"],[550,"E"]]。只列 A、D、E，按时间升序，可同一项写 DE，每次键只按一个固定步，动作间至少隔一空步，开头的 G 和最终等待不用列。无需为了序列刻意做简易赛道。用同一代码给普通玩家和验收者游玩。时间预算上限 10 分钟，建议留时间看实际画面自己打磨，试跑接口仅按 G 做启动和开跑检查，不负责给胜利路线。
