// A host-only injector. The production entry still handles all ray casts and
// keyboard events, and the probe reads only the regular level inspection.
import { Game } from '@tide3d/engine';
import { Vector3 } from '@tide3d/three';

const start = Game.prototype.start;
Game.prototype.start = function () {
  const result = start.call(this);
  this.renderer.ready.then(() => {
    const inspect = () => this.levels.gameplay().components;
    const select = (code) => {
      globalThis.__keyboard(code, true);
      globalThis.__keyboard(code, false);
      this.step();
      return inspect().harbor.tracked;
    };
    const click = (point) => {
      this.camera.updateMatrixWorld();
      point.project(this.camera);
      const { width, height } = this.renderer.domElement.getBoundingClientRect();
      const x = ((point.x + 1) * width) / 2;
      const y = ((1 - point.y) * height) / 2;
      globalThis.__pointerButton(x, y, true);
      globalThis.__pointerButton(x, y, false);
      this.step();
      return { x, y, selected: inspect().harbor.tracked };
    };

    this.step();
    // Take a front-row torso clear of the player's silhouette.
    const [id, x, z] = inspect().promenade.walkers.find(([, x, z]) => z > 215 && x > 50 && x < 310);
    const pedestrian = click(new Vector3(x / 100, 0.24, z / 100));
    const view = () => {
      const { harbor, promenade } = inspect();
      const slot = promenade.walkers.findIndex(([key]) => key === id);
      return { wide: harbor.wide, slot, selected: harbor.tracked };
    };
    const views = [view()];
    select('KeyV');
    views.push(view());
    const cycle = Array.from({ length: 97 }, () => select('KeyP'));
    select('KeyV');
    views.push(view());
    const truck = click(this.find('truck-2').localToWorld(new Vector3(0, 0.65, 0.37)));
    cycle.push(select('KeyC'), select('KeyC'), select('KeyC'));
    globalThis.__tideReplayProbe = {
      profile: {},
      id,
      pedestrian,
      views,
      truck,
      cycle,
    };
  });
  return result;
};
