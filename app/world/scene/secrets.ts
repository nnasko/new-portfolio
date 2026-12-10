import * as THREE from 'three';

// The moving parts behind the scene's easter eggs: a list of hidden things that can be clicked,
// and the little bursts of sparks, confetti and hearts they give off.

interface Target {
  id: string;
  /** Which one, when several things share an id (any of the rabbits, any of the balloons). */
  index: number;
  radius: number;
  at: (out: THREE.Vector3) => THREE.Vector3;
}

export interface Hit {
  id: string;
  index: number;
  /** Where the thing was when it was clicked. */
  point: THREE.Vector3;
}

export interface Secrets {
  /**
   * Registers something clickable. `at` writes the middle of it, in the world, into the vector
   * it is given, and `radius` is how close to that middle a click has to land, in world units.
   */
  add(id: string, radius: number, at: (out: THREE.Vector3) => THREE.Vector3, index?: number): void;
  /**
   * The nearest registered thing a ray passes through, no further away than `reach`, or null.
   * `hidden` is asked whether the ground is in the way between the eye and the thing.
   */
  pick(ray: THREE.Ray, reach: number, hidden: (from: THREE.Vector3, to: THREE.Vector3) => boolean): Hit | null;
  /** Notes that a secret was set off at `time`. */
  trigger(id: string, index: number, time: number): void;
  /**
   * Seconds since a secret was last set off, or NEVER if it never was. With an `index`, only
   * counts if it was that one of the group that was clicked.
   */
  age(id: string, time: number, index?: number): number;
}

// A very long time, but still a number: the tricks feed the age into sines and products, where
// Infinity would turn into NaN and make whatever it was applied to vanish.
export const NEVER = 1e9;

export function createSecrets(): Secrets {
  const targets: Target[] = [];
  const last = new Map<string, { time: number; index: number }>();
  const centre = new THREE.Vector3();
  const hit = new THREE.Vector3();

  return {
    add(id, radius, at, index = 0): void {
      targets.push({ id, index, radius, at });
    },
    pick(ray, reach, hidden): Hit | null {
      let best: Target | null = null;
      let bestDistance = reach;
      targets.forEach((target) => {
        target.at(centre);
        const along = centre.clone().sub(ray.origin).dot(ray.direction);
        if (along <= 0 || along >= bestDistance) return;
        if (ray.distanceSqToPoint(centre) > target.radius * target.radius) return;
        if (hidden(ray.origin, centre)) return;
        best = target;
        bestDistance = along;
        hit.copy(centre);
      });
      // TypeScript cannot see the assignment made inside the loop's callback.
      const found = best as Target | null;
      return found ? { id: found.id, index: found.index, point: hit.clone() } : null;
    },
    trigger(id, index, time): void {
      last.set(id, { time, index });
    },
    age(id, time, index): number {
      const entry = last.get(id);
      if (!entry || (index !== undefined && entry.index !== index)) return NEVER;
      return time - entry.time;
    },
  };
}

export interface Bursts {
  /** Throws `count` bright specks up and out from a point. Colours are picked from the list in turn. */
  sparks(at: THREE.Vector3, colours: string[], count: number, force: number): void;
  /** Lets a few hearts float up from a point. */
  hearts(at: THREE.Vector3, count: number): void;
  /** Moves everything on by `dt` seconds. Hearts are turned to face `camera`. */
  update(dt: number, camera: THREE.Camera): void;
  dispose(): void;
}

interface Speck {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  /** Seconds left, and seconds it started with. */
  life: number;
  span: number;
  size: number;
  spin: number;
}

const MAX_SPARKS = 160;
const MAX_HEARTS = 14;

export function createBursts(scene: THREE.Scene): Bursts {
  // Unlit, so they stay bright at dusk, and never fogged out: they are always close to the lens.
  const material = new THREE.MeshBasicMaterial({ color: '#ffffff', fog: false });
  const sparkGeometry = new THREE.OctahedronGeometry(0.16, 0);
  const sparkMesh = new THREE.InstancedMesh(sparkGeometry, material, MAX_SPARKS);

  const outline = new THREE.Shape();
  outline.moveTo(0, -0.5);
  outline.bezierCurveTo(-0.95, 0.05, -0.5, 0.8, 0, 0.32);
  outline.bezierCurveTo(0.5, 0.8, 0.95, 0.05, 0, -0.5);
  const heartGeometry = new THREE.ExtrudeGeometry(outline, { depth: 0.16, bevelEnabled: false, curveSegments: 5 });
  // The outline above is about two units across, which is as big as the fox.
  heartGeometry.scale(0.45, 0.45, 0.45);
  const heartMaterial = new THREE.MeshBasicMaterial({ color: '#FF6B8E', fog: false });
  const heartMesh = new THREE.InstancedMesh(heartGeometry, heartMaterial, MAX_HEARTS);

  [sparkMesh, heartMesh].forEach((mesh) => {
    // Specks fly all over the place, so there is no fixed volume to test against the view.
    mesh.frustumCulled = false;
    mesh.count = 0;
    scene.add(mesh);
  });

  const sparks: Speck[] = [];
  const hearts: Speck[] = [];
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const tint = new THREE.Color();
  const axis = new THREE.Vector3(0.3, 1, 0.2).normalize();

  return {
    sparks(at, colours, count, force): void {
      for (let i = 0; i < count; i++) {
        // The oldest specks make way when there are too many.
        if (sparks.length >= MAX_SPARKS) sparks.shift();
        const angle = Math.random() * Math.PI * 2;
        const out = (0.25 + Math.random() * 0.75) * force;
        const span = 0.9 + Math.random() * 0.9;
        sparks.push({
          position: at.clone(),
          velocity: new THREE.Vector3(Math.cos(angle) * out, force * (0.8 + Math.random() * 1.1), Math.sin(angle) * out),
          life: span, span, size: 0.7 + Math.random() * 0.9, spin: Math.random() * 6,
        });
        sparkMesh.setColorAt(sparks.length - 1, tint.set(colours[i % colours.length]));
      }
      // Removing the oldest shifts every speck along by one, so the colours are laid out again in order.
      sparks.forEach((_, i) => sparkMesh.setColorAt(i, tint.set(colours[i % colours.length])));
      if (sparkMesh.instanceColor) sparkMesh.instanceColor.needsUpdate = true;
    },
    hearts(at, count): void {
      for (let i = 0; i < count; i++) {
        if (hearts.length >= MAX_HEARTS) hearts.shift();
        const span = 1.6 + i * 0.35;
        hearts.push({
          position: at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1.2, i * 0.3, (Math.random() - 0.5) * 1.2)),
          velocity: new THREE.Vector3((Math.random() - 0.5) * 0.6, 1.5 + Math.random() * 0.5, 0),
          life: span, span, size: 0.8 + Math.random() * 0.4, spin: Math.random() * 6,
        });
      }
    },
    update(dt, camera): void {
      for (let i = sparks.length - 1; i >= 0; i--) {
        const speck = sparks[i];
        speck.life -= dt;
        if (speck.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        // Thrown up, then pulled back down, and slowed by the air.
        speck.velocity.y -= 9 * dt;
        speck.velocity.multiplyScalar(1 - Math.min(1, dt * 0.9));
        speck.position.addScaledVector(speck.velocity, dt);
      }
      sparks.forEach((speck, i) => {
        quaternion.setFromAxisAngle(axis, speck.spin + speck.life * 7);
        // Shrinks away over the last part of its life.
        scale.setScalar(speck.size * Math.min(1, (speck.life / speck.span) * 2.5));
        sparkMesh.setMatrixAt(i, matrix.compose(speck.position, quaternion, scale));
      });
      sparkMesh.count = sparks.length;
      sparkMesh.instanceMatrix.needsUpdate = true;

      for (let i = hearts.length - 1; i >= 0; i--) {
        const heart = hearts[i];
        heart.life -= dt;
        if (heart.life <= 0) {
          hearts.splice(i, 1);
          continue;
        }
        heart.position.addScaledVector(heart.velocity, dt);
        // A slow side to side drift on the way up.
        heart.position.x += Math.sin(heart.spin + heart.life * 3) * dt * 0.5;
      }
      hearts.forEach((heart, i) => {
        const age = 1 - heart.life / heart.span;
        // Pops in, then fades out by shrinking.
        scale.setScalar(heart.size * Math.min(1, age * 6) * Math.min(1, (1 - age) * 3));
        heartMesh.setMatrixAt(i, matrix.compose(heart.position, camera.quaternion, scale));
      });
      heartMesh.count = hearts.length;
      heartMesh.instanceMatrix.needsUpdate = true;
    },
    dispose(): void {
      sparkGeometry.dispose();
      heartGeometry.dispose();
      material.dispose();
      heartMaterial.dispose();
    },
  };
}
