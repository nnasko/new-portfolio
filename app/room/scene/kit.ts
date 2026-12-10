import * as THREE from 'three';

// Small helpers both rooms use for the parts that are made in code rather than modelled in
// Blender: flat slabs, glowing panes, puffs of steam, and springs for things that wobble.

const colour = new THREE.Color();

/**
 * Gives a geometry made in code one flat colour. The models bring their colours with them as a
 * value on every corner, and the shared material reads those, so anything else drawn with it
 * needs the same.
 */
export function tinted<T extends THREE.BufferGeometry>(geometry: T, hex: string): T {
  colour.set(hex);
  const count = geometry.getAttribute('position').count;
  const values = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) colour.toArray(values, i * 3);
  geometry.setAttribute('color', new THREE.BufferAttribute(values, 3));
  return geometry;
}

/** A box with one flat colour, sized and placed in one go. `y` is the height of its middle. */
export function slab(
  solid: THREE.Material,
  size: [number, number, number],
  at: [number, number, number],
  hex: string,
): THREE.Mesh {
  const mesh = new THREE.Mesh(tinted(new THREE.BoxGeometry(...size), hex), solid);
  mesh.position.set(...at);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** A material that shines with its own light, for screens, bulbs and signs. It takes no shadow and no shading. */
export function glowing(hex: string): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({ color: hex, toneMapped: false });
}

/** A value on a spring: it chases a target, overshoots a little and settles. */
export interface Spring {
  value: number;
  speed: number;
}

export function spring(value = 0): Spring {
  return { value, speed: 0 };
}

/** Moves a spring on by one frame. Long frames are cut short, or the spring would fly apart. */
export function pull(item: Spring, target: number, stiffness: number, damping: number, dt: number): void {
  const step = Math.min(dt, 1 / 30);
  item.speed += ((target - item.value) * stiffness - item.speed * damping) * step;
  item.value += item.speed * step;
}

const matrix = new THREE.Matrix4();
const position = new THREE.Vector3();
const quaternion = new THREE.Quaternion();
const scale = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

export interface Puffs {
  mesh: THREE.InstancedMesh;
  /** Sends up a burst from a spot. */
  burst(at: THREE.Vector3, count?: number): void;
  update(dt: number): void;
}

/**
 * Soft little puffs that rise, swell and shrink away: steam off a mug, a sneeze of dust.
 * `steady` is a spot that always steams gently, if there is one.
 */
export function createPuffs(hex: string, size: number, steady?: THREE.Vector3): Puffs {
  const COUNT = 18;
  const mesh = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(size, 0),
    new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0.5, depthWrite: false }),
    COUNT,
  );
  mesh.frustumCulled = false;
  // life runs 0 to 1. A puff at 1 or more is resting, out of sight.
  const puffs = Array.from({ length: COUNT }, (_, i) => ({ at: new THREE.Vector3(), life: 1, seed: i * 1.7 }));
  let next = 0;
  let drip = 0;
  const start = (at: THREE.Vector3): void => {
    const puff = puffs[next++ % COUNT];
    puff.at.copy(at);
    puff.life = 0;
  };
  return {
    mesh,
    burst(at, count = 6) {
      for (let i = 0; i < count; i++) {
        start(at);
        // Staggered, so a burst is a little stream and not one fat blob.
        puffs[(next - 1) % COUNT].life = -i * 0.12;
      }
    },
    update(dt) {
      if (steady) {
        drip += dt;
        if (drip > 0.7) {
          drip = 0;
          start(steady);
        }
      }
      puffs.forEach((puff, i) => {
        puff.life += dt * 0.55;
        const life = Math.min(1, Math.max(0, puff.life));
        position.set(
          puff.at.x + Math.sin(puff.seed + life * 5) * size * 0.8,
          puff.at.y + life * size * 9,
          puff.at.z + Math.cos(puff.seed * 1.3 + life * 4) * size * 0.8,
        );
        quaternion.setFromAxisAngle(UP, puff.seed + life * 2);
        scale.setScalar(puff.life < 0 || puff.life >= 1 ? 0 : Math.sin(life * Math.PI) * (0.6 + life));
        mesh.setMatrixAt(i, matrix.compose(position, quaternion, scale));
      });
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

/** A ball nobody sees, to click on: small things get one so they are not fiddly to hit. */
export function hitBall(radius: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 8, 6));
  // Hidden things are skipped when drawing, but a ray aimed at them by hand still finds them.
  mesh.visible = false;
  return mesh;
}

/** Scales a model so it is `height` tall, whatever size it was made at, and returns that scale. */
export function fitHeight(mesh: THREE.Mesh, height: number): number {
  mesh.geometry.computeBoundingBox();
  const box = mesh.geometry.boundingBox;
  const scale = box ? height / Math.max(0.001, box.max.y - box.min.y) : 1;
  mesh.scale.setScalar(scale);
  return scale;
}

/**
 * A picture painted in code, for a screen. `paint` is handed a canvas 320 by 180 to draw on.
 * No words are ever drawn this way: every word on these pages is real 3D text.
 */
export function painted(paint: (ctx: CanvasRenderingContext2D, width: number, height: number) => void): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 180;
  const ctx = canvas.getContext('2d');
  if (ctx) paint(ctx, canvas.width, canvas.height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** Rows of coloured dashes, indented here and there: what code looks like from across a room. */
export function paintCode(ctx: CanvasRenderingContext2D, width: number, height: number, seed: number): void {
  ctx.fillStyle = '#0f1512';
  ctx.fillRect(0, 0, width, height);
  const colours = ['#1e9e5a', '#f4f1e8', '#8fb8a2', '#e2b23c', '#6c8ca8'];
  // A small repeatable generator, so the same seed always paints the same screen.
  let state = seed * 9301 + 49297;
  const next = (): number => {
    state = (state * 9301 + 49297) % 233280;
    return state / 233280;
  };
  for (let row = 0; row < 13; row++) {
    let x = 14 + Math.floor(next() * 3) * 14;
    const words = 1 + Math.floor(next() * 4);
    for (let word = 0; word < words; word++) {
      const length = 14 + next() * 46;
      ctx.fillStyle = colours[Math.floor(next() * colours.length)];
      ctx.fillRect(x, 12 + row * 12.5, length, 5);
      x += length + 7;
    }
  }
}

/** The home page's mountain under a low sun, for a screen saver. */
export function paintMountain(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#232a55');
  sky.addColorStop(0.7, '#b0586a');
  sky.addColorStop(1, '#f0a060');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#ffe2a8';
  ctx.beginPath();
  ctx.arc(width * 0.7, height * 0.5, 20, 0, Math.PI * 2);
  ctx.fill();
  const peak = (points: [number, number][], colour: string): void => {
    ctx.fillStyle = colour;
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x * width, y * height) : ctx.moveTo(x * width, y * height)));
    ctx.fill();
  };
  peak([[0.05, 1], [0.42, 0.2], [0.8, 1]], '#3b3a63');
  peak([[0.42, 0.2], [0.33, 0.4], [0.4, 0.36], [0.45, 0.44], [0.52, 0.4]], '#f4f1e8');
  peak([[0.5, 1], [0.78, 0.5], [1.05, 1]], '#2a2a4a');
  peak([[0, 1], [0, 0.82], [0.3, 0.7], [0.6, 0.86], [1, 0.74], [1, 1]], '#14231c');
}

/** The studio's mark: the K and its green full stop on ink. */
export function paintMark(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.fillStyle = '#0f0f0f';
  ctx.fillRect(0, 0, width, height);
  const size = height * 0.5;
  const left = width / 2 - size * 0.55;
  const foot = height * 0.75;
  ctx.fillStyle = '#f4f1e8';
  ctx.beginPath();
  K_OUTLINE.forEach(([x, y], i) => (i ? ctx.lineTo(left + x * size, foot - y * size) : ctx.moveTo(left + x * size, foot - y * size)));
  ctx.fill();
  ctx.fillStyle = '#1e9e5a';
  ctx.beginPath();
  ctx.arc(left + K_DOT[0] * size, foot - K_DOT[1] * size, K_DOT[2] * size, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * The outline of Kyurkchiev Group's K: a bold capital one unit tall, standing on y = 0. The same
 * numbers are in scripts/blender/build_room_models.py, which puts the mark on the models.
 */
export const K_OUTLINE: [number, number][] = [
  [0, 0], [0.22, 0], [0.22, 0.33], [0.3, 0.42], [0.55, 0], [0.82, 0],
  [0.46, 0.58], [0.8, 1], [0.54, 1], [0.22, 0.6], [0.22, 1], [0, 1],
];
/** Its full stop: where the middle of the disc is, and its radius. */
export const K_DOT: [number, number, number] = [1.01, 0.11, 0.11];

export interface Timeline {
  /**
   * Runs `step` every frame for `seconds`, handing it how far through it is, 0 to 1. For visitors
   * who asked for less motion it is called once, with 1: the thing ends up where it would have,
   * without the journey.
   */
  play(seconds: number, step: (t: number) => void, done?: () => void): void;
  update(dt: number): void;
}

export function createTimeline(still: boolean): Timeline {
  let running: { age: number; seconds: number; step(t: number): void; done?: () => void }[] = [];
  return {
    play(seconds, step, done) {
      if (still) {
        step(1);
        done?.();
        return;
      }
      running.push({ age: 0, seconds, step, done });
    },
    update(dt) {
      // A step may start another, so the list is swapped out before it is walked.
      const now = running;
      running = [];
      now.forEach((item) => {
        item.age += dt;
        const t = Math.min(1, item.age / item.seconds);
        item.step(t);
        if (t < 1) running.push(item);
        else item.done?.();
      });
    },
  };
}

/** 0 to 1 and back to 0 over the length of an animation, as a smooth hump. */
export const hump = (t: number): number => Math.sin(Math.PI * t);
/** Starts quickly and settles gently. */
export const easeOut = (t: number): number => 1 - (1 - t) ** 3;

export interface Sparkle {
  points: THREE.Points;
  /** 0 hides the stars, 1 shows them fully. */
  show(amount: number): void;
  update(time: number): void;
}

/**
 * Glow-in-the-dark stars stuck to a wall: only seen once the lights are off. `spots` are where
 * they are, as x, y, z one after another.
 */
export function createSparkle(spots: number[], size: number): Sparkle {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(spots, 3));
  const material = new THREE.PointsMaterial({
    color: '#C8FFD8', size, sizeAttenuation: true, transparent: true, opacity: 0, depthWrite: false,
    blending: THREE.AdditiveBlending, toneMapped: false,
  });
  const points = new THREE.Points(geometry, material);
  points.visible = false;
  let shown = 0;
  return {
    points,
    show(amount) {
      shown = amount;
      points.visible = amount > 0.01;
    },
    update(time) {
      // A slow shimmer, so they feel like they are glowing and not painted on.
      material.opacity = shown * (0.8 + Math.sin(time * 1.7) * 0.12);
    },
  };
}

export interface SnowGlobe {
  /** What to click on. */
  hit: THREE.Mesh;
  /** Throws the snow up to settle again. */
  shake(): void;
  update(dt: number): void;
}

/**
 * Puts the glass and the snow on a snow globe model: the stand and the little mountain are the
 * model, the rest is made here. Sizes are in the model's own units, so it works at any scale.
 */
export function createSnowGlobe(globe: THREE.Mesh, track: <T extends { dispose(): void }>(item: T) => T): SnowGlobe {
  // The glass: how big it is and how high its middle is. Matches GLOBE_GLASS in the Blender script.
  const RADIUS = 1.75;
  const MIDDLE = 2.45;
  const FLOOR = 1.22;
  const glass = new THREE.Mesh(
    track(new THREE.SphereGeometry(RADIUS, 16, 12)),
    track(new THREE.MeshLambertMaterial({ color: '#CFE8F4', transparent: true, opacity: 0.2, depthWrite: false })),
  );
  glass.position.y = MIDDLE;
  globe.add(glass);
  const COUNT = 40;
  const flakes = new THREE.InstancedMesh(
    track(new THREE.OctahedronGeometry(0.055, 0)),
    track(new THREE.MeshBasicMaterial({ color: '#FFFFFF' })),
    COUNT,
  );
  flakes.frustumCulled = false;
  globe.add(flakes);
  // Each flake: which way out from the middle it is, how far, and how high.
  const snow = Array.from({ length: COUNT }, (_, i) => ({
    angle: i * 2.4, reach: 0.3 + (((i * 37) % 100) / 100) * 1.1, height: FLOOR,
  }));
  let whirl = 0;
  const place = new THREE.Matrix4();
  const settle = (dt: number): void => {
    whirl = Math.max(0, whirl - dt * 0.35);
    snow.forEach((flake, i) => {
      const fall = 0.25 + (i % 5) * 0.06;
      const lift = whirl * Math.sin(i + whirl * 9) * 2.2;
      flake.height = Math.min(MIDDLE + RADIUS - 0.5, Math.max(FLOOR, flake.height + (lift - fall) * dt));
      flake.angle += dt * whirl * 3;
      // The glass is narrower near the top, so a flake up there is pulled in to stay inside it.
      const room = Math.sqrt(Math.max(0.05, (RADIUS - 0.15) ** 2 - (flake.height - MIDDLE) ** 2));
      const reach = Math.min(flake.reach, room);
      place.makeTranslation(Math.cos(flake.angle) * reach, flake.height, Math.sin(flake.angle) * reach);
      flakes.setMatrixAt(i, place);
    });
    flakes.instanceMatrix.needsUpdate = true;
  };
  settle(0);
  const hit = hitBall(2.2);
  hit.position.y = 2.2;
  globe.add(hit);
  return {
    hit,
    shake() {
      whirl = 1;
      snow.forEach((flake, i) => {
        flake.height = 1.4 + (((i * 53) % 100) / 100) * 2;
      });
      settle(0);
    },
    update: settle,
  };
}

/**
 * Gives a clock model its hands and sets them to the visitor's own time. Returns a function that
 * sets them again and hands back the time it read. The model's face is 1.15 in radius and looks
 * along +Z.
 */
export function addClockHands(clock: THREE.Mesh, track: <T extends { dispose(): void }>(item: T) => T): () => Date {
  const dark = track(new THREE.MeshBasicMaterial({ color: '#16191C' }));
  const green = track(new THREE.MeshBasicMaterial({ color: '#1E9E5A' }));
  const hand = (length: number, width: number, material: THREE.Material, out: number): THREE.Mesh => {
    const shape = track(new THREE.BoxGeometry(width, length, 0.03));
    // Moved so the hand turns about its foot and not its middle.
    shape.translate(0, length / 2 - 0.12, 0);
    const mesh = new THREE.Mesh(shape, material);
    mesh.position.z = out;
    clock.add(mesh);
    return mesh;
  };
  const hours = hand(0.7, 0.1, dark, 0.17);
  const minutes = hand(1.02, 0.07, dark, 0.2);
  const seconds = hand(1.08, 0.03, green, 0.23);
  const set = (): Date => {
    const now = new Date();
    const second = now.getSeconds();
    const minute = now.getMinutes() + second / 60;
    const hour = (now.getHours() % 12) + minute / 60;
    // Clockwise is a negative turn about the axis that points out of the wall.
    hours.rotation.z = (-hour / 12) * Math.PI * 2;
    minutes.rotation.z = (-minute / 60) * Math.PI * 2;
    seconds.rotation.z = (-second / 60) * Math.PI * 2;
    return now;
  };
  set();
  return set;
}

/** "21:47", from a date, in the visitor's own time zone. */
export function clockTime(now: Date): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}
