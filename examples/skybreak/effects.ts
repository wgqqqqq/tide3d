import * as T from '@tide3d/three';
import type { Level } from '@tide3d/engine';

// One local pool for enemy impacts, pickups and the player's dash trail.
export function effects(level: Level, hero: T.Object3D) {
  const glow = level.own(new T.MeshBasicMaterial({ color: 0x7cfff5 }));
  const sparks = level.own(new T.MeshBasicMaterial({ color: 0xffcc53 }));
  const warning = level.own(new T.MeshBasicMaterial({ color: 0xff4527 }));
  const ink = level.own(
    new T.MeshStandardMaterial({ color: 0x253051, metalness: 0.65, roughness: 0.37 }),
  );
  const shard = level.own(new T.OctahedronGeometry(1));
  const cube = level.own(new T.BoxGeometry());
  const ring = level.own(new T.TorusGeometry(1, 0.033, 6, 40));
  const alert = new T.Mesh(ring, warning);
  alert.rotation.x = Math.PI / 2;
  const bolt = new T.Mesh(cube, warning);
  bolt.scale.set(0.12, 0.12, 1);
  alert.visible = bolt.visible = false;
  level.add(alert, bolt);
  const pack = new T.Group();
  pack.position.set(-0.31, 0.27, 0.1);
  const cannon = new T.Mesh(cube, ink);
  cannon.scale.set(0.16, 0.16, 0.67);
  const cell = new T.Mesh(cube, glow);
  cell.scale.set(0.17, 0.087, 0.134);
  cell.position.z = 0.2;
  const flare = new T.Mesh(shard, sparks);
  flare.position.z = 0.44;
  const jet = new T.Mesh(shard, glow);
  jet.scale.set(0.11, 0.12, 0.66);
  jet.position.set(0.0, -0.12, -0.69);
  pack.add(cannon, cell, flare, jet);
  hero.add(pack);
  let cursor = 0,
    beamLife = 0;
  const motes = Array.from({ length: 48 }, () => {
    const piece = new T.Mesh(shard, sparks);
    piece.visible = false;
    level.add(piece);
    return { piece, velocity: new T.Vector3(), life: 0 };
  });
  function burst(center: T.Vector3, count: number, blue = false) {
    for (let i = 0; i < count; i++) {
      const p = motes[cursor++ % motes.length],
        a = cursor * 2.4;
      p.velocity.set(Math.cos(a) * 0.065, 0.03 + 0.095 * Math.sin(a * 1.46), Math.sin(a) * 0.065);
      p.piece.position.copy(center);
      p.piece.material = blue ? glow : sparks;
      p.piece.visible = true;
      p.life = 16 + (cursor % 11);
      p.piece.rotation.set(a * 4, a * 7, a);
    }
  }
  return {
    burst,
    finish() {
      alert.visible = flare.visible = bolt.visible = jet.visible = false;
      for (const { piece } of motes) piece.visible = false;
    },
    muzzle: () => flare.getWorldPosition(new T.Vector3()),
    strike(from: T.Vector3) {
      const to = hero.position;
      bolt.position.lerpVectors(from, to, 0.5);
      bolt.scale.z = from.distanceTo(to);
      bolt.lookAt(to);
      beamLife = 8;
    },
    tick(dashing: boolean, firing: boolean, charge: number, grounded: boolean) {
      flare.visible = firing;
      flare.scale.setScalar(0.17);
      alert.visible = charge > 0 && grounded;
      alert.position.copy(hero.position);
      alert.position.y -= 0.81;
      alert.scale.setScalar(2.32 - 1.6 * charge);
      jet.visible = dashing;
      if (dashing) burst(hero.position, 2, true);
      bolt.visible = beamLife > 0;
      if (beamLife) beamLife--;
      for (const m of motes) {
        if (m.life <= 0) continue;
        m.piece.visible = --m.life > 0;
        m.velocity.y -= 0.005;
        m.piece.position.add(m.velocity);
        m.piece.scale.set(0.003 * m.life, 0.007 * m.life, 0.002 * m.life);
      }
    },
  };
}
