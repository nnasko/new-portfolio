import * as THREE from 'three';

// The water of the waterfall: the falling sheet, the pool it lands in and the froth where the
// two meet. The rock it pours over is a model; this is everything that moves.

const FALL_VERTEX = /* glsl */ `
  uniform float uOpen;
  varying vec2 vUv;
  #include <fog_pars_vertex>
  void main() {
    vUv = uv;
    vec3 p = position;
    // The curtain parts from the bottom, like a pair of stage curtains held at the top: nothing
    // moves at the lip, and the lower two thirds swing out to either side.
    float low = smoothstep(0.9, 0.35, uv.y);
    p.x += sign(p.x) * uOpen * low * (1.25 + abs(p.x) * 0.25);
    vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FALL_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uOpen;
  varying vec2 vUv;
  #include <fog_pars_fragment>
  float hash(float n) {
    return fract(sin(n * 127.1) * 43758.5453);
  }
  void main() {
    // The sheet is cut into narrow strands, each falling at its own speed with its own gaps of
    // white, which is what stops it looking like a scrolling picture.
    float strand = floor(vUv.x * 11.0);
    float fall = fract(vUv.y * (1.6 + hash(strand) * 1.2) + uTime * (0.75 + hash(strand + 7.0) * 0.5) + hash(strand + 3.0));
    float white = smoothstep(0.62, 0.95, fall) + smoothstep(0.22, 0.0, vUv.y) * 0.9 + smoothstep(0.95, 1.0, vUv.y) * 0.4;
    vec3 colour = mix(vec3(0.31, 0.68, 0.90), vec3(1.0), clamp(white, 0.0, 1.0));
    // Solid water in the middle. A see-through sheet over grey rock looked like frosted glass.
    // The outermost strand each side is broken water: only its white runs are there at all, so
    // the edge of the fall is a line of drops and not the straight side of a rectangle.
    float edge = 0.5 - abs(vUv.x - 0.5);
    float broken = step(edge, 1.0 / 11.0);
    float body = mix(1.0, smoothstep(0.45, 0.7, fall) * smoothstep(1.0, 0.8, vUv.y), broken);
    // Parted, the middle of the lower fall is clear air between two curtains. Stretched thin
    // across the gap instead, it hung over the den like a sheet of misted glass.
    float gap = uOpen * smoothstep(0.2, 0.3, edge) * smoothstep(0.92, 0.6, vUv.y);
    gl_FragColor = vec4(colour, body * 0.97 * (1.0 - gap));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export interface FallShape {
  /** Middle of the lip the water spills over, in the rock model's own space. */
  lip: THREE.Vector3;
  width: number;
  /** Middle of the pool's surface. */
  pool: THREE.Vector3;
  poolRadius: number;
}

export interface Waterfall {
  /** Add this to the rock model, so it turns and scales with it. */
  readonly group: THREE.Group;
  /** `open` runs from 0 (falling as one sheet) to 1 (parted, showing what is behind). */
  update(time: number, open: number, still: boolean): void;
  dispose(): void;
}

export function createWaterfall(shape: FallShape): Waterfall {
  const group = new THREE.Group();
  const drop = shape.lip.y - shape.pool.y;

  // The sheet. It leaves the lip going outwards and curves down, landing a little way out from the rock.
  const reach = shape.pool.z - shape.lip.z;
  const sheetGeometry = new THREE.PlaneGeometry(shape.width, drop, 10, 12);
  const points = sheetGeometry.getAttribute('position');
  for (let i = 0; i < points.count; i++) {
    // 0 at the lip, 1 at the pool.
    // Never below 0: rounding can leave the top row a hair under it, and its square root
    // further down would then not be a number at all.
    const t = Math.max(0, 0.5 - points.getY(i) / drop);
    // -1 at one side of the sheet, 1 at the other.
    const side = points.getX(i) / (shape.width / 2);
    points.setXYZ(
      i,
      // Squeezed through the notch at the top and half as wide again by the time it lands.
      points.getX(i) * (0.78 + t * 0.6),
      shape.lip.y - t * drop,
      // Thrown out fast at the top, then nearly straight down: the square root of the fall.
      // Bowed out in the middle too, so it is a body of water and not a flat board.
      shape.lip.z + Math.min(reach * 0.5, 1.4) * Math.sqrt(t) + 0.45 * (1 - side * side) * Math.min(1, t * 6),
    );
  }
  const fallUniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 }, uOpen: { value: 0 } }]);
  const sheetMaterial = new THREE.ShaderMaterial({
    uniforms: fallUniforms, vertexShader: FALL_VERTEX, fragmentShader: FALL_FRAGMENT,
    transparent: true, side: THREE.DoubleSide, depthWrite: false, fog: true,
  });
  const sheet = new THREE.Mesh(sheetGeometry, sheetMaterial);
  sheet.position.x = shape.lip.x;
  group.add(sheet);

  // The pool: flat water with a facet or two of lighter blue, like the lake seen up close.
  const poolGeometry = new THREE.CircleGeometry(shape.poolRadius, 11).rotateX(-Math.PI / 2);
  const poolMaterial = new THREE.MeshLambertMaterial({ color: '#58B4D2', transparent: true, opacity: 0.92, flatShading: true });
  const pool = new THREE.Mesh(poolGeometry, poolMaterial);
  pool.position.copy(shape.pool);
  pool.receiveShadow = true;
  group.add(pool);

  // Froth at the foot of the fall: white lumps that swell and burst in turn.
  const FROTH = 12;
  const frothGeometry = new THREE.IcosahedronGeometry(0.42, 0);
  const frothMaterial = new THREE.MeshLambertMaterial({ color: '#FFFFFF', flatShading: true, emissive: '#9FD3E6', emissiveIntensity: 0.35 });
  const froth = new THREE.InstancedMesh(frothGeometry, frothMaterial, FROTH);
  group.add(froth);
  const matrix = new THREE.Matrix4();
  const position = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const TUMBLE = new THREE.Vector3(0.5, 0.7, 0.5).normalize();
  const landing = shape.lip.z + Math.min(reach * 0.5, 1.4);

  // Rings that spread over the pool from where the water lands.
  const ringGeometry = new THREE.RingGeometry(0.86, 1, 14).rotateX(-Math.PI / 2);
  const rings = [0, 1, 2].map(() => {
    const material = new THREE.MeshBasicMaterial({ color: '#E4F6FC', transparent: true, depthWrite: false });
    const ring = new THREE.Mesh(ringGeometry, material);
    ring.position.set(shape.lip.x, shape.pool.y + 0.03, landing);
    group.add(ring);
    return { ring, material };
  });

  return {
    group,
    update(time: number, open: number, still: boolean): void {
      const t = still ? 0 : time;
      fallUniforms.uTime.value = t;
      fallUniforms.uOpen.value = open;
      for (let i = 0; i < FROTH; i++) {
        // Each lump lives for a second or so, a twelfth of a cycle behind the last.
        const life = (t * 0.9 + i / FROTH) % 1;
        const across = ((i * 0.618) % 1) - 0.5;
        position.set(
          // Pushed out to the sides with the curtain while it is parted.
          shape.lip.x + across * shape.width * 1.2 + Math.sign(across) * open * 1.4,
          shape.pool.y + 0.05 + Math.sin(life * Math.PI) * 0.22,
          landing + ((i * 0.37) % 1) * 0.9 - 0.2,
        );
        quaternion.setFromAxisAngle(TUMBLE, i + life * 2);
        froth.setMatrixAt(i, matrix.compose(position, quaternion, scale.setScalar(0.35 + Math.sin(life * Math.PI) * 0.75)));
      }
      froth.instanceMatrix.needsUpdate = true;
      rings.forEach(({ ring, material }, i) => {
        const life = (t * 0.35 + i / rings.length) % 1;
        ring.scale.setScalar(0.6 + life * (shape.poolRadius - 0.9));
        material.opacity = (1 - life) * 0.5;
      });
    },
    dispose(): void {
      sheetGeometry.dispose();
      sheetMaterial.dispose();
      poolGeometry.dispose();
      poolMaterial.dispose();
      frothGeometry.dispose();
      frothMaterial.dispose();
      ringGeometry.dispose();
      rings.forEach(({ material }) => material.dispose());
    },
  };
}

const STREAM_VERTEX = /* glsl */ `
  varying vec2 vUv;
  #include <fog_pars_vertex>
  void main() {
    vUv = uv;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const STREAM_FRAGMENT = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  #include <fog_pars_fragment>
  float hash(float n) {
    return fract(sin(n * 127.1) * 43758.5453);
  }
  void main() {
    // The same water as the fall, laid flat: strands running downstream, each with its own
    // runs of white. vUv.y counts units along the stream, so the runs are the same length
    // however long the stream is.
    float strand = floor(vUv.x * 5.0);
    float run = fract(vUv.y * (0.16 + hash(strand) * 0.1) + uTime * (0.5 + hash(strand + 7.0) * 0.3) + hash(strand + 3.0));
    float white = smoothstep(0.78, 0.98, run) * 0.85;
    // Shallow and pale along both banks.
    float bank = smoothstep(0.16, 0.0, 0.5 - abs(vUv.x - 0.5));
    vec3 colour = mix(vec3(0.31, 0.68, 0.90), vec3(1.0), clamp(white + bank * 0.45, 0.0, 1.0));
    gl_FragColor = vec4(colour, 0.97);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export interface Stream {
  readonly mesh: THREE.Mesh;
  update(time: number, still: boolean): void;
  dispose(): void;
}

/**
 * A stream: a ribbon of running water laid along a line of banks. Each row is the stream's two
 * banks at one place, given from the top of the stream down to where it ends.
 */
export function createStream(rows: { left: THREE.Vector3; right: THREE.Vector3 }[]): Stream {
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  let along = 0;
  rows.forEach((row, i) => {
    if (i > 0) along += row.left.clone().add(row.right).sub(rows[i - 1].left).sub(rows[i - 1].right).length() / 2;
    positions.push(row.left.x, row.left.y, row.left.z, row.right.x, row.right.y, row.right.z);
    // Counting down, so the white runs towards the end of the stream as the time goes up.
    uvs.push(0, -along, 1, -along);
    if (i > 0) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2 - 1, i * 2 + 1, i * 2);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uTime: { value: 0 } }]);
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: STREAM_VERTEX, fragmentShader: STREAM_FRAGMENT,
    transparent: true, side: THREE.DoubleSide, fog: true,
  });
  return {
    mesh: new THREE.Mesh(geometry, material),
    update(time: number, still: boolean): void {
      uniforms.uTime.value = still ? 0 : time;
    },
    dispose(): void {
      geometry.dispose();
      material.dispose();
    },
  };
}
