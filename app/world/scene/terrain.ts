import * as THREE from 'three';
import { smoothstep } from './progress';

// Named places in the world. Everything else (camera stops, props, trees) is placed
// relative to these, so moving one moves the whole scene around it.
export const HERO = { x: 0, z: 0 };
export const CAMP = { x: -8, z: -100 };
export const LAKE = { x: 18, z: -118, radius: 17 };
export const TERRACE = { x: 0, z: -374, y: 36 };
export const SUMMIT = { x: 0, z: -470, y: 116 };
export const WATER_Y = -1.6;
// The side trips: a knoll for the painter's easel, a level yard for the cabin that is being
// built, a bank on the far side of the lake for the watermill, and a shoulder of the mountain
// for the lookout tower.
export const EASEL = { x: -58, z: -196 };
// `toLake` points from the mill at the middle of the lake. Its wheel hangs out on that side.
export const MILL = { x: LAKE.x + 6.6, z: LAKE.z - 17.9, toLake: { x: -0.349, z: 0.937 } };
export const CABIN = { x: 47, z: -238 };
// The waterfall, at the foot of the cliff under the work terrace, with a den hidden behind the water.
export const FALLS = { x: -17, z: -347 };
/** How far the waterfall's rock is turned from facing straight down the valley, in radians. */
export const FALLS_TURN = 0.12;
export const LOOKOUT = { x: -80, z: -316 };

// The footpath on the ground as [x, z] points, from the hill to the summit.
// Stepping stones are laid along it and trees keep off it.
export const TRAIL: [number, number][] = [
  [17, 30], [30, 4], [24, -38], [8, -74], [5, -97], [-5, -124], [0, -152], [6, -185], [2, -215],
  [-3, -250], [-6, -300], [-2, -340], [0, -357], [15, -366], [26, -388], [34, -412], [30, -436],
  [16, -450], [6, -460], [2, -466],
];

/** The footpath as points 1.2 apart along a smooth curve through TRAIL. */
export const TRAIL_SAMPLES: THREE.Vector3[] = ((): THREE.Vector3[] => {
  const curve = new THREE.CatmullRomCurve3(TRAIL.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal');
  return curve.getSpacedPoints(Math.round(curve.getLength() / 1.2));
})();
// The box the whole path fits in, so points nowhere near it can be ruled out without a search.
const TRAIL_BOX = TRAIL_SAMPLES.reduce(
  (box, p) => ({
    x0: Math.min(box.x0, p.x), x1: Math.max(box.x1, p.x), z0: Math.min(box.z0, p.z), z1: Math.max(box.z1, p.z),
  }),
  { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity },
);

/** How far a point is from the footpath, or `beyond` when it is at least that far away. */
export function trailDistance(x: number, z: number, beyond: number): number {
  if (x < TRAIL_BOX.x0 - beyond || x > TRAIL_BOX.x1 + beyond || z < TRAIL_BOX.z0 - beyond || z > TRAIL_BOX.z1 + beyond) {
    return beyond;
  }
  let best = beyond * beyond;
  for (const p of TRAIL_SAMPLES) {
    const d = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

const MOUNTAIN_RADIUS = 190;
const MOUNTAIN_HEIGHT = 118;

function dist(x: number, z: number, cx: number, cz: number): number {
  return Math.hypot(x - cx, z - cz);
}

function bump(d: number, radius: number): number {
  return Math.exp(-(d * d) / (2 * radius * radius));
}

/** Cheap repeatable noise in 0..1, good enough for colour variation and scatter. */
export function hash(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Gentle rolling ground, the same everywhere. Everything else is added on top of it. */
function rolling(x: number, z: number): number {
  return (
    Math.sin(x * 0.045 + 1.3) * 1.6 +
    Math.sin(z * 0.038) * 1.8 +
    Math.sin((x + z) * 0.11) * 0.5 +
    Math.sin(x * 0.19 - z * 0.13) * 0.3
  );
}

/** How much the mountain adds to the ground at a point `d` units from the summit. */
function mountain(x: number, z: number, d: number): number {
  if (d >= MOUNTAIN_RADIUS) return 0;
  const angle = Math.atan2(z - SUMMIT.z, x - SUMMIT.x);
  // Ridges fade out towards the top, otherwise they turn the summit into a crown of spikes.
  const fade = smoothstep(d / 75);
  const ridges = 1 + fade * (0.13 * Math.sin(angle * 5 + d * 0.03) + 0.06 * Math.sin(angle * 11 - d * 0.07));
  return MOUNTAIN_HEIGHT * Math.pow(1 - d / MOUNTAIN_RADIUS, 1.7) * ridges;
}

const MILL_POOL = { x: MILL.x + MILL.toLake.x * 6.4, z: MILL.z + MILL.toLake.z * 6.4 };

// How high the level ground at each side trip is. Worked out once, from what the ground under its middle adds up to.
const EASEL_Y = rolling(EASEL.x, EASEL.z) + 6.5;
const CABIN_Y = rolling(CABIN.x, CABIN.z) + 0.6;
const LOOKOUT_Y =
  rolling(LOOKOUT.x, LOOKOUT.z) + mountain(LOOKOUT.x, LOOKOUT.z, dist(LOOKOUT.x, LOOKOUT.z, SUMMIT.x, SUMMIT.z)) + 15;
// The floor of the waterfall's den and the ground its pool lies on. A touch below the hill as
// it was, which is about the height of the slope where the pool's front edge comes: set any
// higher, the pool stood on a podium with a bank of bare rock down its front.
const FALLS_Y =
  rolling(FALLS.x, FALLS.z) + mountain(FALLS.x, FALLS.z, dist(FALLS.x, FALLS.z, SUMMIT.x, SUMMIT.z)) - 0.5;
const FALLS_COS = Math.cos(FALLS_TURN);
const FALLS_SIN = Math.sin(FALLS_TURN);
/** How far the top of the waterfall's bluff stands over the pool: just over the lip the water leaves. */
const BLUFF = 17.5;

/**
 * The ground round the waterfall: a bluff for it to fall from, and a cove at its foot for the pool.
 *
 * The work terrace ends in a steep bank of bare rock, and the falls stand where that bank gives
 * out. So the bank is carried on behind them and round to the far side as a bluff, level with
 * the lip, which then runs down into the hillside. The rock model is the face of that bluff. On
 * its own it was a slab stood on a grass slope, and a round hump heaped up behind it did not help.
 * All of it is worked out in the rock's own frame: `across` the face, and `back` into the hill.
 *
 * `mesh` asks for the shape the ground mesh is cut to, which differs under the rock (see below).
 */
function fallsGround(x: number, z: number, h: number, mesh: boolean): number {
  const dx = x - FALLS.x;
  const dz = z - FALLS.z;
  const across = dx * FALLS_COS - dz * FALLS_SIN;
  const back = -(dx * FALLS_SIN + dz * FALLS_COS);
  if (across < -46 || across > 26 || back < -26 || back > 60) return h;

  // 0 behind the pool, 1 out past it where the rock's two arms come forward.
  const flank = smoothstep((Math.abs(across) - 7) / 5);
  // Behind the pool the bluff goes straight up (the model hides that). On the flanks it climbs
  // over a longer run and starts further forward, which is what wraps it round the pool.
  // Under the rock the mesh keeps to the floor for much longer than the ground "really" does.
  // The mesh is coarse: a rise that began right behind the den came out as a slope through
  // the back of it. That used to be dealt with by cutting a hole in the mesh, and the hole
  // showed from the terrace above. Everything else (the words that stand on top of the falls,
  // for one) still gets the true shape, which is up on the bluff from just behind the face.
  const wall = mesh ? 13.5 : 5;
  const climb = smoothstep((back - wall) / 3) * (1 - flank) + smoothstep((back + 7) / 14) * flank;
  // Full height as far as the end of the model's longer arm, then a long ridge down to nothing.
  const reach = across < 0 ? 1 - smoothstep((-across - 18) / 24) : 1;
  // The footpath climbs past one side. Nothing here may lift or drop the ground under it.
  const clear = smoothstep((trailDistance(x, z, 8) - 2.8) / 3.5);
  // Rises a little further towards the terrace behind, so the two shelves meet.
  const top = FALLS_Y + BLUFF + (TERRACE.y - FALLS_Y - BLUFF) * smoothstep((back - 10) / 14);
  h += (Math.max(h, top) - h) * climb * reach * clear;

  // The cove's floor: level under the den and the pool, a wall at each side and at the back,
  // and open at the front, where it runs out into the slope over a long fade.
  // The side walls are sharp beside the den and soften towards the front, where the hill drops
  // away to one side and a sharp edge would be a kerb of bare rock along the pool.
  const side = 3.5 + 7 * smoothstep((-back - 2) / 7);
  const floor = (1 - smoothstep((Math.abs(across) - 8.5) / side)) * (1 - smoothstep((back - (mesh ? wall : 8)) / 3))
    * (1 - smoothstep((-back - 12) / 10));
  return h + (FALLS_Y - h) * floor * clear;
}

/** 1 inside `flat` units of a point, fading to 0 over the next `fade` units. Used to level a patch of ground. */
function patch(x: number, z: number, at: { x: number; z: number }, flat: number, fade: number): number {
  return 1 - smoothstep((dist(x, z, at.x, at.z) - flat) / fade);
}

/**
 * Ground height at any point. This one function is the single source of truth:
 * the terrain mesh, the camera's ground clearance and every prop all ask it.
 */
export function heightAt(x: number, z: number): number {
  return shape(x, z, false);
}

/** How far the highest shoulder of the waterfall's rock stands over the pool, and a little more. */
const CRAG_TOP = 20.6;

/**
 * The height a block of text has to clear to stand at a point. That is the ground, except on top
 * of the waterfall, where the rock model's shoulders stand a good way over the ground they are
 * set in. The work text stands there: rested on the ground alone, its last lines were behind rock.
 */
export function footingAt(x: number, z: number): number {
  const h = heightAt(x, z);
  const dx = x - FALLS.x;
  const dz = z - FALLS.z;
  const across = dx * FALLS_COS - dz * FALLS_SIN;
  const back = -(dx * FALLS_SIN + dz * FALLS_COS);
  // The rock's top, and a few steps behind it: words just behind a shoulder are hidden by it too.
  return Math.abs(across) < 11 && back > -2 && back < 24 ? Math.max(h, FALLS_Y + CRAG_TOP) : h;
}

/** The working behind heightAt(). `mesh` is only for cutting the ground mesh: see fallsGround(). */
function shape(x: number, z: number, mesh: boolean): number {
  let h = rolling(x, z);

  // The hill the name stands on.
  h += 5 * bump(dist(x, z, HERO.x, HERO.z), 26);

  // Flat pitch for the camp, then a basin next to it that fills with water.
  const camp = 1 - smoothstep((dist(x, z, CAMP.x, CAMP.z) - 9) / 12);
  h = h + (1.2 - h) * camp;
  h -= 7 * bump(dist(x, z, LAKE.x, LAKE.z), LAKE.radius * 0.62);

  // The mountain: a cone with a concave profile so it gets steeper near the top,
  // plus ridges running down it so it is not a perfect party hat.
  const d = dist(x, z, SUMMIT.x, SUMMIT.z);
  h += mountain(x, z, d);

  // The mill: a level bank for the house, and a pool cut into the shore beside it so there is
  // water under the wheel. The pool is below the lake's surface, so the lake simply runs into it.
  h = h + (WATER_Y + 0.6 - h) * patch(x, z, MILL, 3.5, 4);
  h = h + (WATER_Y - 1.4 - h) * patch(x, z, MILL_POOL, 3, 3.5);

  // The painter's knoll: a rounded rise with its top levelled off for the easel to stand on.
  h += 6.5 * bump(dist(x, z, EASEL.x, EASEL.z), 15);
  h = h + (EASEL_Y - h) * patch(x, z, EASEL, 5, 7);
  // A level yard for the cabin.
  h = h + (CABIN_Y - h) * patch(x, z, CABIN, 9, 10);
  // The lookout's shoulder: steep enough to lift the tower clear of the tree tops around it.
  h += 15 * bump(dist(x, z, LOOKOUT.x, LOOKOUT.z), 17);
  h = h + (LOOKOUT_Y - h) * patch(x, z, LOOKOUT, 4.5, 6);

  // A flat shelf part way up for the project boards, and a small flat top to stand on.
  const terrace = 1 - smoothstep((dist(x, z, TERRACE.x, TERRACE.z) - 17) / 16);
  h = h + (TERRACE.y - h) * terrace;
  // Wide enough for everything that stands up there. At 7 across, the bell and the telescope
  // were out on the slope, with the downhill side of each hanging in the air.
  const top = 1 - smoothstep((d - 12) / 14);
  h = h + (SUMMIT.y - h) * top;

  // Done last of all. The terrace's shelf reaches as far as the waterfall, and laid over the
  // cove it lifted one side of the floor back up into the den.
  return fallsGround(x, z, h, mesh);
}

const GRASS = new THREE.Color('#74B95C');
const GRASS_DEEP = new THREE.Color('#4E9750');
const FOREST_FLOOR = new THREE.Color('#3E7F4A');
const ROCK = new THREE.Color('#858A92');
const ROCK_DARK = new THREE.Color('#686D76');
const SNOW = new THREE.Color('#F3F7FB');
const SAND = new THREE.Color('#DDCB92');
// The footpath, worn through to bare earth on the grass, scuffed pale on rock and trodden grey on snow.
const PATH_EARTH = new THREE.Color('#B8935F');
const PATH_ROCK = new THREE.Color('#A9A298');
const PATH_SNOW = new THREE.Color('#D3DEE8');
// Faces this close to the path are all earth; the wear fades out over the next few units.
const PATH_CORE = 1.5;
const PATH_FADE = 2.6;

/** Picks a ground colour from height and steepness, with a little per-face variation. */
function groundColour(x: number, y: number, z: number, up: number, out: THREE.Color): void {
  const n = hash(Math.round(x * 3), Math.round(z * 3));
  // 1 on the path, 0 away from it. The ground's faces are about four units across, so this
  // comes out as a ragged strip one or two faces wide, which is the look.
  const worn = 1 - smoothstep((trailDistance(x, z, PATH_CORE + PATH_FADE) - PATH_CORE) / PATH_FADE);
  if (y < WATER_Y + 0.9 && Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.radius * 2.4) {
    // Beach, but only round the lake: other dips in the ground stay grass.
    out.copy(SAND);
  } else if (y > 82 + n * 10 && up > 0.3) {
    out.copy(SNOW).lerp(PATH_SNOW, worn);
  } else if (up < 0.74 || y > 54 + n * 8) {
    out.copy(ROCK).lerp(ROCK_DARK, n).lerp(PATH_ROCK, worn * 0.8);
  } else {
    // Meadow near the start fades into darker forest floor further along the trail.
    const forest = smoothstep((-z - 130) / 60);
    out.copy(GRASS).lerp(GRASS_DEEP, n).lerp(FOREST_FLOOR, forest * 0.75).lerp(PATH_EARTH, worn * 0.9);
  }
  out.multiplyScalar(0.94 + n * 0.12);
}

// The ground mesh's grid: its corners, and how many squares it is cut into each way.
const X0 = -270, X1 = 270, Z0 = 90, Z1 = -690;
const NX = 126, NZ = 182;

/** One corner of the ground's grid. */
function gridPoint(ix: number, iz: number, out: THREE.Vector3): void {
  // Nudge grid points sideways a bit so the triangles do not form obvious rows.
  const jx = ix > 0 && ix < NX ? (hash(ix, iz) - 0.5) * 2.2 : 0;
  const jz = iz > 0 && iz < NZ ? (hash(iz, ix) - 0.5) * 2.2 : 0;
  const x = X0 + ((X1 - X0) * ix) / NX + jx;
  const z = Z0 + ((Z1 - Z0) * iz) / NZ + jz;
  out.set(x, shape(x, z, true), z);
}

const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const edgeA = new THREE.Vector3();
const edgeB = new THREE.Vector3();

/**
 * The height of the ground mesh itself at a point, and which way its face there points.
 * heightAt() is the smooth shape the mesh is cut from: between the mesh's corners the two differ
 * by a hand's width or more, which is enough to bury a flat stone or leave it floating. Anything
 * low and flat that has to lie on the ground asks this instead.
 */
export function surfaceAt(x: number, z: number, normal?: THREE.Vector3): number {
  const cx = Math.floor(((x - X0) / (X1 - X0)) * NX);
  const cz = Math.floor(((z - Z0) / (Z1 - Z0)) * NZ);
  // The sideways nudge can push a point into a square next to the one it would be in on a plain grid.
  for (let iz = Math.max(0, cz - 1); iz <= Math.min(NZ - 1, cz + 1); iz++) {
    for (let ix = Math.max(0, cx - 1); ix <= Math.min(NX - 1, cx + 1); ix++) {
      gridPoint(ix, iz, corners[0]);
      gridPoint(ix + 1, iz, corners[1]);
      gridPoint(ix, iz + 1, corners[2]);
      gridPoint(ix + 1, iz + 1, corners[3]);
      // The same two triangles buildTerrain() makes of each square.
      for (const [a, b, c] of [[corners[0], corners[1], corners[2]], [corners[1], corners[3], corners[2]]]) {
        const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
        const u = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / d;
        const v = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d;
        if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
        if (normal) {
          normal.crossVectors(edgeA.subVectors(b, a), edgeB.subVectors(c, a)).normalize();
          if (normal.y < 0) normal.negate();
        }
        return u * a.y + v * b.y + (1 - u - v) * c.y;
      }
    }
  }
  normal?.set(0, 1, 0);
  return heightAt(x, z);
}

/**
 * Builds the ground as one flat-shaded mesh. Triangles do not share vertices,
 * which is what lets every face have its own colour for the low-poly look.
 */
export function buildTerrain(): THREE.BufferGeometry {
  const positions = new Float32Array(NX * NZ * 18);
  const colours = new Float32Array(NX * NZ * 18);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  const colour = new THREE.Color();
  let o = 0;

  const triangle = (): void => {
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    const up = Math.abs(ab.cross(ac).normalize().y);
    groundColour((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3, up, colour);
    for (const v of [a, b, c]) {
      positions[o] = v.x; positions[o + 1] = v.y; positions[o + 2] = v.z;
      colours[o] = colour.r; colours[o + 1] = colour.g; colours[o + 2] = colour.b;
      o += 3;
    }
  };

  const p00 = new THREE.Vector3(), p10 = new THREE.Vector3(), p01 = new THREE.Vector3(), p11 = new THREE.Vector3();
  for (let iz = 0; iz < NZ; iz++) {
    for (let ix = 0; ix < NX; ix++) {
      gridPoint(ix, iz, p00); gridPoint(ix + 1, iz, p10); gridPoint(ix, iz + 1, p01); gridPoint(ix + 1, iz + 1, p11);
      // Winding order matters: these two orders make the faces point up, not down.
      a.copy(p00); b.copy(p10); c.copy(p01); triangle();
      a.copy(p10); b.copy(p11); c.copy(p01); triangle();
    }
  }

  const geometry = new THREE.BufferGeometry();
  // Only as far as was filled in: the triangles left out under the waterfall leave the end empty.
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  geometry.computeVertexNormals();
  return geometry;
}
