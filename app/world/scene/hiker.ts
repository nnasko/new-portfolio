import * as THREE from 'three';
import type { Rig } from './assets';
import { heightAt, TRAIL_SAMPLES } from './terrain';

// The little walker on the trail. The scene tells them how far along the trail to be (wherever
// the camera can see them), and they go there on foot: a walk for a few paces, a run to catch
// up, a climb where the ground is steep. The moves themselves are made in Blender (see
// build_hiker in scripts/blender/build_world_models.py) and played here on the model's skeleton.

const SCALE = 1.55;
// Where they wait when the page opens: beside the van, a few paces off the trail.
const START = new THREE.Vector3(16.5, 0, 12.5);
// The first trail sample they join the trail at. Before that the trail runs behind the camera.
const JOIN = 34;

type Gait = 'idle' | 'walk' | 'run' | 'climb' | 'cheer' | 'wave';
const GAITS: Gait[] = ['idle', 'walk', 'run', 'climb', 'cheer', 'wave'];

// For each way of getting about: the ground one cycle of the clip covers at the model's own size,
// how long the cycle lasts, and the fastest it may be played. Speeding the clip up to match the
// ground covered is what keeps the feet from sliding, but past about double it is a blur of legs.
const STRIDES = {
  walk: { reach: 0.9, time: 1.0, fastest: 2.1 },
  run: { reach: 1.5, time: 0.6, fastest: 2.2 },
  climb: { reach: 0.72, time: 1.2, fastest: 2.2 },
} as const;
// Rise over run above which the walk gives way to the climb.
const STEEP = 0.42;
const CHEER_TIME = 1.2;

export interface Hiker {
  readonly group: THREE.Group;
  /** How long their route is, from the van to the summit. */
  readonly length: number;
  /** How far along the route they are right now. */
  readonly at: number;
  /** Where the ground point `distance` along the route is. Only x and z of `out` are set. */
  point(distance: number, out: THREE.Vector3): THREE.Vector3;
  /**
   * Moves them on by one frame towards `goal`, a distance along the route. `cheer` is how many
   * seconds ago they were last clicked, and `seen` is whether the camera can see them right now.
   * Returns true while they are on the move, which is when their shadow needs redrawing.
   */
  update(dt: number, time: number, goal: number, camera: THREE.Vector3, cheer: number, still: boolean, seen: boolean): boolean;
}

export function createHiker(rig: Rig, material: THREE.Material): Hiker {
  // The route: from the van across the grass to the trail, then up the trail to the summit.
  const route = [START.clone(), ...TRAIL_SAMPLES.slice(JOIN).map((p) => new THREE.Vector3(p.x, 0, p.z))];
  const reach: number[] = [0];
  for (let i = 1; i < route.length; i++) reach.push(reach[i - 1] + route[i].distanceTo(route[i - 1]));
  const length = reach[reach.length - 1];

  const group = new THREE.Group();
  group.scale.setScalar(SCALE);
  group.add(rig.scene);
  rig.scene.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    // The scene's own flat-shaded material, the same one every other model wears.
    child.material = material;
    child.castShadow = true;
    // The test for "is this on screen" uses the model's resting pose. Mid cheer, the stick is
    // well outside that, and they would blink out near the edge of the picture.
    child.frustumCulled = false;
  });

  const mixer = new THREE.AnimationMixer(rig.scene);
  const actions = {} as Record<Gait, THREE.AnimationAction>;
  GAITS.forEach((gait) => {
    const clip = rig.clips.find((one) => one.name === gait);
    if (!clip) throw new Error(`The hiker has no "${gait}" animation`);
    actions[gait] = mixer.clipAction(clip);
  });
  // A cheer is one jump, held at its last frame until the next move fades in.
  actions.cheer.setLoop(THREE.LoopOnce, 1);
  actions.cheer.clampWhenFinished = true;
  let gait: Gait = 'idle';
  actions.idle.play();
  // Strikes the first pose straight away, for anyone who has asked for no motion.
  mixer.update(0);
  const change = (next: Gait): void => {
    if (next === gait) return;
    actions[next].reset().play();
    actions[next].crossFadeFrom(actions[gait], 0.22, false);
    gait = next;
  };

  /** The point `at` units along the route, and which way the route runs there. */
  const spot = new THREE.Vector3();
  let heading = 0;
  const locate = (at: number): void => {
    const d = THREE.MathUtils.clamp(at, 0, length);
    let i = 1;
    while (i < route.length - 1 && reach[i] < d) i++;
    const t = (d - reach[i - 1]) / Math.max(1e-6, reach[i] - reach[i - 1]);
    spot.lerpVectors(route[i - 1], route[i], t);
    heading = Math.atan2(route[i].x - route[i - 1].x, route[i].z - route[i - 1].z);
  };
  const groundAt = (at: number): number => {
    locate(at);
    return heightAt(spot.x, spot.z);
  };

  // -1 until the first frame, when they are simply put where they belong.
  let at = -1;
  let facing = 0;
  let y = 0;

  return {
    group,
    length,
    get at(): number {
      return Math.max(0, at);
    },
    point(distance: number, out: THREE.Vector3): THREE.Vector3 {
      locate(distance);
      out.x = spot.x;
      out.z = spot.z;
      return out;
    },
    update(dt: number, time: number, goal: number, camera: THREE.Vector3, cheer: number, still: boolean, seen: boolean): boolean {
      const first = at < 0;
      let next: Gait = 'idle';
      let way = 1;
      let rate = 1;
      if (first || still) {
        at = goal;
      } else {
        let gap = goal - at;
        // A long way behind and out of sight: nobody is watching, so they turn up a few paces
        // short of where they are wanted and only that last stretch is walked.
        if (!seen && Math.abs(gap) > 22) {
          at = goal - Math.sign(gap) * 10;
          gap = goal - at;
        }
        const far = Math.abs(gap);
        way = Math.sign(gap) || 1;
        if (far > 0.05) {
          // Uphill and steep is a climb. Anything else is a walk, or a run when there is ground to make up.
          const rise = (groundAt(at + way * 1.2) - groundAt(at)) / 1.2;
          next = rise > STEEP ? 'climb' : far < 3.5 ? 'walk' : 'run';
          const stride = STRIDES[next];
          const natural = (stride.reach * SCALE) / stride.time;
          // Faster the further there is to go, easing down to an amble on arrival.
          const speed = Math.min(natural * stride.fastest, natural * (0.7 + far * (next === 'run' ? 0.12 : 0.5)));
          rate = speed / natural;
          at += way * Math.min(far, speed * dt);
        }
      }

      locate(at);
      // The ground is rough: follow it with a little lag so they do not judder over every facet.
      const ground = heightAt(spot.x, spot.z);
      y = first || still ? ground : y + (ground - y) * (1 - Math.exp(-dt * 14));
      const moving = next !== 'idle';
      // On the move they face the way they are going (back down the trail when the page scrolls
      // back up). Standing, they turn to whoever is watching.
      const toward = moving ? heading + (way < 0 ? Math.PI : 0) : Math.atan2(camera.x - spot.x, camera.z - spot.z);
      const turn = Math.atan2(Math.sin(toward - facing), Math.cos(toward - facing));
      facing += turn * (first || still ? 1 : 1 - Math.exp(-dt * (moving ? 10 : 3.5)));
      group.position.set(spot.x, y, spot.z);
      group.rotation.set(0, facing, 0);
      if (still) return false;

      // Clicked: a jump with both arms in the air, wherever they are and whatever they were doing.
      const cheering = cheer < CHEER_TIME;
      if (cheering) next = 'cheer';
      // By the van, before the page has been scrolled, they wave every so often.
      else if (!moving && at < 0.5 && Math.sin(time * 0.7) > 0.45) next = 'wave';
      change(next);
      actions[gait].timeScale = moving && !cheering ? rate : 1;
      mixer.update(dt);
      return moving || cheering;
    },
  };
}
