import assert from 'node:assert/strict';

// Join the same-build experiment only when its device and renderer match.
// The main table always comes from the uninstrumented 480-frame samples.
export function attachTransforms(report, sample) {
  const { meta, rows } = sample;
  for (const [k, expected] of Object.entries({
    rev: report.meta.tide,
    width: report.meta.width,
    height: report.meta.height,
    chrome: report.meta.chrome,
    adapter: report.meta.adapter,
  }))
    assert.equal(meta[k], expected, 'Transform comparison mismatch: ' + k);
  const comparisons = ['native', 'web'].map((host) => {
    const [js, rust] = ['js', 'rust'].map((mode) =>
      rows.find((r) => r.host === host && r.mode === mode),
    );
    for (const record of [js, rust]) {
      assert(record && record.fps > 0 && record.transferBytes >= 0 && record.instanceBytes > 0);
    }
    assert.equal(js.instanceBytes, rust.instanceBytes);
    const prior = rows.find((r) => r.host === host && r.mode === 'prior');
    if (prior) assert.equal(prior.instanceBytes, rust.instanceBytes);
    return { host, js, rust, prior };
  });
  report.transforms = { rounds: meta.rounds, frames: meta.frames, comparisons };
}

export function transformPanel({ transforms }) {
  if (!transforms) return '';
  const { rounds, frames, comparisons } = transforms;
  const cards = comparisons
    .map(({ host, js, rust }) => {
      const label = host === 'native' ? 'Metal' : 'WebGPU';
      const fps = [js, rust].map((r) => r.fps.toFixed(1)).join(' → ');
      const bytes = [js, rust].map((r) => r.transferBytes.toLocaleString('en-US')).join(' → ');
      const delta = 100 * (rust.fps / js.fps - 1);
      return `<div><small>${label} · 完整帧率</small>
      <strong>${fps} FPS</strong> <em>${delta >= 0 ? '+' : ''}${delta.toFixed(1)}%</em>
      <small>跨语言数组　${bytes} B / 帧</small></div>`;
    })
    .join('');
  return `<div class="ab"><div><small>风鳞　/　同版本专项</small>
    <strong>JS 循环 → Rust 批量变换${comparisons[0].rust.draws < comparisons[0].js.draws ? '与合批' : ''}</strong><small>${rounds} 组 × ${frames} 帧 · 串行 FPS 中位数</small></div>
    ${cards}<div><small>GPU 实例写入 · 两条路径</small>
    <strong>${comparisons[0].rust.instanceBytes.toLocaleString('en-US')} B / 帧</strong>
    <small>5,000 个实例全部移动</small></div></div>`;
}
