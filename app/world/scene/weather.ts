import * as THREE from 'three';

// Things that fall out of the sky: a passing shower, autumn leaves, winter snow. Each is one
// draw call. The drops live in a box that travels with the camera, and a drop that leaves one
// side of the box comes back in at the other, so there is always weather wherever the camera is
// without there being weather everywhere.

const RAIN_VERTEX = /* glsl */ `
  attribute vec3 seed;
  attribute float tail;
  uniform vec3 uEye;
  uniform float uTime;
  varying float vTail;
  const vec3 BOX = vec3(64.0, 44.0, 64.0);
  void main() {
    // Where the drop would be if the world went on for ever, then wrapped into the box round the
    // eye. Wrapping the world position (not a position relative to the eye) keeps every drop where
    // it is when the camera moves, instead of dragging the rain along with it.
    vec3 fallen = seed * BOX + vec3(uTime * 3.0, -uTime * (34.0 + seed.x * 14.0), 0.0);
    vec3 world = uEye + (fract((fallen - uEye) / BOX) - 0.5) * BOX;
    // The second point of each streak trails behind the first, up and back along the fall.
    world += vec3(-0.09, 1.0, 0.0) * tail * 1.5;
    vTail = tail;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  }
`;

const RAIN_FRAGMENT = /* glsl */ `
  uniform float uAmount;
  varying float vTail;
  void main() {
    // Bright at the head of the streak, fading out along its tail.
    gl_FragColor = vec4(0.86, 0.93, 1.0, (1.0 - vTail) * 0.5 * uAmount);
  }
`;

const FLAKE_VERTEX = /* glsl */ `
  attribute vec3 seed;
  uniform vec3 uEye;
  uniform float uTime;
  uniform float uFall;
  uniform float uSize;
  uniform float uHeight;
  varying float vSeed;
  const vec3 BOX = vec3(70.0, 40.0, 70.0);
  void main() {
    float t = uTime * (0.7 + seed.y * 0.6);
    // Down, with a wander from side to side that is different for every flake.
    vec3 fallen = seed * BOX + vec3(sin(t * 0.9 + seed.z * 40.0) * 1.6, -t * uFall, cos(t * 0.7 + seed.x * 40.0) * 1.6);
    vec3 world = uEye + (fract((fallen - uEye) / BOX) - 0.5) * BOX;
    vSeed = seed.x;
    vec4 mv = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mv;
    // Sized in world units: uHeight is the height of the drawing in pixels over the lens's spread.
    gl_PointSize = uSize * (0.6 + seed.z * 0.8) * uHeight / -mv.z;
  }
`;

const FLAKE_FRAGMENT = /* glsl */ `
  uniform float uAmount;
  uniform vec3 uColourA;
  uniform vec3 uColourB;
  uniform float uRound;
  varying float vSeed;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    // Snow is a soft dot. A leaf is a diamond, which reads as a leaf turning over in the air.
    float shape = mix(abs(p.x) + abs(p.y), length(p), uRound);
    if (shape > 0.5) discard;
    gl_FragColor = vec4(mix(uColourA, uColourB, vSeed), uAmount * mix(1.0, smoothstep(0.5, 0.2, shape), uRound));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export interface Weather {
  /**
   * Moves everything on by one frame. `rain`, `leaves` and `snow` are each how much of it there
   * is, 0 to 1. `lens` is the height of the drawing in pixels divided by twice the tangent of
   * half the camera's field of view, which is what turns a size in the world into pixels.
   */
  update(time: number, camera: THREE.Camera, lens: number, rain: number, leaves: number, snow: number): void;
  dispose(): void;
}

export function createWeather(scene: THREE.Scene): Weather {
  // Not random: the same scatter every visit, and no Math.random at module scope to trip up a test.
  const scatter = (count: number, salt: number): Float32Array => {
    const out = new Float32Array(count * 3);
    for (let i = 0; i < out.length; i++) {
      const v = Math.sin((i + 1) * 12.9898 + salt * 78.233) * 43758.5453;
      out[i] = v - Math.floor(v);
    }
    return out;
  };

  const DROPS = 700;
  const rainGeometry = new THREE.BufferGeometry();
  const seeds = scatter(DROPS, 1);
  // Two points to a drop, sharing a seed: the head and the end of its tail.
  const doubled = new Float32Array(DROPS * 6);
  const tails = new Float32Array(DROPS * 2);
  for (let i = 0; i < DROPS; i++) {
    doubled.set(seeds.subarray(i * 3, i * 3 + 3), i * 6);
    doubled.set(seeds.subarray(i * 3, i * 3 + 3), i * 6 + 3);
    tails[i * 2 + 1] = 1;
  }
  rainGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(DROPS * 6), 3));
  rainGeometry.setAttribute('seed', new THREE.BufferAttribute(doubled, 3));
  rainGeometry.setAttribute('tail', new THREE.BufferAttribute(tails, 1));
  const rainUniforms = { uEye: { value: new THREE.Vector3() }, uTime: { value: 0 }, uAmount: { value: 0 } };
  const rainMaterial = new THREE.ShaderMaterial({
    uniforms: rainUniforms, vertexShader: RAIN_VERTEX, fragmentShader: RAIN_FRAGMENT,
    transparent: true, depthWrite: false, fog: false,
  });
  const rain = new THREE.LineSegments(rainGeometry, rainMaterial);

  const FLAKES = 420;
  const flakeGeometry = new THREE.BufferGeometry();
  flakeGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(FLAKES * 3), 3));
  flakeGeometry.setAttribute('seed', new THREE.BufferAttribute(scatter(FLAKES, 2), 3));
  const flakeUniforms = {
    uEye: { value: new THREE.Vector3() }, uTime: { value: 0 }, uAmount: { value: 0 }, uFall: { value: 2 },
    uSize: { value: 0.3 }, uHeight: { value: 800 }, uRound: { value: 0 },
    uColourA: { value: new THREE.Color() }, uColourB: { value: new THREE.Color() },
  };
  const flakeMaterial = new THREE.ShaderMaterial({
    uniforms: flakeUniforms, vertexShader: FLAKE_VERTEX, fragmentShader: FLAKE_FRAGMENT,
    transparent: true, depthWrite: false, fog: false,
  });
  const flakes = new THREE.Points(flakeGeometry, flakeMaterial);

  [rain, flakes].forEach((item) => {
    // The points are placed in the shader, so the bounds three.js would work out mean nothing.
    item.frustumCulled = false;
    item.visible = false;
    scene.add(item);
  });

  return {
    update(time: number, camera: THREE.Camera, lens: number, rainAmount: number, leaves: number, snow: number): void {
      rain.visible = rainAmount > 0.01;
      if (rain.visible) {
        rainUniforms.uEye.value.copy(camera.position);
        rainUniforms.uTime.value = time;
        rainUniforms.uAmount.value = rainAmount;
      }
      // One set of points does for both: whichever there is more of decides what they are.
      const snowing = snow >= leaves;
      const amount = Math.max(leaves, snow);
      flakes.visible = amount > 0.01;
      if (flakes.visible) {
        flakeUniforms.uEye.value.copy(camera.position);
        flakeUniforms.uTime.value = time;
        flakeUniforms.uAmount.value = amount * (snowing ? 0.9 : 1);
        flakeUniforms.uFall.value = snowing ? 1.5 : 2.4;
        flakeUniforms.uSize.value = snowing ? 0.2 : 0.42;
        flakeUniforms.uRound.value = snowing ? 1 : 0;
        flakeUniforms.uHeight.value = lens;
        flakeUniforms.uColourA.value.set(snowing ? '#FFFFFF' : '#E8742A');
        flakeUniforms.uColourB.value.set(snowing ? '#E8F2FA' : '#F2C230');
      }
    },
    dispose(): void {
      rainGeometry.dispose();
      rainMaterial.dispose();
      flakeGeometry.dispose();
      flakeMaterial.dispose();
    },
  };
}
