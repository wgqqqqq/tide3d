import { diagnosticPanel } from './diagnostics-panel.mjs';
// Render the published scorecard from the measured Metal stills and raw timings.
import { readFileSync as read, writeFileSync as write } from 'node:fs';
import { join, resolve } from 'node:path';
import { transformPanel } from './transform-panel.mjs';
import { launch } from '../browser.mjs';

const root = resolve(process.argv[2] || 'target/lumen-perf');
const dest = resolve(process.argv[3] || root);
const metrics = JSON.parse(read(join(dest, 'summary.json')));
const { meta, rows, transforms } = metrics;
const names = ['日冕之海', '霓虹跃迁', '虹彩之结', '风鳞 · 5000'];
const backend = { three: 'three.js · WebGL 2', web: 'Tide3D · WebGPU', native: 'Tide3D · Metal' };
const colors = ['#ffb17e', '#7deeff', '#ff9ccb', '#86ecc5'];
const headings = [
  '场景',
  '渲染路径',
  '串行 FPS',
  '串行 P99 (ms)',
  '60 Hz 档 FPS',
  'GPU 均功耗 (W)',
  '每帧能耗 (mJ)',
  '长间隔次数',
  '平均色差',
  '第一轮 GPU (W)',
  '第二轮 GPU (W)',
  '空闲 GPU (W)',
  '第一轮系统 CPU 忙碌率',
  '第二轮系统 CPU 忙碌率',
  '串行 P50 (ms)',
  '串行 P95 (ms)',
  '末帧收尾 1 (ms)',
  '末帧收尾 2 (ms)',
  '帧间隔 P99 (ms)',
  '最多在途帧',
  '在途等待 P99 (ms)',
  '提交中位数 (ms)',
  '任一通道差值超过 16 的像素 (%)',
  '首次进入中位 (ms)',
  '重返中位 (ms)',
  '重返超预算数',
  '重返次数',
  '重返提交中位 (ms)',
  '旧版重返中位 (ms)',
  '旧版重返超预算数',
  '空闲 GPU 数据异常',
];
write(
  join(dest, 'LUMEN.csv'),
  '\ufeff' +
    [
      headings,
      ...rows.map((r) => [
        names[r.chapter],
        backend[r.host],
        r.serial,
        r.p99,
        r.paced,
        r.watts,
        r.mj,
        r.jank,
        r.mae,
        ...r.samples,
        r.idle,
        ...r.systemCpuBusy,
        r.median,
        r.p95,
        ...r.finalDrainMs,
        r.intervalP99,
        meta.maxInFlight,
        r.throttleP99,
        r.submitMedian,
        r.pctOver16,
        r.visits?.firstVisit,
        r.visits?.reentry,
        r.visits?.over,
        r.visits?.returns,
        r.visits?.reentrySubmit,
        r.priorVisits?.reentry,
        r.priorVisits?.over,
        r.idleWarning,
      ]),
    ]
      .map((r) => r.join(','))
      .join('\n'),
);
function rowHTML(r, group) {
  const bar = (key, places) =>
    `<div class="bar"><i><b style="width:${(r[key] * 100) / Math.max(...group.map((t) => t[key]))}%"></b></i>${r[key].toFixed(places)}</div>`;
  const v = r.visits;
  const back = v
    ? v.reentry.toFixed(2) + '<small>超时 ' + v.over + ' / ' + v.returns + '</small>'
    : '—';
  return `<div class="row"><span>${backend[r.host]}${r.systemCpuBusy.some((v) => v >= 0.83) ? ' †' : ''}</span>${bar('serial', 1)}<div>${r.p99.toFixed(2)}</div><div>${r.paced.toFixed(1)}</div><div>${r.watts.toFixed(2)}${r.idleWarning?' ‡':''}<small>${r.samples.map((s) => s.toFixed(2)).join(' / ')}</small></div>${bar('mj', 1)}<div>${back}</div></div>`;
}
const html = `<!doctype html><meta charset="utf-8"><style>
 *{box-sizing:border-box}body{margin:0;background:#090c11;color:#faf8ef;font:20px/1.35 'Avenir Next','PingFang SC',sans-serif}
 main{width:1560px;padding:38px 55px 36px}
 header,.brand,article{display:flex;align-items:center}
 header{justify-content:space-between;margin-bottom:22px}
 .brand{letter-spacing:-1.5px;font-size:37px;font-weight:600;gap:13px}
 svg{width:55px}
 .brand span{margin-left:10px;padding-left:26px;border-left:1px solid #6c7888;font-size:18px;letter-spacing:.4em}
 .setting{font-size:18px;font-weight:normal;color:#c8cbd0;margin-top:8px}
 h1{margin:0;font-size:29px;font-weight:500;text-align:right}
 article{border-top:1px solid #323841;padding:17px 0;gap:36px}
 .still{flex:none;width:320px;position:relative;aspect-ratio:16/9;overflow:hidden}
 .still img{width:100%}
 .still strong{position:absolute;bottom:0;left:0;right:0;padding:40px 0 13px 17px;letter-spacing:.15em;font-size:21px;background:linear-gradient(transparent,#050916dd);font-weight:500}
 .still em{font:16px Menlo,monospace;margin-right:12px;color:var(--glow)}
 .rows{flex:1}
 small{display:block;font-size:14px;line-height:1;color:#b6bcc5}
 .row{display:grid;grid-template-columns:1.15fr 1.05fr .72fr .78fr .8fr 1.1fr .86fr;align-items:center;text-align:right;min-height:60px;font-variant-numeric:tabular-nums;font-weight:500;font-size:24px}
 .row span{text-align:left;font-size:18px;white-space:nowrap}
 .legend{margin-left:356px;font-size:18px;color:#bac0ca;min-height:44px}
 .legend span{font-size:18px}
 .bar{display:flex;align-items:center;justify-content:flex-end}
 i{width:69px;background:#262c35;height:7px;display:block;margin-right:auto;margin-left:12px}
 b{display:block;background:var(--glow);height:100%}
 .row:not(.legend)+.row{border-top:1px solid #202730}
 footer{border-top:1px solid #323841;padding-top:20px;color:#c6cbd4;font-size:18px;line-height:1.85}
 ${read(new URL('./transform-panel.css',import.meta.url),'utf8')}
 </style>
 <main><header><div class="brand"><svg viewBox="0 0 56 36" fill="currentColor" aria-hidden="true"><path d="M0 20C13 20 12 -3 27 2S42 20 56 7C44 35 26 -5 14 13C10 19 6 21 0 20Z"/><path d="M0 28C14 28 12 5 27 10S43 28 56 15C44 43 26 3 14 21C10 27 6 29 0 28Z"/><path d="M0 36C14 36 12 13 27 18S43 36 56 23C44 51 26 11 14 29C10 35 6 37 0 36Z"/></svg> Tide3D <span>LUMEN</span></div>
 <h1>三路渲染实测 · ${meta.tide.slice(0, 7)}<div class="setting">${meta.adapter}　/　1920 × 1080　/　three.js r188　/　无头运行</div></h1></header>
 <div class="row legend"><span>渲染路径</span><div>串行 FPS ↑</div><div>P99 · ms</div><div>60 Hz 档 FPS</div><div>GPU 均值 · W</div><div>每帧能耗 · mJ ↓</div><div>重返 · ms ↓</div></div>
 ${names
   .map((n, i) => {
     const group = rows.filter((r) => r.chapter === i);
     const png = read(join(root, 'native' + i + '.png')).toString('base64');
     return `<article style="--glow:${colors[i]}"><div class="still"><img src="data:image/png;base64,${png}"><strong><em>0${i + 1}</em>${n}</strong></div><div class="rows">${group.map((r) => rowHTML(r, group)).join('')}</div></article>`;
   })
   .join('')}
 ${transformPanel({transforms})}
 ${diagnosticPanel(metrics)}
 <footer>串行 FPS 和 P99 逐帧等待 GPU 完成，含宿主同步开销。条形长度在各场景内比较。<br>60 Hz 档每路 2 × 480 帧${meta.maxInFlight ? `，最多 ${meta.maxInFlight} 帧在途` : ''}。功耗取全机 GPU 读数，含后台活动。小字为两轮读数，未扣空闲值。<br>重返列为四场景轮换的首帧完成时间中位数。超时统计以 16.67 ms 为预算，与定频能耗分开测量。<br>† 至少一轮全机 CPU 忙碌率达到 83%。‡ 至少一次空闲 GPU 读数为零或不低于同轮运行功耗。</footer>
 </main>`;
const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 1560, height: 1080 }, offline: true });
  await page.setContent(html);
  await page.evaluate(() => document.fonts.ready);
  await page.locator('main').screenshot({ path: join(dest, 'LUMEN-comparison.png') });
} finally {
  await browser.close();
}
