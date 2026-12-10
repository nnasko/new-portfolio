import * as THREE from 'three';
import type { Block } from '../content';
import { heightAt } from './terrain';

// Where each block of 3D text stands in the world.
//
// A block is laid out for one particular view: the camera's resting place at its stop of the
// trail, or at its side trip. From there it sits where its placement says it should on screen,
// one CSS pixel of text covering one CSS pixel of screen. But it is then left standing at that
// spot in the world. The camera can lean, fly up to it or carry on past it, and the words stay
// where they are, like a sign beside the trail.

/** The screen the text is being laid out for. */
export interface Screen {
  /** Size in CSS pixels. */
  width: number;
  height: number;
  /** Vertical field of view, in degrees. */
  fov: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Anchor {
  /** Middle of the text. */
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  /** World units covered by one CSS pixel of text. */
  unit: number;
  /** How far in front of its home view the text ended up. */
  depth: number;
}

export function createAnchor(): Anchor {
  return { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), unit: 1, depth: 1 };
}

// CSS pixels left clear under the top of the screen, where the page's links are.
const TOP_MARGIN = 96;
// How far above the ground the bottom of a standing block is held, in world units.
const GROUND_GAP = 0.3;
// A standing block that does not fit is brought nearer, but never nearer than this.
const MIN_DEPTH = 6;

// A camera, because lookAt() points a camera's back at the target and any other object's front.
const rig = new THREE.PerspectiveCamera();
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const back = new THREE.Vector3();
const blockRight = new THREE.Vector3();
const blockUp = new THREE.Vector3();
const point = new THREE.Vector3();
const turn = new THREE.Quaternion();
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/**
 * Works out where a block stands, for a camera resting at `cam` and looking at `look`.
 *
 * A placement marked `stand` has its bottom edge rested on the ground instead of being held at a
 * fixed height on screen, so the words stand in the grass rather than hang in front of it. If
 * that pushes the top of the block up under the page's links, the whole block is brought
 * nearer, which lowers the point where it meets the ground.
 */
export function standBlock(
  block: Block,
  size: Size,
  screen: Screen,
  cam: THREE.Vector3,
  look: THREE.Vector3,
  out: Anchor,
  // How high the ground is at a point. Another scene (a room, a desk top) passes its own.
  ground: (x: number, z: number) => number = heightAt,
): Anchor {
  const spot = screen.width < 768 ? block.narrow : block.wide;
  rig.position.copy(cam);
  rig.lookAt(look);
  rig.updateMatrixWorld();
  right.setFromMatrixColumn(rig.matrixWorld, 0);
  up.setFromMatrixColumn(rig.matrixWorld, 1);
  back.setFromMatrixColumn(rig.matrixWorld, 2);

  out.quaternion.copy(rig.quaternion);
  out.quaternion.multiply(turn.setFromAxisAngle(Y_AXIS, spot.yaw ?? 0));
  out.quaternion.multiply(turn.setFromAxisAngle(X_AXIS, spot.pitch ?? 0));
  blockRight.set(1, 0, 0).applyQuaternion(out.quaternion);
  blockUp.set(0, 1, 0).applyQuaternion(out.quaternion);

  const tan = Math.tan(THREE.MathUtils.degToRad(screen.fov) / 2);
  // Middle of the words, in pixels from the middle of the screen (x to the right, y up).
  const x = spot.x * screen.width + (0.5 - spot.ax) * size.width - screen.width / 2;
  const lowest = screen.height / 2 - (spot.y * screen.height + (0.5 - spot.ay) * size.height);
  const highest = screen.height / 2 - TOP_MARGIN - size.height / 2;

  let depth = spot.depth ?? block.depth;
  let unit = 1;
  let y = lowest;
  for (let attempt = 0; attempt < 14; attempt++) {
    unit = (2 * depth * tan) / screen.height;
    y = lowest;
    if (!spot.stand) break;
    // Lift the block until the lowest of three points along its bottom edge clears the ground.
    // Lifting moves those points a little further away too, so it takes a few goes to settle.
    for (let pass = 0; pass < 4; pass++) {
      let lift = 0;
      for (let i = -1; i <= 1; i++) {
        point
          .copy(cam)
          .addScaledVector(back, -depth)
          .addScaledVector(right, x * unit)
          .addScaledVector(up, y * unit)
          .addScaledVector(blockRight, (i * size.width * unit) / 2)
          .addScaledVector(blockUp, (-size.height * unit) / 2);
        lift = Math.max(lift, ground(point.x, point.z) + GROUND_GAP - point.y);
      }
      if (lift <= 0) break;
      y += lift / (unit * Math.max(0.3, up.y));
    }
    // Nearer ground is lower on the screen. So the block is brought nearer when its top would be
    // under the page's links, and when the ground has pushed it further up the screen than its
    // placement allows (on a phone that would put the words over the thing they are about).
    const underLinks = y > highest;
    const tooHigh = spot.sink !== undefined && y - lowest > spot.sink * screen.height;
    if ((!underLinks && !tooHigh) || depth <= MIN_DEPTH) break;
    depth = Math.max(MIN_DEPTH, depth * 0.92);
  }

  out.position.copy(cam).addScaledVector(back, -depth).addScaledVector(right, x * unit).addScaledVector(up, y * unit);
  out.unit = unit;
  out.depth = depth;
  return out;
}

/**
 * The wedge of ground between a viewpoint and the foot of a block of text, seen from above.
 * Anything tall growing inside it would stand between the reader and the words.
 */
export interface Sightline {
  fromX: number;
  fromZ: number;
  leftX: number;
  leftZ: number;
  rightX: number;
  rightZ: number;
  /** Distance from the viewpoint to the text, for turning world units into a share of the way. */
  length: number;
  /**
   * How far along the wedge grass starts to matter, as a share of the way. The line of sight to
   * the foot of the letters starts at eye height and only comes down among the blades near the end.
   */
  low: number;
}

export function sightline(anchor: Anchor, size: Size, cam: THREE.Vector3): Sightline {
  blockRight.set(1, 0, 0).applyQuaternion(anchor.quaternion);
  // A little wider than the words themselves, so nothing crowds their ends either.
  const half = (size.width * anchor.unit) / 2 + 2.5;
  return {
    fromX: cam.x,
    fromZ: cam.z,
    leftX: anchor.position.x - blockRight.x * half,
    leftZ: anchor.position.z - blockRight.z * half,
    rightX: anchor.position.x + blockRight.x * half,
    rightZ: anchor.position.z + blockRight.z * half,
    length: Math.hypot(anchor.position.x - cam.x, anchor.position.z - cam.z),
    // 2.8 is a little more than the tallest tuft of grass.
    low: THREE.MathUtils.clamp(1 - 2.8 / Math.max(3, cam.y - (anchor.position.y - (size.height * anchor.unit) / 2)), 0.3, 0.9),
  };
}

/**
 * How far along a sightline a point on the ground is: 0 at the viewpoint, 1 at the text, more
 * than 1 behind it. Returns -1 for a point that is not in the wedge at all.
 *
 * `pad` widens the wedge by that many world units on both sides. A tree is not a point: its
 * branches reach a few units out from the trunk, and the viewer leans from side to side.
 */
export function alongSightline(line: Sightline, x: number, z: number, pad = 0): number {
  const ax = line.leftX - line.fromX;
  const az = line.leftZ - line.fromZ;
  const bx = line.rightX - line.fromX;
  const bz = line.rightZ - line.fromZ;
  const cross = ax * bz - az * bx;
  if (Math.abs(cross) < 1e-6) return -1;
  // The point written as "u of the way to the left end plus v of the way to the right end".
  const px = x - line.fromX;
  const pz = z - line.fromZ;
  const u = (px * bz - pz * bx) / cross;
  const v = (ax * pz - az * px) / cross;
  // A negative u puts the point outside the right-hand edge of the wedge, by u times the
  // distance of the left end from that edge. The same goes for v and the left-hand edge.
  const outsideRight = (-u * Math.abs(cross)) / Math.hypot(bx, bz);
  const outsideLeft = (-v * Math.abs(cross)) / Math.hypot(ax, az);
  return outsideRight > pad || outsideLeft > pad ? -1 : u + v;
}
