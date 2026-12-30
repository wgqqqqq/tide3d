import { streamCells } from '@tide3d/engine';
import { addSettlement } from '@tide3d/engine/kits';
import * as T from '@tide3d/three';
import { setup, shift, population } from '../industry/shift';
import { amber, aqua, box, harbor, ink, ochre, quay, white } from '../nightport/port';
import { skiff } from '../nightport/skiff';
import { HarborPass, harborSky } from '../nightport/tide';
import { storm } from '../nightport/storm';

const { game, scene, camera } = setup('nightport.storm');
const clock = { value: 0 },
  boat = skiff(),
  cargo = new T.Group(),
  sky = harborSky(scene, clock);
sky.name = 'harbor-sky';
const fog = new T.FogExp2(0x39315c, 0.011);
scene.fog = fog;
harbor(scene);
boat.scale.setScalar(1.12);
scene.add(boat, cargo);
box(cargo, ink, 0, 0.34, 0, 1.8, 0.83, 4.3);
box(cargo, white, 0, 1.03, -1.34, 1.69, 0.82, 1.01);
box(cargo, aqua, 0, 1.34, -0.8, 1.52, 0.18, 0.09);
for (let i = 0; i < 3; i++) box(cargo, ochre, 0, 1.12, -0.32 + i * 0.93, 1.52, 0.84, 0.87);
box(cargo, amber, 0, 1.6, 1.56, 1.52, 0.12, 0.8);
const pass = new HarborPass(scene, clock, boat);
game.postProcess = pass;

game.levels.add('port', (level) => {
  const yard = addSettlement(level, 'shipyard', { population, stock: 14, seed: 7104 });
  const weather = level.own(storm(scene));
  const docks = level.own(
    streamCells(
      16,
      1,
      (i, j) => {
        const group = quay(i, j);
        scene.add(group);
        return group;
      },
      (group) => group.removeFromParent(),
    ),
  );
  const p = boat.position;
  let map = false,
    remote = false;
  level.persist('helm', {
    save: () => ({ x: p.x, z: p.z, map, remote }),
    restore: (v) => {
      p.set(v.x, 0, v.z);
      map = v.map;
      remote = v.remote;
    },
  });
  level.onInput('map', () => {
    map = !map;
  });
  level.onInput('restart', () => {
    p.set(0, 0, 0);
    map = remote = false;
  });
  shift(level, game, yard, pass.overlayRoot, {
    title: 'NIGHTPORT / 07',
    source: 'TIMBER WHARF',
    storm: 'RAIN',
    input: 'WOOD',
    product: 'HULLS',
    controls: 'WASD PILOT   M MAP   ',
    fee: 20,
    freight: 2,
    target: 12,
    depot: [-8.1, 1.36, -5],
    origin: [-8.1, 1.36, -53],
    draw(s, away) {
      if (remote !== away) {
        p.z = away ? -48 : 0;
        remote = away;
      }
      const center = away ? -48 : 0;
      const [dx, dz] = game.input.axis();
      p.x = T.MathUtils.clamp(p.x + dx * 0.1, -1.45, 1.45);
      p.z = T.MathUtils.clamp(p.z + dz * 0.2, center - 22, center + 3);
      docks.update(8, p.z + 8);
      const t = (clock.value = s.tick / 60);
      p.y = 0.06 + Math.sin(t * 2.1) * 0.044;
      boat.rotation.set(
        Math.sin(t * 2.8) * 0.019,
        -dx * 0.09,
        -dx * 0.093 + 0.025 * Math.sin(t * 1.6),
      );
      cargo.visible = s.inTransit > 0;
      if (cargo.visible)
        cargo.position.set(s.bypass ? 4 : -4, 0.01, -68 + (63 * s.elapsed) / s.duration);
      fog.density = map ? 0.004 : s.blocked ? 0.017 : 0.011;
      if (map) {
        camera.position.set(p.x + 18, 50, p.z + 38);
        camera.lookAt(p.x, 0, p.z - 41);
      } else {
        camera.position.set(p.x, 3.5, p.z + 8.18);
        camera.lookAt(p.x, 1.74, p.z - 14);
      }
      sky.position.copy(camera.position);
      weather.update(s.tick, s.blocked, s.hired, s.stalled);
      scene.userData.docks = { ...docks.stats, z: p.z, map };
    },
  });
});
game.load();
game.levels.go('port');
game.start();
