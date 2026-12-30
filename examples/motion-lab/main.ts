/// <reference path="../skybreak/assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, models, ui, GamePanel } from '@tide3d/engine';
import suit from '../skybreak/aviator.glb';
import { studio } from './studio';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(33, 1.6, 0.06, 40);
camera.position.set(0, 1.27, 4.15);
camera.lookAt(0, 0.73, 0);
const game = new Game({
  systems: [levels, models, ui],
  scene,
  camera,
  panelInput: true,
  touch: true,
  keys: { KeyC: 'pace', KeyF: 'full' },
});
const { baton, beacon } = studio(scene);
const ink = 0x091521,
  honey = 0xffbd66,
  mint = 0x68f5e0;
const title = new GamePanel(1120, 90);
const buttons = new GamePanel(1120, 63);
game.ui.mount(title, { anchor: 'top', width: 0.875, margin: 0.045 });
game.ui.mount(buttons, { anchor: 'bottom', width: 0.875, margin: 0.054 });
buttons
  .button('jump', 0, 0, 353, 63, { label: 'SPACE   LAYER', scale: 4, color: ink, background: mint })
  .button('full', 365, 0, 240, 63, { label: 'F   FULL', scale: 4, color: ink, background: honey })
  .button('interact', 617, 0, 250, 63, {
    label: 'E   GEAR',
    scale: 4,
    color: mint,
    background: ink,
  })
  .button('pace', 879, 0, 241, 63, { label: 'C   RUN', scale: 4, color: honey, background: ink });

const pilots = game.models.load(suit).then((control) => [control, control.clone()] as const);
game.levels.add('relay', (level) => {
  let read = (): Record<string, number | string | boolean> => ({ ready: false });
  level.inspect('lab', () => read());
  level.whenReady(pilots, ([control, pilot]) => {
    for (const model of [control, pilot]) {
      model.scene.position.x = model === control ? -0.89 : 0.89;
      model.scene.rotation.y = 0.68;
      level.add(model.scene);
    }
    const wrist = 'Skeleton_arm_joint_R__3_';
    const hand = pilot.bone(wrist);
    const mount = () => pilot.mount(wrist, baton);
    let gear: ReturnType<typeof mount> | undefined = mount();
    level.onLeave(() => gear?.dispose());
    level.onInput('interact', () => {
      if (gear) {
        gear.dispose();
        gear = undefined;
      } else gear = mount();
    });

    const loops = { run: 'Run', idle: 'Idle' };
    const reference = level.own(control.animator(loops));
    let pulses = 0;
    const swing = {
      clip: 'Strike',
      once: true,
      speed: 0.23,
      fade: 0.16,
      markers: { pulse: 0.3 },
    } as const;
    const motion = level.own(
      pilot.animator(
        {
          ...loops,
          layer: { ...swing, mask: 'Skeleton_torso_joint_2' },
          full: { ...swing, priority: 1 },
        },
        {
          onMarker: () => {
            pulses++;
            beacon.scale.setScalar(1.7);
          },
        },
      ),
    );
    level.onInput('jump', () => motion.trigger('layer'));
    level.onInput('full', () => motion.trigger('full'));
    level.onInput('pace', () => {
      const base = motion.base === 'run' ? 'idle' : 'run';
      reference.set(base);
      motion.set(base);
    });

    // Sample actual local joint rotations and a world-space socket after both mixers.
    const difference = (joint: string) =>
      T.MathUtils.radToDeg(
        control
          .bone(joint)
          .quaternion.clone()
          .normalize()
          .angleTo(pilot.bone(joint).quaternion.clone().normalize()),
      );
    const handPos = new T.Vector3(),
      grip = new T.Vector3();
    const legs = ['leg_joint_L_1', 'leg_joint_R_1', 'leg_joint_L_2', 'leg_joint_R_2'];
    read = () => {
      hand.getWorldPosition(handPos);
      return {
        ready: true,
        state: motion.state,
        base: motion.base,
        progress: motion.progress,
        pulses,
        equipped: baton.parent === hand,
        gap: baton.getWorldPosition(grip).distanceTo(handPos),
        x: handPos.x,
        y: handPos.y,
        z: handPos.z,
        leg: Math.max(...legs.map(difference)),
        arm: difference('Skeleton_arm_joint_R'),
      };
    };
    let last = '';
    level.afterPhysics(() => {
      beacon.scale.setScalar(Math.max(1, beacon.scale.x - 0.045));
      const caption = (motion.base + ' ' + motion.state).toUpperCase();
      const meter = Math.round(100 * motion.progress);
      const key = caption + meter + !!gear;
      if (key === last) return;
      last = key;
      title
        .clear()
        .text('RELAY', 0, 0, { scale: 6, italic: true })
        .text('MOTION STUDY', 0, 56, { scale: 3, color: mint })
        .text('01   BASE', 390, 4, { scale: 3, color: honey, align: 'right' })
        .text(motion.base.toUpperCase(), 390, 42, { scale: 5, align: 'right' })
        .text('02   MIX', 730, 4, { scale: 3, color: mint })
        .text(motion.state.toUpperCase(), 730, 42, { scale: 5 })
        .text(gear ? 'BATON ON' : 'BATON OFF', 1120, 4, { scale: 3, color: mint, align: 'right' })
        .text(meter + '%', 1120, 42, { scale: 4, align: 'right' })
        .rect(465, 42, 190, 8, 0x254155)
        .rect(465, 42, Math.max(1, meter * 1.9), 8, mint);
    });
  });
});
game.levels.go('relay');
game.start();
