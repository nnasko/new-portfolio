import * as THREE from 'three';
import type { PlaceId } from '../content';
import { clamp01 } from './progress';
import { FALLS_TURN, CABIN, CAMP, EASEL, FALLS, heightAt, LAKE, LOOKOUT, MILL, SUMMIT, TERRACE } from './terrain';

type Triple = [number, number, number];

/** Where things stand. The scene puts its models at these same spots. */
export const FIRE = { x: CAMP.x + 5, z: CAMP.z + 4 };
export const SIGNPOST = { x: CAMP.x + 9, z: CAMP.z - 2 };
export const BOAT = { x: LAKE.x - 3, z: LAKE.z + 4 };
export const BOARD_SCALE = 1.7;

// How big each side trip's centrepiece is drawn, and which way it is turned (radians about the upright axis).
export const EASEL_SET = { scale: 1.35, turn: 0.22 };
export const CABIN_SET = { scale: 1.25, turn: -0.3 };
// Turned so the side the wheel hangs from faces the middle of the lake.
export const MILL_SET = { scale: 1.3, turn: Math.atan2(-MILL.toLake.z, MILL.toLake.x) };
export const LOOKOUT_SET = { scale: 1.5, turn: 0.5 };
export const FALLS_SET = { scale: 1.35, turn: FALLS_TURN };

/** Where a trail board stands and which way it faces. `index` runs 0 to 2, left to right. */
export function boardSpot(index: number): { x: number; z: number; turn: number } {
  const side = index - 1;
  // Fanned slightly towards the camera at the work stop.
  return { x: TERRACE.x + side * 10.5, z: TERRACE.z - Math.abs(side) * 2.5 + 3, turn: -side * 0.36 };
}

export interface PlaceView {
  cam: THREE.Vector3;
  look: THREE.Vector3;
}

/**
 * The camera's resting place at every side trip, for a screen of this shape.
 * On a desktop the text stands to the left, so the subject is framed to the right of the middle.
 * On a phone the text runs along the bottom (or the top, for the form), so the subject is
 * framed above (or below) the middle and the camera stands a little further back.
 */
export function buildPlaces(aspect: number): Record<PlaceId, PlaceView> {
  // 0 on a desktop-shaped screen, 1 on a tall phone. Same measure the main trail uses.
  const n = clamp01((1.25 - aspect) / 0.8);

  /**
   * A view of something standing at `spot`. All four points are measured from the ground under
   * the middle of it: x and z along the ground, y up.
   */
  const around = (
    spot: { x: number; z: number },
    wideCam: Triple,
    wideLook: Triple,
    narrowCam: Triple,
    narrowLook: Triple,
  ): PlaceView => {
    const base = new THREE.Vector3(spot.x, heightAt(spot.x, spot.z), spot.z);
    const cam = new THREE.Vector3(...wideCam).lerp(new THREE.Vector3(...narrowCam), n).add(base);
    const look = new THREE.Vector3(...wideLook).lerp(new THREE.Vector3(...narrowLook), n).add(base);
    // On sloping ground a height measured from the subject's feet can end up under the turf.
    cam.y = Math.max(cam.y, heightAt(cam.x, cam.z) + 2.6);
    return { cam, look };
  };

  // A project: face on to its board, close enough to read the screenshot.
  const board = (index: number): PlaceView => {
    const spot = boardSpot(index);
    const out = new THREE.Vector3(Math.sin(spot.turn), 0, Math.cos(spot.turn));
    const right = new THREE.Vector3(Math.cos(spot.turn), 0, -Math.sin(spot.turn));
    // Middle of the screenshot. It hangs 2.5 units up the board model, before the board is scaled.
    const middle = new THREE.Vector3(spot.x, heightAt(spot.x, spot.z) + 2.5 * BOARD_SCALE, spot.z);
    // Aimed a little below and to the left of it, and from slightly above. That lifts the board
    // into the top right of the picture and leaves grass, not the next board along, behind the text.
    const look = middle.clone().addScaledVector(right, -2.8 * (1 - n));
    look.y -= 1.5 + n * 1.7;
    const cam = look.clone().addScaledVector(out, 13.5 + n * 3);
    cam.y += 3.6 - n * 1.6;
    return { cam, look };
  };

  // A step of the contact form: on a ring round the summit, each step a little further along it.
  const summit = (degrees: number): PlaceView => {
    const angle = THREE.MathUtils.degToRad(degrees);
    // Wide enough that the paper plane, circling 13 units out, never passes right in front of the lens.
    const radius = 25 + n * 8;
    // Sideways shift so the flag stands to the right of the text on a wide screen.
    const left = new THREE.Vector3(-Math.sin(angle), 0, Math.cos(angle)).multiplyScalar(5 * (1 - n));
    const look = new THREE.Vector3(SUMMIT.x, SUMMIT.y + 6 + n * 6, SUMMIT.z).add(left);
    const cam = new THREE.Vector3(
      SUMMIT.x + Math.cos(angle) * radius, SUMMIT.y + 7 + n * 3, SUMMIT.z + Math.sin(angle) * radius,
    ).add(left);
    return { cam, look };
  };

  // The mill is seen from the bank to the west of it: its front wall with the cogs on the left,
  // the wheel turning over the water on the right. `front` is the way that wall faces.
  const front = { x: -MILL.toLake.z, z: MILL.toLake.x };
  const millPoint = (forward: number, lakeward: number, y: number): Triple => [
    front.x * forward + MILL.toLake.x * lakeward, y, front.z * forward + MILL.toLake.z * lakeward,
  ];

  return {
    // Design: on the painter's knoll, the easel to the right and the mountain it is painting beyond.
    design: around(EASEL, [5.5, 4.6, 18.5], [-4.5, 4.4, 0], [1, 6, 28], [0, 0.5, 0]),
    // Build: in the yard of the half-built cabin.
    build: around(CABIN, [-7, 4.4, 21], [-3.5, 3.4, 0], [0, 6.5, 31], [0, -0.5, 0]),
    // Web apps: the watermill, cogs and wheel both in view.
    apps: around(MILL, millPoint(21, 9.5, 4.4), millPoint(0, -6, 3.8), millPoint(25, 12, 6.5), millPoint(0, 3, 0)),
    // Care: looking up at the lookout tower from down the slope.
    care: around(LOOKOUT, [13, 4, 31], [-7, 10.5, 0], [8, 6, 44], [0, 3.5, 0]),
    // Now: in front of the waterfall, the den behind the water to the right of the words.
    now: around(FALLS, [9, 3.4, 27], [-4.5, 5.6, 0], [0, 7, 40], [0, 1.5, 0]),
    propscribe: board(0),
    brandemic: board(1),
    'merch-hive': board(2),
    'write-name': summit(64),
    'write-email': summit(78),
    'write-message': summit(92),
    'write-sent': summit(106),
    'write-failed': summit(92),
    'plant-flag': summit(118),
  };
}
