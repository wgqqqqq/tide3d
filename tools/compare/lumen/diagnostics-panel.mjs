import assert from 'node:assert/strict';

// Only join measurements from this build. Each probe keeps its own
// resolution, queue policy and timing scope. None feed the energy ranking.
export function attachDiagnostics(report, { study, beacon, cadence, repeat }) {
  const { tide, width, height, chrome, adapter } = report.meta;
  if (study) {
    assert.equal(study.meta.revision, tide);
    assert.equal(study.meta.previous, null);
    assert.equal(study.meta.width, width);
    assert.equal(study.meta.height, height);
    if (study.meta.chrome) assert.equal(study.meta.chrome, chrome);
    const row = (mode, depth = 1) =>
      study.rows.find((r) => r.host === 'native' && r.mode === mode && r.depth === depth);
    const control = row('control'),
      ordered = row('ordered'),
      queued = row('control', 2);
    if (control) {
      assert.equal(control.triangles, ordered.triangles);
      assert.equal(control.instanceBytes, ordered.instanceBytes);
      assert.equal(control.draws, queued.draws);
      assert.equal(queued.completeMs, null);
      report.study = {
        control,
        ordered,
        queued,
        frames: study.meta.frames,
        rounds: study.meta.rounds,
      };
    }
  }
  if (cadence) {
    assert.equal(cadence.meta.rev, tide);
    assert.equal(cadence.meta.width, width);
    assert.equal(cadence.meta.height, height);
    report.cadence = cadence.rows.map(({ chapter, stats, long }) => ({
      chapter,
      stats,
      count: long.length,
    }));
  }
  if (repeat) {
    assert(beacon && repeat.ok);
    for (const key of [
      'rev',
      'buildId',
      'engineId',
      'resolution',
      'inputHash',
      'ticks',
      'tickHz',
      'gameplay',
      'longThresholdMs',
      'system',
    ])
      assert.deepEqual(repeat[key], beacon[key], 'Replay changed: ' + key);
    for (const host of ['web', 'macos']) {
      assert.equal(repeat.hosts[host].frames, beacon.ticks);
      assert.equal(repeat.hosts[host].steppedFrames, beacon.ticks);
      assert.equal(repeat.hosts[host].browser, beacon.hosts[host].browser);
    }
  }
  if (beacon) {
    assert.equal(beacon.rev, tide);
    assert.equal(beacon.ok, true);
    assert.equal(beacon.system.cpu, adapter);
    assert.equal(beacon.hosts.web.browser, chrome);
    for (const host of ['web', 'macos']) {
      const record = beacon.hosts[host];
      assert.equal(record.frames, beacon.ticks);
      assert.equal(record.steppedFrames, beacon.ticks);
    }
    const { ticks, resolution, hosts, tickHz, longThresholdMs } = beacon;
    report.beacon = { ticks, resolution, hosts, tickHz, longThresholdMs, repeat: repeat?.hosts };
  }
}

export function diagnosticPanel({ study, beacon, transforms }) {
  let html = '';
  const ms = (v) => (Number.isFinite(v) ? v.toFixed(2) + ' ms' : '未采到');
  const number = (n) => n.toFixed(1);
  if (study) {
    const { control: c, ordered: o, queued: q, rounds, frames } = study;
    const prior = transforms?.comparisons.find((x) => x.host === 'native')?.prior;
    const current = transforms?.comparisons.find((x) => x.host === 'native')?.rust;
    html += `<div class="ab" data-diagnostic="kinetic"><div><small>风鳞　/　Metal 独立采样</small>
    <strong>绘制 ${o.draws} → ${c.draws} 次</strong><small>同版本 · ${rounds} 组 × ${frames} 帧 · 相同材质</small></div>
    <div><small>CPU 从帧开始到提交完成</small><strong>${ms(o.submitMs)} → ${ms(c.submitMs)}</strong>
    <small>GPU 主色通道　${ms(o.gpuMs)} → ${ms(c.gpuMs)}</small></div>
    <div><small>串行 → 最多两帧在途</small><strong>${number(c.fps)} → ${number(q.fps)} FPS</strong>
    <small>不限频吞吐，含队尾排空</small></div>
    <div>${
      prior
        ? `<small>上轮 → 本轮 · Rust 同机复测</small>
    <strong>${number(prior.fps)} → ${number(current.fps)} FPS</strong>
    <small>${transforms.rounds} 组 × ${transforms.frames} 帧 · 串行完成</small>`
        : `<small>提交后等待中位数</small><strong>${ms(c.waitMs)}</strong><small>含排队与系统唤醒</small>`
    }</div></div>`;
  }
  if (beacon) {
    const { ticks, resolution, hosts, tickHz, longThresholdMs } = beacon;
    const runs = beacon.repeat ? [hosts, beacon.repeat] : [hosts];
    const values = (host, fn) => runs.map((r) => fn(r[host])).join(' / ');
    const cards = ['web', 'macos'].map((host) => {
      return `<div><small>${host === 'web' ? 'WebGPU' : 'Metal'} · 完成帧率</small>
      <strong>${values(host, (r) => number(r.completedFps))} FPS</strong>
      <small>整帧 P95　${values(host, (r) => ms(r.fullMs.p95))}</small></div>`;
    });
    html += `<div class="ab" data-diagnostic="beacon"><div><small>风灯群岛　/　${beacon.repeat ? '首轮与复测' : '逐帧回放'}</small>
    <strong>巡港委托 · 双端通过</strong><small>${resolution.join(' × ')} · ${tickHz} Hz · 各 ${ticks} 帧</small></div>
    ${cards.join('')}<div><small>帧间隔超过 ${longThresholdMs} ms</small>
    <strong>Web ${values('web', (r) => r.longIntervals)}　Metal ${values('macos', (r) => r.longIntervals)}</strong>
    <small>固定输入 · 单帧在途 · 含 3D 与 HUD</small></div></div>`;
  }
  return html;
}
