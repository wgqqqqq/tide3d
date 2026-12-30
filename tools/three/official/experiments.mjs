// The official cohort never includes an engine-specific experiment. Opt in
// with explicit result roots, and reject reports from another fixture version.
import { readFileSync as read } from 'node:fs';
import assert from 'node:assert/strict';
import { revision, sha } from './assets.mjs';

const fixtures = [
  {
    env: 'OFFICIAL_MOTION',
    name: 'reflection-history',
    title: '独立运动与反射历史',
    description:
      '固定最后一帧，只改变前一帧。左侧始终关闭历史，右侧两张按所选条件回放。对照图使用 Tide3D Web，未计入原版对齐率。',
    labels: {
      control: '关闭历史',
      reuse: '固定镜头',
      pan: '镜头平移',
      object: '物体横移',
      combined: '同时移动',
      dolly: '物体纵移',
      rotate: '旋转',
      occlusion: '前景遮挡',
      replace: '同位换物',
      cut: '突然换色',
      reset: '重置历史',
      skin: '骨骼弯曲',
      morph: '形态目标',
      skinStill: '骨骼静止',
      morphStill: '形态静止',
    },
  },
  {
    env: 'OFFICIAL_TRANSPARENT',
    name: 'transparent-faces',
    title: '双面透明与合成顺序',
    description: '用重叠几何体检查双面、深度写入和显式渲染顺序。',
    labels: {
      base: '双面与镜像',
      single: '强制单绘',
      singleNoWrite: '单绘且关闭深度写入',
      order: '改变绘制顺序',
      pane: '透射面居中',
      paneNear: '透射面移到最前',
      paneFirst: '透射面优先绘制',
      paneGroup: '组顺序覆盖对象',
      paneTilt: '倾斜穿过双面网格',
    },
  },
  {
    env: 'OFFICIAL_PHYSICAL',
    name: 'physical-maps',
    title: '高级物理材质与通道共享',
    description: '四张纹理驱动多个物理因子。等价常量组用于检查通道读取与色彩空间。',
    labels: {
      base: '组合材质',
      scalar: '等价常量',
      clearcoat: '清漆',
      sheen: '织物',
      film: '薄膜',
      rotation: '拉丝方向',
    },
  },
  {
    env: 'OFFICIAL_NODES',
    name: 'node-surfaces',
    title: 'TSL 控制流与材质阴影',
    description:
      'Phong 与 Standard 材质在同一光照下对照投影、遮罩和逐片元分支。控制流测试改变循环阈值。',
    labels: {
      base: '完整光照',
      cast: '关闭投影',
      receive: '关闭受影',
      environment: '关闭环境光',
      uniform: '改变底色',
      control: '改变循环阈值',
      lanes: '按分量选择颜色',
      reduce: '向量条件归约',
    },
  },
];

export function experiments() {
  return fixtures
    .filter(({ env }) => process.env[env])
    .map(({ env, name, title, labels, description }) => {
      const report = JSON.parse(read(process.env[env] + '/report.json'));
      assert.equal(
        report.source,
        sha(read(new URL('../reference/' + name + '.js', import.meta.url))),
        name,
      );
      assert.deepEqual([report.width, report.height], [640, 400]);
      if (name === 'reflection-history') {
        assert.equal(report.backend, 'Metal');
        assert.deepEqual(report.modes.map((m) => m.id).sort(), Object.keys(labels).sort());
        for (const { id } of report.modes) assert.ok(report.crossHost[id].mae < 0.1);
      } else {
        assert.equal(report.revision, revision);
        assert.equal(report.nativeCapture, 'offscreen');
        assert.deepEqual(Object.keys(report.comparisons).sort(), Object.keys(labels).sort(), name);
      }
      return { name, title, description, labels, report };
    });
}

export function embedExperiments(list) {
  for (const item of list) {
    const { env } = fixtures.find((f) => f.name === item.name);
    const png = (host, mode) =>
      'data:image/png;base64,' +
      read(process.env[env] + '/' + host + '-' + mode + '.png').toString('base64');
    const images = (item.images = {});
    for (const mode of Object.keys(item.labels)) {
      images[mode] =
        item.name === 'reflection-history'
          ? [images.control?.[0] ?? png('web', 'control'), png('web', mode), png('native', mode)]
          : ['upstream', 'web', 'native'].map((host) => png(host, mode));
    }
  }
}
