// Things to play with and things that show real facts: the summit bell, the tractor in its field,
// messages in bottles, the tool board and the flower bed at the cabin, guestbook flags, a
// marshmallow at the fire, skimming stones and the cup for finding every secret.
// They live here rather than in createWorld.ts because each one is self-contained: it is built
// once, reacts to a click, and moves a little every frame.

import * as THREE from 'three';
import { QUOTES, FARM, STACK } from '../content';
import type { PropName } from './assets';
import { FIRE } from './places';
import type { Bursts, Hit, Secrets } from './secrets';
import type { SoundName } from './sound';
import { CABIN, hash, heightAt, LAKE, SUMMIT, surfaceAt, WATER_Y } from './terrain';

/** The middle of the ploughed field. createWorld keeps trees off it. */
// In the open meadow the camera flies over between the name and the camp, so it is in the
// middle of the picture for that whole stretch and not off at the edge of it.
export const FIELD = { x: -16, z: -63 };

/** What this module borrows from the scene that owns it. */
export interface Kit {
  scene: THREE.Scene;
  g(name: PropName): THREE.BufferGeometry;
  skin(geometry: THREE.BufferGeometry): THREE.Material | THREE.Material[];
  /** Stands a model on the ground. */
  place(geometry: THREE.BufferGeometry, x: number, z: number, scale: number, turn: number): THREE.Mesh;
  track<T extends { dispose(): void }>(item: T): T;
  secrets: Secrets;
  bursts: Bursts;
  /** True where nothing may stand: in front of the words, or where the camera comes to rest. */
  blocked(x: number, z: number, reach: number): boolean;
  play(name: SoundName, volume?: number): void;
  /** True for visitors who asked for less motion. */
  still: boolean;
  /** GitHub activity for the last 28 days, oldest first. Empty when it could not be fetched. */
  pushes: number[];
  /** Names already on the guestbook, newest first. */
  flags: string[];
  /** True when every secret had already been found on an earlier visit. */
  complete: boolean;
}

export interface Extras {
  /** Sets off whatever was clicked, if it is one of these. Returns words to pop up over it, or null. */
  react(hit: Hit, time: number): string | null;
  /** Throws a stone from the viewer's side of the lake, to bounce on from a point on the water. */
  skim(eye: THREE.Vector3, target: THREE.Vector3, time: number): void;
  /** Stands a new guestbook flag at the summit and says where it went. */
  plant(name: string, time: number): THREE.Vector3;
  /** Brings out the cup at the summit, for finding every secret. */
  award(time: number): void;
  /** Moves everything on a frame. True when something that throws a shadow has moved. */
  update(dt: number, time: number): boolean;
}

// Ids for things that can be clicked but are not counted as secrets.
const GUEST = 'guest';
const TROPHY = 'trophy';

// Seconds the tractor takes to drive once round its field.
const LAP = 15;
// A stone's skips: how far each one carries, how high it gets and how long it takes.
const SKIPS = [
  { reach: 4.2, height: 1.1, time: 0.44 },
  { reach: 3.1, height: 0.7, time: 0.36 },
  { reach: 2.2, height: 0.45, time: 0.28 },
  { reach: 1.5, height: 0.25, time: 0.22 },
];
const FLY_IN = 0.34;
const RING_LIFE = 1.3;
const PENNANTS = ['#F2553D', '#FFD84D', '#4DA3FF', '#7BE0A2', '#F47FA4', '#FFFFFF', '#FF9A5C', '#B79CFF'];
const PETALS = ['#F47FA4', '#FFD84D', '#FFFFFF', '#B79CFF'];

/** Grows past its full size and settles back, for things that pop up. */
const pop = (t: number): number => {
  const u = Math.min(Math.max(t, 0), 1) - 1;
  return 1 + 2.7 * u * u * u + 1.7 * u * u;
};

export function createExtras(kit: Kit): Extras {
  const { scene, g, skin, place, track, secrets, bursts } = kit;
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const colour = new THREE.Color();
  const UP = new THREE.Vector3(0, 1, 0);
  const lit = (hex: string): THREE.MeshLambertMaterial =>
    track(new THREE.MeshLambertMaterial({ color: hex, flatShading: true }));
  const over = (thing: THREE.Object3D, lift: number) => (out: THREE.Vector3): THREE.Vector3 => {
    thing.getWorldPosition(out);
    out.y += lift;
    return out;
  };
  // Parked far underground: how a thing that is not there to be clicked says so.
  const nowhere = (out: THREE.Vector3): THREE.Vector3 => out.set(0, -1e5, 0);

  // --- the summit bell -------------------------------------------------------
  // On the far side of the top, clear of where the words stand, and turned to the camera. Well in
  // from the edge: the drawn ground is cut from coarse squares, so near the rim of the flat top it
  // already falls away, and further out the frame's two outer posts stood in the air.
  const bellFrame = place(g('bell'), SUMMIT.x + 9, SUMMIT.z - 3, 1.35, 0.62);
  // Rested on the drawn ground under its lowest post, not on the smooth shape the ground is cut from.
  bellFrame.position.y = Math.min(
    ...[[-1.2, -0.4], [-1.2, 0.4], [1.2, -0.4], [1.2, 0.4]].map(([x, z]) => {
      const post = new THREE.Vector3(x, 0, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.62).multiplyScalar(1.35);
      return surfaceAt(bellFrame.position.x + post.x, bellFrame.position.z + post.z);
    }),
  );
  const bell = new THREE.Mesh(g('bell_swing'), skin(g('bell_swing')));
  // The model hangs the bell from the irons under the beam, 2.42 up the frame.
  bell.position.set(0, 2.42, 0);
  bell.castShadow = true;
  bellFrame.add(bell);
  let bellAt = -100;
  secrets.add('home-bell', 2.2, over(bellFrame, 2.4));

  // --- the tractor and its field ---------------------------------------------
  // Furrows: strips of turned earth laid over the grass, following the lie of the ground.
  const ROWS = 9;
  const ROW_GAP = 1.5;
  const LENGTH = 24;
  const earth: number[] = [];
  const shades: number[] = [];
  for (let row = 0; row < ROWS; row++) {
    const z = FIELD.z + (row - (ROWS - 1) / 2) * ROW_GAP;
    for (let i = 0; i < 12; i++) {
      const x0 = FIELD.x - LENGTH / 2 + (i / 12) * LENGTH;
      const x1 = x0 + LENGTH / 12;
      // The height of the ground mesh itself, not of the smooth shape it is cut from: the two
      // differ by enough to bury a strip this thin or leave it hanging in the air.
      const corner = (x: number, dz: number): number[] => [x, surfaceAt(x, z + dz) + 0.07, z + dz];
      const [a, b, c, d] = [corner(x0, -0.5), corner(x0, 0.5), corner(x1, 0.5), corner(x1, -0.5)];
      earth.push(...a, ...b, ...c, ...a, ...c, ...d);
      colour.set(hash(row * 7 + i, 201) > 0.5 ? '#7A5433' : '#6B4A2F');
      for (let v = 0; v < 6; v++) shades.push(colour.r, colour.g, colour.b);
    }
  }
  const furrowGeometry = track(new THREE.BufferGeometry());
  furrowGeometry.setAttribute('position', new THREE.Float32BufferAttribute(earth, 3));
  furrowGeometry.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3));
  furrowGeometry.computeVertexNormals();
  const furrows = new THREE.Mesh(
    furrowGeometry,
    // Drawn a hair in front of the grass it lies on, so the two do not flicker through each other.
    track(new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })),
  );
  furrows.receiveShadow = true;
  scene.add(furrows);

  // Where the tractor is `share` of the way round its lap: an oval just inside the field's edge.
  const onLap = (share: number, out: THREE.Vector3): THREE.Vector3 => {
    const a = share * Math.PI * 2 - Math.PI / 2;
    out.set(FIELD.x + Math.cos(a) * (LENGTH / 2 - 2), 0, FIELD.z + Math.sin(a) * (((ROWS - 1) * ROW_GAP) / 2 - 0.5));
    out.y = heightAt(out.x, out.z);
    return out;
  };
  const tractor = place(g('tractor'), FIELD.x, FIELD.z, 1.3, 0);
  const tractorNext = new THREE.Vector3();
  // The model faces +z, so this turns it to face the way it is going.
  const parkTractor = (share: number): void => {
    onLap(share, tractor.position);
    onLap(share + 0.004, tractorNext);
    tractor.rotation.y = Math.atan2(tractorNext.x - tractor.position.x, tractorNext.z - tractor.position.z);
  };
  parkTractor(0);
  let tractorAt = -100;
  secrets.add('home-tractor', 2.6, over(tractor, 1.5));
  [[-13.5, 8.5, 0.4], [-11, 9.6, 1.9], [13, -8.5, 0.2], [14.5, 7.5, 2.6]].forEach(([dx, dz, turn]) => {
    place(g('haybale'), FIELD.x + dx, FIELD.z + dz, 1.25, turn);
  });

  // --- messages in bottles ---------------------------------------------------
  const bottles = QUOTES.map((_, i) => {
    const mesh = new THREE.Mesh(g('bottle'), skin(g('bottle')));
    mesh.scale.setScalar(1.5);
    scene.add(mesh);
    let radius = 12.5 - i * 1.6;
    const angle = 0.9 + i * 2.05;
    // Pulled in towards the middle until it is over water deep enough to float in.
    while (radius > 3 && heightAt(LAKE.x + Math.cos(angle) * radius, LAKE.z + Math.sin(angle) * radius) > WATER_Y - 0.5) radius -= 0.8;
    secrets.add('home-bottle', 1.3, over(mesh, 0.3), i);
    return { mesh, radius, angle, phase: i * 2.1 };
  });

  // --- the cabin yard: tools and a flower bed --------------------------------
  // Beside the chopping block, turned to face where the camera stands for the cabin.
  const tools = place(g('toolboard'), CABIN.x + 4, CABIN.z + 4, 0.82, -0.6);
  let toolsAt = -100;
  secrets.add('home-tools', 3, over(tools, 2.4));

  // One flower for each of the last 28 days, four weeks deep and seven days across. The busier
  // the day on GitHub, the taller the flower. A quiet day is a bud.
  // On the grass out in front of the door, in the open foreground of the cabin's view.
  const BED = { x: CABIN.x - 3.6, z: CABIN.z + 8.2, turn: 0.2 };
  const days = kit.pushes.length === 28 ? kit.pushes : Array.from({ length: 28 }, (_, i) => Math.round(hash(i, 77) * 6));
  // Logarithmic, because one huge day would otherwise leave every other flower flat on the soil.
  const most = Math.log1p(Math.max(...days, 4));
  const bed = new THREE.Group();
  bed.position.set(BED.x, heightAt(BED.x, BED.z), BED.z);
  bed.rotation.y = BED.turn;
  scene.add(bed);
  // Far deeper than the bit that shows: the yard slopes, and a thin slab of soil would hang
  // clear of the grass at its downhill corner.
  const soil = new THREE.Mesh(track(new THREE.BoxGeometry(6.2, 1.4, 3.8)), lit('#6B4A2F'));
  soil.position.y = -0.45;
  soil.receiveShadow = true;
  bed.add(soil);
  const stems = new THREE.InstancedMesh(track(new THREE.CylinderGeometry(0.035, 0.045, 1, 5).translate(0, 0.5, 0)), lit('#3F9E4F'), 28);
  const heads = new THREE.InstancedMesh(track(new THREE.IcosahedronGeometry(0.2, 0)), lit('#FFFFFF'), 28);
  days.forEach((count, i) => {
    const tall = count > 0 ? 0.45 + (Math.log1p(count) / most) * 1.25 : 0.22;
    position.set((i % 7 - 3) * 0.8 + (hash(i, 78) - 0.5) * 0.2, 0.25, (Math.floor(i / 7) - 1.5) * 0.8 + (hash(i, 79) - 0.5) * 0.2);
    stems.setMatrixAt(i, matrix.compose(position, quaternion.identity(), scale.set(1, tall, 1)));
    position.y += tall;
    const size = count > 0 ? 0.8 + (Math.log1p(count) / most) * 0.6 : 0.45;
    heads.setMatrixAt(i, matrix.compose(position, quaternion.setFromAxisAngle(UP, i), scale.set(size, size * 0.7, size)));
    heads.setColorAt(i, colour.set(count > 0 ? PETALS[(i * 3 + Math.floor(i / 7)) % PETALS.length] : '#7BC96A'));
  });
  stems.castShadow = true;
  heads.castShadow = true;
  bed.add(stems, heads);
  let bedAt = -100;
  secrets.add('home-flowers', 2.8, over(bed, 0.9));

  // --- guestbook flags at the summit -----------------------------------------
  // Places for flags: an arc round the front of the summit, skipping any that would stand in
  // front of the words there.
  const slots: THREE.Vector3[] = [];
  for (let i = 0; i < 20 && slots.length < 14; i++) {
    const angle = THREE.MathUtils.degToRad(22 + i * 7.2);
    const radius = 13.5 + (i % 2) * 2.4;
    const x = SUMMIT.x + Math.cos(angle) * radius;
    const z = SUMMIT.z + Math.sin(angle) * radius;
    // Nor where something else already stands on the top: the telescope, the snowman, the cup.
    const taken = [[12, 4], [8, 7], [4.2, 5.2]].some(([dx, dz]) => Math.hypot(x - SUMMIT.x - dx, z - SUMMIT.z - dz) < 2.4);
    // On the drawn ground: this far out the smooth shape is above it, and a pole would hang in the air.
    if (!taken && !kit.blocked(x, z, 1)) slots.push(new THREE.Vector3(x, surfaceAt(x, z), z));
  }
  const guests: { name: string; slot: number; born: number }[] = [];
  const flagShape = new THREE.Shape();
  flagShape.moveTo(0, 2.25);
  flagShape.lineTo(0, 1.65);
  flagShape.lineTo(1.05, 1.95);
  const poles = new THREE.InstancedMesh(track(new THREE.CylinderGeometry(0.04, 0.05, 2.3, 5).translate(0, 1.15, 0)), lit('#8A6238'), Math.max(slots.length, 1));
  const pennants = new THREE.InstancedMesh(
    track(new THREE.ShapeGeometry(flagShape)),
    track(new THREE.MeshLambertMaterial({ color: '#ffffff', side: THREE.DoubleSide })),
    Math.max(slots.length, 1),
  );
  poles.castShadow = true;
  // Bounding spheres are worked out once, from the first matrices. These move, so skip the test.
  poles.frustumCulled = false;
  pennants.frustumCulled = false;
  scene.add(poles, pennants);
  const pennantColour = (name: string): string => {
    let sum = 0;
    for (const letter of name) sum += letter.codePointAt(0) ?? 0;
    return PENNANTS[sum % PENNANTS.length];
  };
  const addGuest = (name: string, born: number): THREE.Vector3 => {
    if (!slots.length) return position.set(SUMMIT.x, SUMMIT.y, SUMMIT.z);
    // Full up: the newest flag takes over from the oldest.
    const slot = guests.length < slots.length ? guests.length : guests.shift()?.slot ?? 0;
    guests.push({ name, slot, born });
    pennants.setColorAt(slot, colour.set(pennantColour(name)));
    if (pennants.instanceColor) pennants.instanceColor.needsUpdate = true;
    return slots[slot];
  };
  // Oldest first, so that the newest are the last to be replaced.
  [...kit.flags].reverse().slice(-slots.length).forEach((name) => addGuest(name, -100));
  slots.forEach((slot, i) => {
    secrets.add(GUEST, 1.3, (out) => (guests.some((guest) => guest.slot === i) ? out.set(slot.x, slot.y + 1.7, slot.z) : nowhere(out)), i);
  });

  // --- a marshmallow at the fire ---------------------------------------------
  const fireY = heightAt(FIRE.x, FIRE.z);
  const stick = new THREE.Group();
  stick.position.set(FIRE.x + 2.3, fireY + 0.05, FIRE.z + 1.1);
  // Turned so that tipping it over (about its own z axis) lowers the far end into the flames.
  stick.rotation.y = Math.atan2(FIRE.z - stick.position.z, -(FIRE.x - stick.position.x));
  const twig = new THREE.Mesh(track(new THREE.CylinderGeometry(0.025, 0.04, 2.5, 5).translate(0, 1.25, 0)), lit('#7A5433'));
  const mallowSkin = lit('#FFF8EC');
  const mallow = new THREE.Mesh(track(new THREE.CylinderGeometry(0.15, 0.15, 0.3, 8)), mallowSkin);
  mallow.position.y = 2.42;
  twig.castShadow = true;
  mallow.castShadow = true;
  stick.add(twig, mallow);
  scene.add(stick);
  let mallowAt = -100;
  let burnt = false;
  secrets.add('home-marshmallow', 0.9, over(mallow, 0));

  // --- skimming stones ---------------------------------------------------------
  const stone = new THREE.Mesh(track(new THREE.IcosahedronGeometry(0.17, 0).scale(1, 0.45, 1)), lit('#8C9097'));
  stone.visible = false;
  scene.add(stone);
  const stoneFrom = new THREE.Vector3();
  const stoneWay = new THREE.Vector3();
  let stoneAt = -100;
  // How many times the stone in flight has touched the water so far.
  let touches = 0;
  const ringGeometry = track(new THREE.RingGeometry(0.82, 1, 24).rotateX(-Math.PI / 2));
  const rings = Array.from({ length: 6 }, () => {
    const mesh = new THREE.Mesh(
      ringGeometry,
      track(new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0, depthWrite: false })),
    );
    mesh.visible = false;
    scene.add(mesh);
    return { mesh, born: -100 };
  });
  let nextRing = 0;
  const ripple = (x: number, z: number, time: number): void => {
    const ring = rings[nextRing++ % rings.length];
    ring.mesh.position.set(x, WATER_Y + 0.05, z);
    ring.born = time;
  };
  const wet = (x: number, z: number): boolean =>
    Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.radius && heightAt(x, z) < WATER_Y - 0.2;

  // --- the cup -----------------------------------------------------------------
  const cup = place(g('trophy'), SUMMIT.x + 4.2, SUMMIT.z + 5.2, kit.complete ? 1.6 : 0.001, 0.4);
  cup.visible = kit.complete;
  let cupAt = -100;
  secrets.add(TROPHY, 1.8, (out) => (cup.visible ? over(cup, 1.4)(out) : nowhere(out)));

  return {
    react(hit, time): string | null {
      const lively = !kit.still;
      switch (hit.id) {
        case 'home-bell':
          bellAt = time;
          return null;
        case 'home-tractor':
          // Already out on a lap: it just honks again.
          if (time - tractorAt > LAP) tractorAt = time;
          return FARM;
        case 'home-bottle': {
          const quote = QUOTES[hit.index];
          bottles[hit.index].phase = time;
          if (lively) bursts.sparks(hit.point, ['#BFE6FF', '#FFFFFF'], 12, 3);
          return `“${quote.text}” ${quote.by}`;
        }
        case 'home-tools':
          toolsAt = time;
          return STACK;
        case 'home-flowers': {
          bedAt = time;
          if (lively) bursts.sparks(hit.point, PETALS, 18, 3.5);
          const total = kit.pushes.reduce((sum, count) => sum + count, 0);
          return kit.pushes.length ? `${total} contributions on github in the last four weeks. one flower a day.` : 'one flower for every day of the last four weeks.';
        }
        case 'home-marshmallow': {
          const age = time - mallowAt;
          // Held out golden and poked again: back in it goes, for too long.
          if (age > 3.1 && age < 6 && !burnt) {
            burnt = true;
            if (lively) bursts.sparks(hit.point, ['#FF9A3C', '#4A3526'], 14, 3);
            return 'burnt it.';
          }
          if (age > 7) {
            mallowAt = time;
            burnt = false;
          }
          return null;
        }
        case GUEST: {
          const guest = guests.find((one) => one.slot === hit.index);
          kit.play('tick');
          return guest ? `${guest.name} was here` : null;
        }
        case TROPHY:
          cupAt = time;
          kit.play('all', 0.6);
          if (lively) bursts.sparks(hit.point, ['#FFD84D', '#FFF1B8', '#FFFFFF'], 30, 5);
          return 'that’s every secret on the trail. nice one.';
        default:
          return null;
      }
    },

    skim(eye, target, time): void {
      stoneWay.set(target.x - eye.x, 0, target.z - eye.z).normalize();
      // Thrown from a little way back towards the viewer, to come down where they clicked.
      stoneFrom.copy(target).addScaledVector(stoneWay, -5.5);
      stoneAt = time;
      touches = 0;
    },

    plant(name, time): THREE.Vector3 {
      const at = addGuest(name, time);
      if (!kit.still) bursts.sparks(position.copy(at).setY(at.y + 2), [pennantColour(name), '#FFFFFF'], 26, 5);
      return position.copy(at).setY(at.y + 1.9);
    },

    award(time): void {
      cupAt = time;
      cup.visible = true;
      if (!kit.still) bursts.sparks(over(cup, 2)(position), ['#FFD84D', '#FFF1B8', '#FFFFFF'], 50, 7);
    },

    update(dt, time): boolean {
      let moved = false;
      const still = kit.still;

      // The bell swings wide and dies away, about the axis its beam runs along.
      const rung = time - bellAt;
      if (rung < 9) {
        bell.rotation.x = still ? 0 : Math.sin(rung * 5.4) * 0.6 * Math.exp(-rung * 0.55);
        moved = true;
      }

      // The tractor sits with its engine running until it is clicked, then drives one lap.
      const lap = (time - tractorAt) / LAP;
      if (lap < 1 && !still) {
        // Eased at both ends: it pulls away and draws up rather than starting at full speed.
        parkTractor(lap * lap * (3 - 2 * lap));
        moved = true;
      }
      if (!still) tractor.position.y = heightAt(tractor.position.x, tractor.position.z) + Math.sin(time * 34) * 0.012;

      bottles.forEach((bottle) => {
        const sway = still ? 0 : Math.sin(time * 0.11 + bottle.angle) * 0.12;
        const a = bottle.angle + sway;
        // Lifted out of the water for a moment when it is picked up to be read.
        const lifted = Math.max(0, 1 - (time - bottle.phase) / 1.2);
        bottle.mesh.position.set(
          LAKE.x + Math.cos(a) * bottle.radius,
          WATER_Y + (still ? 0 : Math.sin(time * 1.3 + bottle.angle * 5) * 0.07) + Math.sin(lifted * Math.PI) * 0.9,
          LAKE.z + Math.sin(a) * bottle.radius,
        );
        bottle.mesh.rotation.set(0, bottle.angle * 3 + sway * 3, still ? 0 : Math.sin(time * 1.1 + bottle.angle * 3) * 0.1);
      });

      // The board rattles when its tools are asked about, and the bed gives a shiver.
      const rattle = Math.max(0, 1 - (time - toolsAt) / 0.9);
      tools.rotation.z = still ? 0 : Math.sin(time * 30) * 0.03 * rattle;
      const shiver = Math.max(0, 1 - (time - bedAt) / 1.2);
      bed.scale.set(1, 1 + (still ? 0 : Math.sin(time * 16) * 0.08 * shiver), 1);
      if (rattle > 0 || shiver > 0) moved = true;

      // Flags: each pops up when planted and then flaps from side to side in the wind.
      guests.forEach((guest) => {
        const slot = slots[guest.slot];
        const grown = still ? 1 : pop((time - guest.born) / 0.6);
        scale.setScalar(grown);
        poles.setMatrixAt(guest.slot, matrix.compose(slot, quaternion.identity(), scale));
        quaternion.setFromAxisAngle(UP, 0.4 + guest.slot + (still ? 0 : Math.sin(time * 2.4 + guest.slot * 1.7) * 0.4));
        pennants.setMatrixAt(guest.slot, matrix.compose(slot, quaternion, scale));
        if (time - guest.born < 0.7) moved = true;
      });
      // Slots nobody has taken yet are shrunk to nothing.
      slots.forEach((slot, i) => {
        if (guests.some((guest) => guest.slot === i)) return;
        matrix.compose(slot, quaternion.identity(), scale.setScalar(0));
        poles.setMatrixAt(i, matrix);
        pennants.setMatrixAt(i, matrix);
      });
      poles.instanceMatrix.needsUpdate = true;
      pennants.instanceMatrix.needsUpdate = true;

      // The marshmallow: down into the flames, toasted golden, held out to cool, eaten, and a new one.
      const age = time - mallowAt;
      const dipped = age < 3.1 ? Math.min(1, age / 0.5) * (1 - Math.max(0, (age - 2.6) / 0.5)) : 0;
      stick.rotation.z = 0.45 + dipped * 0.72 + (still ? 0 : Math.sin(time * 1.7) * 0.015);
      const golden = age < 6.4 ? Math.min(1, Math.max(0, (age - 0.5) / 2.1)) : 0;
      mallowSkin.color.set('#FFF8EC').lerp(colour.set(burnt && age < 6.4 ? '#3A2A20' : '#D9A066'), golden);
      // Gone in a bite, then a fresh one grows on the end of the stick.
      mallow.scale.setScalar(age > 6 && age < 7 ? Math.abs(age - 6.4) / 0.6 + 0.001 : 1);
      if (age < 7) moved = true;

      // The stone: in from the viewer's side, then a row of shorter and shorter skips.
      let flight = time - stoneAt - FLY_IN;
      stone.visible = false;
      if (time - stoneAt < FLY_IN) {
        const t = (time - stoneAt) / FLY_IN;
        stone.position.copy(stoneFrom).addScaledVector(stoneWay, t * 5.5).setY(WATER_Y + 1.5 * (1 - t * t));
        stone.visible = true;
      } else {
        let start = 5.5;
        for (let i = 0; i < SKIPS.length; i++) {
          // The moment it comes down at the start of this skip.
          if (touches === i) {
            position.copy(stoneFrom).addScaledVector(stoneWay, start);
            // Landed on the bank, or out of the lake: it stops there.
            if (!wet(position.x, position.z)) {
              touches = SKIPS.length + 1;
              break;
            }
            ripple(position.x, position.z, time);
            kit.play('skip', 1 - i * 0.18);
            touches += 1;
          }
          const skip = SKIPS[i];
          if (flight < skip.time) {
            const t = flight / skip.time;
            stone.position.copy(stoneFrom).addScaledVector(stoneWay, start + t * skip.reach).setY(WATER_Y + Math.sin(t * Math.PI) * skip.height);
            stone.visible = true;
            break;
          }
          flight -= skip.time;
          start += skip.reach;
          // After the last skip it goes under.
          if (i === SKIPS.length - 1 && touches === SKIPS.length) {
            position.copy(stoneFrom).addScaledVector(stoneWay, start);
            if (wet(position.x, position.z)) ripple(position.x, position.z, time);
            kit.play('splash', 0.35);
            touches += 1;
          }
        }
      }
      if (stone.visible) stone.rotation.y = time * 14;
      rings.forEach((ring) => {
        const old = (time - ring.born) / RING_LIFE;
        ring.mesh.visible = old < 1;
        if (!ring.mesh.visible) return;
        ring.mesh.scale.setScalar(0.3 + old * 1.9);
        (ring.mesh.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - old);
      });

      // The cup pops up when it is won, and hops when it is clicked after that.
      if (cup.visible && time - cupAt < 0.8) {
        cup.scale.setScalar(1.6 * (still ? 1 : pop((time - cupAt) / 0.7)));
        moved = true;
      }

      return moved;
    },
  };
}
