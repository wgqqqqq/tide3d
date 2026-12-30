/// <reference path="../skybreak/assets.d.ts" />
import * as T from '@tide3d/three';
import { Game, levels, models, ui, GamePanel } from '@tide3d/engine';
import suit from '../skybreak/aviator.glb';
import { ink, mint, gold, violet, station } from './station';

const scene = new T.Scene();
const camera = new T.PerspectiveCamera(29, 1.6, 0.06, 40);
camera.position.set(0, 1.14, 3.78);
camera.lookAt(0, 0.72, 0);
const game = new Game({
  systems: [levels, models, ui],
  scene,
  camera,
  panelInput: true,
  keys: { KeyF: 'distance', KeyC: 'pace' },
});
const { right, left, hub } = station(scene);
const title = new GamePanel(1120, 90);
const buttons = new GamePanel(1120, 63);
game.ui.mount(title, { anchor: 'top', width: 0.875, margin: 0.042 });
game.ui.mount(buttons, { anchor: 'bottom', width: 0.875, margin: 0.049 });
const pilots = game.models.load(suit).then((model) => [model, model.clone()] as const);
game.levels.add('dynamo', (level) => {
  let read = (): Record<string, number | boolean | string> => ({ ready: false });
  level.inspect('lab', () => read());
  level.whenReady(pilots, ([pilot, reference]) => {
    level.add(pilot.scene);
    const shoulder = 'Skeleton_arm_joint_R',
      wrist = 'Skeleton_arm_joint_R__3_',
      other = 'Skeleton_arm_joint_L__4_';
    level.own(pilot.mount(wrist, right.cuff));
    level.own(pilot.mount('Skeleton_arm_joint_L__2_', left.cuff));
    const loops = { idle: 'Idle', run: 'Run' };
    const control = level.own(reference.animator(loops));
    let sparks = 0,
      beats = 0,
      finished = 0;
    const motion = level.own(
      pilot.animator(
        {
          ...loops,
          charge: {
            clip: 'Hurt',
            once: true,
            mask: shoulder,
            layer: 'right',
            speed: 0.27,
            markers: { spark: 0.24 },
          },
          crank: {
            clip: 'Strike',
            once: true,
            mask: other,
            layer: 'left',
            speed: 0.12,
            markers: { beat: 0.25 },
          },
        },
        {
          onMarker: ({ marker }) => {
            if (marker === 'spark') sparks++;
            else if (marker === 'beat') beats++;
          },
          onFinish: () => finished++,
        },
      ),
    );
    let linked = false,
      far = false,
      inRange = false,
      duets = 0;
    level.onInput('jump', () => {
      if (motion.progressOf('crank') !== undefined || motion.progressOf('charge') !== undefined)
        return;
      motion.trigger('charge');
      motion.trigger('crank');
      duets++;
    });
    level.onInput('interact', () => (linked = !linked));
    level.onInput('distance', () => (far = !far));
    level.onInput('pace', () => {
      const next = motion.base === 'run' ? 'idle' : 'run';
      motion.set(next);
      control.set(next);
    });
    const origin = new T.Vector3(),
      goal = new T.Vector3(),
      elbow = new T.Vector3(),
      tip = new T.Vector3();
    const sample = (bone: string) =>
      T.MathUtils.radToDeg(
        pilot
          .bone(bone)
          .quaternion.clone()
          .normalize()
          .angleTo(reference.bone(bone).quaternion.clone().normalize()),
      );
    let last = '';
    level.afterPhysics(({ tick }) => {
      pilot.bone(shoulder).getWorldPosition(origin);
      goal.copy(origin);
      goal.x -= far ? 0.83 : 0.31;
      goal.y += 0.095 * Math.sin(tick / 31);
      goal.z += 0.155;
      elbow.copy(origin);
      elbow.y -= 0.75;
      hub.position.copy(goal);
      inRange = linked && pilot.reach(wrist, goal, { pole: elbow });
      const r = motion.progressOf('charge'),
        l = motion.progressOf('crank');
      right.update(r ?? 0);
      left.update(l ?? 0);
      const lock = linked ? (inRange ? 'LINKED' : 'LIMIT') : 'FREE';
      const key = [r !== undefined, l !== undefined, far, lock, sparks, beats, motion.base].join(
        '/',
      );
      if (last === key) return;
      last = key;
      title
        .clear()
        .text('DYNAMO', 0, 0, { scale: 6, italic: true })
        .text('RIGGING LAB', 0, 55, { scale: 3, color: violet })
        .text('R  /  ' + sparks, 387, 3, { scale: 3, color: gold, align: 'right' })
        .text(r === undefined ? 'READY' : 'CHARGE', 387, 44, { scale: 4, align: 'right' })
        .text('L  /  ' + beats, 730, 3, { scale: 3, color: mint })
        .text(l === undefined ? 'READY' : 'CRANK', 730, 44, { scale: 4 })
        .text('IK  /  ' + (far ? 'FAR' : 'NEAR'), 1120, 3, {
          scale: 3,
          color: violet,
          align: 'right',
        })
        .text(lock, 1120, 44, { scale: 4, align: 'right' });
      buttons.clear();
      for (const [i, [action, label, color]] of [
        ['jump', 'SPACE  BOTH', mint],
        ['interact', 'E  REACH', linked ? violet : 0x1e354f],
        ['distance', 'F  RANGE', far ? gold : 0x1e354f],
        ['pace', 'C  ' + (motion.base === 'idle' ? 'RUN' : 'IDLE'), gold],
      ].entries())
        buttons.button(String(action), 282 * i, 0, 274, 63, {
          label: String(label),
          color: color === 0x1e354f ? 0xffffff : ink,
          background: Number(color),
          scale: 3,
        });
    });
    read = () => ({
      ready: true,
      duets,
      linked,
      far,
      inRange,
      base: motion.base,
      beats,
      sparks,
      finished,
      right: motion.progressOf('charge') ?? -1,
      left: motion.progressOf('crank') ?? -1,
      rightDelta: sample(shoulder),
      leftDelta: sample(other),
      legDelta: sample('leg_joint_R_1'),
      gap: pilot.bone(wrist).getWorldPosition(tip).distanceTo(goal),
      distance: origin.distanceTo(tip),
      targetY: goal.y,
    });
  });
});
game.levels.go('dynamo');
game.start();
