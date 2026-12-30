import { prepare } from 'probe:packet';
import { WebGLRenderer as Renderer } from 'probe:renderer';
export * from 'probe:renderer';
export class WebGLRenderer extends Renderer {
  constructor(options) {
    super(options);
    if (this.isTideRenderer) this.info.measureTimings = true;
    window.__testRenderer = this;
    if (this.ready)
      this.ready.then(
        () => (window.__ready = true),
        (e) => console.error(e),
      );
    if (__TIDE_DIAGNOSTIC__) this.diagnostics = true;
    // r180 installs render on the instance, so a prototype override misses it.
    const draw = this.render.bind(this);
    this.render = (...args) => {
      if (!window.__attempts) {
        const stats = { calls: 0, visible: 0, lights: {}, materials: {}, features: {} };
        args[0].traverseVisible((o) => {
          if (o.isLight) stats.lights[o.type] = (stats.lights[o.type] || 0) + 1;
          if (!o.material) return;
          stats.visible++;
          if (!o.layers.test(args[1].layers)) return;
          if (o.isMesh) stats.calls++;
          const m = o.material;
          stats.materials[m.type] = (stats.materials[m.type] || 0) + 1;
          for (const k of [
            'transparent',
            'alphaTest',
            'vertexColors',
            'map',
            'normalMap',
            'aoMap',
            'alphaMap',
            'emissiveMap',
            'lightMap',
            'envMap',
          ])
            if (m[k]) stats.features[k] = (stats.features[k] || 0) + 1;
          if (m.vertexColors && m.map) stats.features.combined = (stats.features.combined || 0) + 1;
        });
        window.__draw = stats;
      }
      const start = performance.now();
      window.__attempts++;
      const before = this.info.render.frame;
      const res = draw(...args);
      if (this.isTideRenderer && before === this.info.render.frame) return res;
      if (__TIDE_CAPTURE__) window.__prepare = () => prepare(args[0], args[1], this);
      if (this.isTideRenderer) window.__firstInfo ??= this.info.tide;
      if (!this.isTideRenderer || window.__ready) {
        const now = performance.now();
        window.__total += now - start;
        // Count only submissions to the canvas, excluding intermediate passes.
        if (!this.getRenderTarget()) {
          window.__samples.push({
            width: this.domElement.width,
            height: this.domElement.height,
            calls: this.info.render.calls,
            triangles: this.info.render.triangles,
            ...this.info.tide,
          });
          window.__times.push(window.__total);
          window.__ends.push(now);
          window.__total = 0;
        }
      }
      return res;
    };
  }
}
