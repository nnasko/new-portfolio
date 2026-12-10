import * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Rig } from './assets';

// A deer: one skinned model whose neck bends, so its head can go right down to the grass and
// come back up with no gap at the shoulders. The moves are made in Blender (see build_deer in
// scripts/blender/build_world_models.py) and played here on a copy of the skeleton.

type Mood = 'graze' | 'idle' | 'alert';
const MOODS: Mood[] = ['graze', 'idle', 'alert'];

export interface Deer {
  readonly group: THREE.Group;
  /**
   * Moves it on by one frame. `startled` is true for a while after it has been clicked.
   * Returns true while it is changing from one mood to another, when its shadow moves most.
   */
  update(dt: number, time: number, startled: boolean, still: boolean): boolean;
}

/** `phase` sets it apart from the other deer, so they do not all lift their heads at once. */
export function createDeer(rig: Rig, material: THREE.Material, phase: number): Deer {
  const group = new THREE.Group();
  // A plain copy would share one skeleton between every deer. This gives each its own bones.
  const body = clone(rig.scene);
  group.add(body);
  body.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.material = material;
    child.castShadow = true;
    // "Is it on screen" is worked out from the resting pose. Grazing, the head is well outside that.
    child.frustumCulled = false;
  });

  const mixer = new THREE.AnimationMixer(body);
  const actions = {} as Record<Mood, THREE.AnimationAction>;
  MOODS.forEach((mood) => {
    const clip = rig.clips.find((one) => one.name === mood);
    if (!clip) throw new Error(`The deer has no "${mood}" animation`);
    actions[mood] = mixer.clipAction(clip);
  });
  let mood: Mood = 'graze';
  actions.graze.play();
  // Each starts at a different point in the nibbling, and is in its pose before the first frame is drawn.
  mixer.update(phase);
  let changed = -10;

  return {
    group,
    update(dt: number, time: number, startled: boolean, still: boolean): boolean {
      if (still) return false;
      // Head down to graze for a good while, then up to look about, then down again.
      const next: Mood = startled ? 'alert' : Math.sin(time * 0.33 + phase) > -0.25 ? 'graze' : 'idle';
      if (next !== mood) {
        actions[next].reset().play();
        // Up fast when startled, unhurried otherwise.
        actions[next].crossFadeFrom(actions[mood], next === 'alert' ? 0.25 : 0.9, false);
        mood = next;
        changed = time;
      }
      mixer.update(dt);
      return time - changed < 1;
    },
  };
}
