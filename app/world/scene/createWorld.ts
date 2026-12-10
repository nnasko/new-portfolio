import * as THREE from 'three';
import { alongSightline, createAnchor, sightline, standBlock, type Anchor, type Screen, type Sightline } from './anchors';
import { loadModels, MODEL_FILES, SURFACES, type Models, type PropName } from './assets';
import {
  BLOCKS, CAPTION, PROJECTS, SECRET_TOAST, SECRETS, type Block, type FieldName, type PlaceId, type SecretId,
} from '../content';
import type { WorldData } from '../data';
import { countFound, findEgg } from '../eggs';
import { createExtras, FIELD, type Extras } from './extras';
import { buildView, STOPS, type View } from './journey';
import { createDeer, type Deer } from './deer';
import { createHiker, type Hiker } from './hiker';
import type { Ambience, SoundName } from './sound';
import { createStream, createWaterfall, type Stream, type Waterfall } from './waterfall';
import { createWeather, type Weather } from './weather';
import { createLabel, FONT_FILES, loadFonts, type Label } from './labels';
import {
  BOARD_SCALE, BOAT, boardSpot, buildPlaces, CABIN_SET, EASEL_SET, FALLS_SET, FIRE, LOOKOUT_SET, MILL_SET, SIGNPOST, type PlaceView,
} from './places';
import { logStepGeometry, slabGeometry } from './path';
import { clamp01, locate, smoothstep, STOP_COUNT } from './progress';
import { createBursts, createSecrets, type Bursts, type Hit } from './secrets';
import {
  buildTerrain, CABIN, CAMP, EASEL, FALLS, footingAt, hash, heightAt, HERO, LAKE, LOOKOUT, MILL, surfaceAt, TRAIL_SAMPLES, SUMMIT, TERRACE, TRAIL, WATER_Y,
} from './terrain';

export interface WorldOptions {
  /** Skips the letter drop, camera easing and other moving extras for people who ask for less motion. */
  reducedMotion: boolean;
  /** Called when the pointer moves on to or off something clickable in the scene. */
  onHover?(clickable: boolean): void;
  /** Called as the models and fonts arrive, with the share that has loaded so far, 0 to 1. */
  onProgress?(loaded: number): void;
  /** Called when something clicked in the scene leads to a side trip, for the page to follow. */
  onVisit?(place: PlaceId): void;
  /** Where the scene's noises go. Left out, the scene is silent. */
  sound?: { play(name: SoundName, volume?: number): void; ambience(mix: Ambience): void };
  /** Facts from outside: the weather in Norwich, GitHub activity and the guestbook's names. */
  data?: WorldData;
}

export interface World {
  /** Overall scroll progress through the page, 0 to 1. */
  setProgress(progress: number): void;
  /** Pointer position as -1..1 on both axes. Leans the camera and drives hover. */
  setPointer(x: number, y: number): void;
  /** The pointer has left the page, or a touch has ended: nothing is being pointed at any more. */
  releasePointer(): void;
  /** A click or tap at the current pointer position. Makes the 3D text under it jump. */
  poke(): void;
  /** Where the link or project board under the pointer leads, or null when there is none. */
  linkAt(): string | null;
  /** Flies off the trail to a side trip, or back on to the trail with null. */
  goTo(place: PlaceId | null): void;
  /** What the visitor has typed into a field of the contact form, to be shown as 3D letters. */
  setField(field: FieldName, text: string): void;
  /** Shakes the text on screen, for an answer that is not right yet. */
  shake(): void;
  /** Sends the paper plane off into the distance, for a message that has been sent. */
  launch(): void;
  /** A key was pressed. The scene only listens for one old cheat code. */
  key(key: string): void;
  /** Stands a guestbook flag at the summit. `saved` is false when the server could not keep it. */
  plantFlag(name: string, saved: boolean): void;
  /** The view as it is right now, as a JPEG data URL, for the postcard. */
  snapshot(): string;
  /** Starts the opening: the name drops in and the camera glides up to it. Call once the scene is on show. */
  begin(): void;
  resize(): void;
  dispose(): void;
  /** Resolves once the models are in the scene. */
  ready: Promise<void>;
}

// How far the waterfall's model is raised off the ground it stands on.
const FALLS_LIFT = 0.2 * FALLS_SET.scale;

interface Spot {
  x: number;
  z: number;
  scale: number;
  turn: number;
  /** Raises (or, when negative, sinks) the model relative to the ground. */
  lift?: number;
}

// The three screenshots shown on the trail boards at the work stop, left to right. Same order as PROJECTS.
// The noise each clickable thing makes. Anything not listed only gets the chime for a new find.
const SOUNDS: Partial<Record<string, SoundName>> = {
  'home-fox': 'yip', 'home-rabbit': 'thump', 'home-duck': 'quack', 'home-fire': 'sizzle', 'home-tent': 'thump',
  'home-boat': 'splash', 'home-mill': 'splash', 'home-cabin': 'thump', 'home-balloon': 'pop', 'home-sun': 'whoosh',
  'home-postbox': 'whoosh', 'home-flag': 'firework', 'home-sheep': 'baa', 'home-van': 'honk', 'home-kite': 'whoosh',
  'home-frog': 'croak', 'home-snowman': 'thump', 'home-telescope': 'whoosh', 'home-owl': 'hoot', 'home-ufo': 'zap',
  'home-waterfall': 'splash', 'home-marshmallow': 'sizzle', 'home-bell': 'ding', 'home-tractor': 'honk',
  'home-bottle': 'pop', 'home-tools': 'thump', 'home-season': 'whoosh',
};

const BOARD_IMAGES = ['/world/boards/propscribe.webp', '/world/boards/brandemic.webp', '/world/boards/merch-hive.webp'];
const LETTER_SCALE = 1.5;
// Seconds the paper plane takes to fly out of sight once a message is sent.
const LAUNCH_TIME = 2.6;
// The font sets these letters very tight. Seen in perspective they would overlap, so open them up a touch.
const LETTER_SPACING = 1.1;
// Scatter is split into square cells this wide. Each cell is its own draw call, so cells
// that are off screen (or outside the shadow area) are skipped entirely.
const CELL = 90;
// Puffs of smoke per chimney or fire.
const PUFFS = 7;
// Screen shapes the forest is kept clear for, from a wide monitor to a phone held upright. Trees
// are planted once, and where the words stand depends on the screen, so a tree must not end up
// in front of them on any of these.
const PLANTED_FOR: [number, number][] = [
  [1440, 900], [1280, 720], [1920, 1080], [2560, 1080], [1180, 820], [820, 1180], [390, 844],
];
// How far a plant's leaves reach from its trunk, plus the sideways lean of the camera: the wedge
// of clear ground in front of each block of text is widened by this much for trees, and for
// rocks and bushes.
const TREE_REACH = 5.5;
const BUSH_REACH = 2.2;
// Most pixels the scene will ever draw per frame (about 2260 x 1410). Without a ceiling a
// large 4K or 5K monitor asks for three to five times the work of a laptop screen.
const MAX_PIXELS = 3.2e6;

const SKY_VERTEX = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Gradient sky with the sun and stars drawn straight into it. Drawing them here (rather than
// as their own objects) means the mountain hides them for free, because the sky is behind everything.
const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 uTop;
  uniform vec3 uHorizon;
  uniform vec3 uSun;
  uniform vec3 uSunDir;
  uniform float uNight;
  uniform float uTime;
  uniform float uAurora;
  uniform float uRainbow;
  uniform vec3 uBowDir;
  varying vec3 vDir;

  float starHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  void main() {
    vec3 dir = normalize(vDir);
    vec3 colour = mix(uHorizon, uTop, smoothstep(-0.02, 0.5, dir.y));
    float facing = max(dot(dir, uSunDir), 0.0);
    // A wide soft halo, a tighter glow, then the disc itself.
    colour += uSun * (pow(facing, 4.0) * 0.14 + pow(facing, 40.0) * 0.4);
    colour = mix(colour, uSun * 1.5, smoothstep(0.9984, 0.9989, facing));

    if (uNight > 0.01) {
      // Cut the sky into a grid of small cells and light a dot in about one cell in twelve.
      vec2 grid = vec2(atan(dir.z, dir.x), asin(clamp(dir.y, -1.0, 1.0))) * 70.0;
      vec2 cell = floor(grid);
      float seed = starHash(cell);
      vec2 offset = vec2(starHash(cell + 1.3), starHash(cell + 2.7)) - 0.5;
      float star = step(0.92, seed) * smoothstep(0.13, 0.0, length(fract(grid) - 0.5 - offset * 0.6));
      float twinkle = 0.65 + 0.35 * sin(uTime * 2.2 + seed * 40.0);
      // Stars fade out towards the horizon, where the sunset is still too bright for them.
      colour += vec3(1.0, 0.96, 0.88) * star * twinkle * uNight * smoothstep(0.04, 0.4, dir.y);
    }

    if (uAurora > 0.01) {
      // Northern lights: a band across the sky ahead (the trail runs towards -z) whose height
      // ripples along its length, cut into upright rays that drift sideways.
      float along = atan(dir.x, -dir.z);
      float height = dir.y + sin(along * 3.0 + uTime * 0.22) * 0.06 + sin(along * 7.0 - uTime * 0.35) * 0.03;
      float band = smoothstep(0.1, 0.2, height) * smoothstep(0.62, 0.28, height);
      float rays = 0.55 + 0.45 * sin(along * 42.0 + sin(uTime * 0.3 + along * 5.0) * 2.0);
      vec3 glow = mix(vec3(0.2, 1.0, 0.55), vec3(0.55, 0.3, 1.0), smoothstep(0.24, 0.58, height));
      colour += glow * band * rays * uAurora * 0.42 * smoothstep(-0.25, 0.45, -dir.z);
    }

    if (uRainbow > 0.01) {
      // A bow is a ring of colour at a fixed angle from one point in the sky. The real angle is
      // 42 degrees from the point opposite the sun. This one is smaller and sits wherever the
      // scene puts it, so that it is in the picture.
      float ring = (acos(clamp(dot(dir, uBowDir), -1.0, 1.0)) - 0.56) / 0.07;
      if (ring > 0.0 && ring < 1.0) {
        // Red on the outside, violet on the inside.
        vec3 bow = 0.5 + 0.5 * cos(6.2832 * (vec3(0.0, 0.33, 0.67) + (1.0 - ring) * 0.8));
        colour = mix(colour, bow, uRainbow * 0.42 * sin(ring * 3.1416) * smoothstep(0.0, 0.14, dir.y));
      }
    }

    gl_FragColor = vec4(colour, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Added to the stock material's fragment shader for the ground and the plants: turns whatever is
// green to autumn colours or to frost. Winter stays a mid tone on purpose. The words are white,
// and would be lost against ground that had gone white too.
const SEASON_FRAGMENT = /* glsl */ `
  #include <color_fragment>
  float leafy = smoothstep(0.02, 0.12, diffuseColor.g - max(diffuseColor.r, diffuseColor.b));
  vec3 autumn = vec3(diffuseColor.g * 1.15 + 0.1, diffuseColor.g * 0.58 + 0.04, diffuseColor.b * 0.3);
  vec3 winter = mix(vec3(0.2, 0.27, 0.33), vec3(0.42, 0.5, 0.56), clamp(diffuseColor.g * 1.5, 0.0, 1.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, autumn, uAutumn * leafy);
  diffuseColor.rgb = mix(diffuseColor.rgb, winter, uWinter * leafy * 0.85);
`;

const WATER_VERTEX = /* glsl */ `
  varying vec3 vWorld;
  #include <fog_pars_vertex>
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const WATER_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uSky;
  uniform vec2 uCentre;
  uniform float uRadius;
  varying vec3 vWorld;
  #include <fog_pars_fragment>
  void main() {
    float edge = distance(vWorld.xz, uCentre) / uRadius;
    vec3 colour = mix(uDeep, uShallow, smoothstep(0.2, 0.85, edge));
    // Two sets of ripples sliding across each other. Where they line up, the water catches the sky.
    float a = sin(vWorld.x * 0.9 + vWorld.z * 0.35 + uTime * 0.9);
    float b = sin(vWorld.x * -0.4 + vWorld.z * 1.1 + uTime * 0.6);
    colour = mix(colour, uSky, smoothstep(1.3, 1.9, a + b) * 0.6);
    gl_FragColor = vec4(colour, 0.92);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

// Added to the stock material's vertex shader to make instanced plants lean in the wind.
const SWAY_VERTEX = /* glsl */ `
  #include <begin_vertex>
  #ifdef USE_INSTANCING
    // Each plant gets its own rhythm from where it stands, and bends more the higher up the model a point is.
    float swayPhase = instanceMatrix[3].x * 0.35 + instanceMatrix[3].z * 0.27;
    float gust = 0.6 + 0.4 * sin(uTime * 0.4 + swayPhase * 0.1);
    float reach = max(position.y, 0.0) * uSway * gust;
    transformed.x += sin(uTime * 1.7 + swayPhase) * reach;
    transformed.z += cos(uTime * 1.3 + swayPhase * 1.3) * reach * 0.6;
  #endif
`;

export function createWorld(canvas: HTMLCanvasElement, options: WorldOptions): World {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  // Multiplies the resolution. Starts at full and is lowered by watchFrameRate() if frames run slow.
  let quality = 1;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // Shadows are only redrawn when something that affects them has moved (see shadowDirty),
  // which makes the scene about half the work whenever the camera is resting at a stop.
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  const fog = new THREE.Fog('#ffffff', 70, 900);
  scene.fog = fog;
  const camera = new THREE.PerspectiveCamera(45, 1, 0.5, 3000);

  // Everything created below is tracked so dispose() can free the GPU memory in one go.
  const disposables: { dispose(): void }[] = [];
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  // --- materials -------------------------------------------------------------
  const windTime = { value: 0 };

  /**
   * Flat-shaded material that takes its colours from the model. Lambert rather than the
   * physically based Standard material: these shapes are all matte, so the look is the same
   * and each pixel costs far less. A sway above zero makes instanced copies lean in the wind.
   */
  // How far into autumn and into winter the world is, each 0 to 1. Shared by every seasonal material.
  const season = { autumn: { value: 0 }, winter: { value: 0 } };
  const matte = (sway = 0, seasonal = false): THREE.MeshLambertMaterial => {
    const material = track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
    if (sway > 0 || seasonal) {
      material.onBeforeCompile = (shader) => {
        if (sway > 0) {
          shader.uniforms.uTime = windTime;
          shader.uniforms.uSway = { value: sway };
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform float uSway;')
            .replace('#include <begin_vertex>', SWAY_VERTEX);
        }
        if (seasonal) {
          shader.uniforms.uAutumn = season.autumn;
          shader.uniforms.uWinter = season.winter;
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nuniform float uAutumn;\nuniform float uWinter;')
            .replace('#include <color_fragment>', SEASON_FRAGMENT);
        }
      };
      // three.js reuses one compiled shader for every material whose onBeforeCompile reads the
      // same, and these all do. This tells it which of the variants each one is.
      material.customProgramCacheKey = (): string => `${sway > 0}-${seasonal}`;
    }
    return material;
  };

  const solid = matte();
  // The ground has a material of its own so that it can change with the seasons without every
  // green tent and frog in the world changing with it.
  const ground = matte(0, true);
  // One material for each kind of surface a model can have (see SURFACES). Until the textures
  // have loaded they are all the plain one.
  const skins: THREE.MeshLambertMaterial[] = SURFACES.map(() => solid);
  /** The material, or materials, to draw a model with: textured models come split into groups. */
  const skin = (geometry: THREE.BufferGeometry): THREE.Material | THREE.Material[] =>
    geometry.groups.length ? skins : solid;
  // The rock of the waterfall. Its colours are the mountain's, but its faces stand upright and
  // the mountain's lie back, so lit the same way it came out several shades darker: a different
  // stone altogether. Here each face is lit as if it leaned most of the way back, which puts it
  // in the same light as the slopes round it and still leaves every facet its own shade.
  const crag = track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  crag.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\n  normal = normalize(mix(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), 0.62));',
    );
  };
  crag.customProgramCacheKey = (): string => 'crag';
  const treeMaterial = matte(0.011, true);
  const bushMaterial = matte(0.03, true);
  const grassMaterial = matte(0.16, true);

  // --- sky and light ---------------------------------------------------------
  const skyUniforms = {
    uTop: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uSun: { value: new THREE.Color() },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uNight: { value: 0 },
    uTime: { value: 0 },
    uAurora: { value: 0 },
    uRainbow: { value: 0 },
    uBowDir: { value: new THREE.Vector3(0, -0.3, -1).normalize() },
  };
  const sky = new THREE.Mesh(
    track(new THREE.SphereGeometry(2000, 32, 16)),
    track(new THREE.ShaderMaterial({
      uniforms: skyUniforms, vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT,
      side: THREE.BackSide, depthWrite: false, fog: false,
    })),
  );
  sky.renderOrder = -1;
  scene.add(sky);

  const hemisphere = new THREE.HemisphereLight('#ffffff', '#6C8A5E', 1);
  scene.add(hemisphere);

  const sun = new THREE.DirectionalLight('#ffffff', 2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -75;
  sun.shadow.camera.right = 75;
  sun.shadow.camera.top = 75;
  sun.shadow.camera.bottom = -75;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 500;
  sun.shadow.bias = -0.0004;
  // Pushes the shadow off the surface a little, which hides striping on the flat-shaded faces.
  sun.shadow.normalBias = 0.6;
  scene.add(sun, sun.target);

  // A soft light from behind the camera. Without it anything backlit by the sun
  // (the name at dawn, the summit at sunset) would just be a dark shape.
  const fill = new THREE.DirectionalLight('#ffffff', 0.9);
  scene.add(fill, fill.target);

  // --- ground and water ------------------------------------------------------
  const terrain = new THREE.Mesh(track(buildTerrain()), ground);
  terrain.receiveShadow = true;
  scene.add(terrain);

  const waterUniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uTime: { value: 0 },
      uDeep: { value: new THREE.Color('#2B7FAE') },
      uShallow: { value: new THREE.Color('#63BDD6') },
      uSky: { value: new THREE.Color('#ffffff') },
      uCentre: { value: new THREE.Vector2(LAKE.x, LAKE.z) },
      uRadius: { value: LAKE.radius },
    },
  ]);
  const water = new THREE.Mesh(
    track(new THREE.CircleGeometry(LAKE.radius * 2.1, 40)),
    track(new THREE.ShaderMaterial({
      uniforms: waterUniforms, vertexShader: WATER_VERTEX, fragmentShader: WATER_FRAGMENT, transparent: true, fog: true,
    })),
  );
  water.rotation.x = -Math.PI / 2;
  water.position.set(LAKE.x, WATER_Y, LAKE.z);
  scene.add(water);

  // --- camera path -----------------------------------------------------------
  let view = buildView(1);
  let places = buildPlaces(1);
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  // Side trips. `tripMix` runs from 0 (on the trail) to 1 (at the place), and `tripCam` and
  // `tripLook` are where the camera rests out there.
  let trip: PlaceId | null = null;
  let tripMix = 0;
  let tripTime = 1.6;
  const tripCam = new THREE.Vector3();
  const tripLook = new THREE.Vector3();
  // Going from one place straight to another is a flight of its own: `hop` runs from 0 (where
  // the camera was when the new place was picked) to 1 (there).
  let hopTo: PlaceId | null = null;
  let hop = 1;
  let hopTime = 1;
  const hopFromCam = new THREE.Vector3();
  const hopFromLook = new THREE.Vector3();
  // Where the camera starts its short glide in from when the page first appears.
  const ARRIVE_FROM = new THREE.Vector3(0, 7, 24);

  // The footpath as points 2.4 apart, for keeping trees and tufts off it.
  const trailPoints = TRAIL_SAMPLES.filter((_, i) => i % 2 === 0);
  const nearPath = (x: number, z: number, gap: number): boolean =>
    trailPoints.some((p) => Math.hypot(p.x - x, p.z - z) < gap);

  // --- things that only exist once the models have loaded ---------------------
  const letterMeshes: THREE.Mesh[] = [];
  const letterRest: number[] = [];
  // Time each letter last started a hop, or -1 when it is standing still.
  const letterHop: number[] = [];
  const boards: THREE.Mesh[] = [];
  const screens: THREE.Mesh[] = [];
  const balloons: { mesh: THREE.Mesh; x: number; y: number; z: number; s: number }[] = [];
  let flame: THREE.Mesh | null = null;
  let paperPlane: THREE.Mesh | null = null;
  let boat: THREE.Mesh | null = null;
  let clouds: THREE.InstancedMesh | null = null;
  let cloudMaterial: THREE.MeshLambertMaterial | null = null;
  const cloudSeeds: { x: number; y: number; z: number; s: number; speed: number }[] = [];
  let smoke: THREE.InstancedMesh | null = null;
  let wingsLeft: THREE.InstancedMesh | null = null;
  let wingsRight: THREE.InstancedMesh | null = null;
  const birdSeeds: { cx: number; cy: number; cz: number; r: number; phase: number; speed: number }[] = [];
  let fireflies: THREE.Points | null = null;
  let snow: THREE.Points | null = null;
  const snowSpeeds: number[] = [];
  // Where smoke rises from: the campfire, the cabin's chimney and the lookout's stovepipe.
  const smokeSources: THREE.Vector3[] = [];
  // The moving parts of the side trips.
  let brush: THREE.Mesh | null = null;
  let hammer: THREE.Mesh | null = null;
  let wheel: THREE.Mesh | null = null;
  const cogs: { mesh: THREE.Mesh; speed: number }[] = [];
  // Wildlife.
  // `alert` runs from 0 (grazing as usual) to 1 (head up, having heard something).
  const herd: Deer[] = [];
  const rabbits: { mesh: THREE.Mesh; beat: number; x: number; z: number; r: number; phase: number }[] = [];
  const ducks: { mesh: THREE.Mesh; r: number; phase: number }[] = [];
  let fox: THREE.Mesh | null = null;

  // --- easter eggs ------------------------------------------------------------
  // Hidden things that do a trick when clicked (see SECRETS in content.ts). Each trick is played
  // from how long ago its secret was set off, which `secrets` keeps track of.
  const secrets = createSecrets();
  let bursts: Bursts | null = null;
  // The few words that pop up over a secret the first time it is found.
  let toast: Label | null = null;
  const toastAt = new THREE.Vector3();
  let toastUntil = -1;
  const TOAST_TIME = 2.8;
  // More words than the toast has room for: a client's quote from a bottle, a name from a flag.
  let caption: Label | null = null;
  const captionAt = new THREE.Vector3();
  let captionUntil = -1;
  // The bell, the tractor, the bottles and the rest of the things in extras.ts.
  let extras: Extras | null = null;
  const waymarks: THREE.Mesh[] = [];
  const waterAt = new THREE.Vector3();
  let skims = 0;
  // 0 summer, 1 autumn, 2 winter. Clicking a way marker moves it on. It starts in winter on a
  // day when it really is snowing in Norwich.
  let seasonNow = options.data?.weather?.snow ? 2 : 0;
  const SEASON_WORDS = ['summer again.', 'autumn.', 'winter.'];
  // A shower blows through now and then and leaves a rainbow behind it. Sooner, on a day when
  // it really is raining in Norwich.
  const weather: Weather | null = options.reducedMotion ? null : track(createWeather(scene));
  const SHOWER = 16;
  const BOW = 24;
  let showerAt = -1;
  let nextShower = options.data?.weather?.wet ? 16 : 75;
  let bowAt = -1;
  let rain = 0;
  let nextStar = 0;
  let tent: THREE.Mesh | null = null;
  let signpost: THREE.Mesh | null = null;
  let postbox: THREE.Mesh | null = null;
  let lanternLight: THREE.MeshBasicMaterial | null = null;
  // 0 by day, 1 with the lights out: clicking the sun switches it off for a few seconds.
  let nightPulse = 0;
  let balloonsPopped = 0;
  let fireworks = 0;
  // A sky full of balloons, let off by the old cheat code or by popping enough of the others.
  const FESTIVAL = 26;
  const FESTIVAL_TIME = 19;
  let festival: THREE.InstancedMesh | null = null;
  let festivalAt = -1;
  let festivalDue = false;
  const festivalFrom = new THREE.Vector3();
  const CHEAT = ['arrowup', 'arrowup', 'arrowdown', 'arrowdown', 'arrowleft', 'arrowright', 'arrowleft', 'arrowright', 'b', 'a'];
  const keys: string[] = [];
  const CONFETTI = ['#FFD84D', '#F47FA4', '#8FD3FF', '#7BE0A2', '#FF9A5C', '#FFFFFF'];
  // Clocks for the parts that speed up when their secret is set off. A plain multiple of the
  // time would make them jump when the speed changes, so they are added up frame by frame.
  let wheelTurn = 0;
  let hammerClock = 0;
  let brushClock = 0;
  // The cartoon twinkle where the paper plane disappears into the distance, and when it last went off.
  let glint: THREE.Mesh | null = null;
  let glintAt = -1;
  const GLINT_TIME = 0.8;

  // The waterfall's moving water, how far its curtain is parted (0 to 1), and the lantern in the den behind it.
  let falls: Waterfall | null = null;
  let stream: Stream | null = null;
  let fallsOpen = 0;
  let denLight: THREE.PointLight | null = null;

  // The walker on the trail, and how far along their route they are heading for. The goal is
  // picked from what the camera can see (see pickHikerGoal), so they stay in the picture.
  let hiker: Hiker | null = null;
  let hikerGoal = 0;
  let hikerLook = 0;
  // Where the words on show are on screen, as left, right, bottom, top in -1..1. The walker keeps out of them.
  const textRects: [number, number, number, number][] = [];
  // Big things that are not secrets but would still hide someone standing behind them.
  const solids = createSecrets();
  const sightRay = new THREE.Ray();

  // --- more life ----------------------------------------------------------------
  // `beat` counts a sheep's strolls: it walks for the first part of each and grazes for the rest.
  const flock: { mesh: THREE.Mesh; x: number; z: number; r: number; beat: number }[] = [];
  let van: THREE.Mesh | null = null;
  let snowman: THREE.Mesh | null = null;
  let owlHead: THREE.Mesh | null = null;
  let sailboat: THREE.Mesh | null = null;
  // The lake's shy resident. It comes up wherever the water is clicked.
  let nessie: THREE.Mesh | null = null;
  const nessieAt = new THREE.Vector3();
  let kite: THREE.Mesh | null = null;
  let kiteString: THREE.Line | null = null;
  const kiteHome = new THREE.Vector3();
  const kitePeg = new THREE.Vector3();
  let frog: THREE.Mesh | null = null;
  // The lily pads the frog can sit on.
  const lilyPads: THREE.Vector3[] = [];
  let fish: THREE.InstancedMesh | null = null;
  // The cable car: where the cable passes over each pylon, which way it runs, and the cabins on it.
  const cableTops: THREE.Vector3[] = [];
  const cableAcross = new THREE.Vector3();
  let cableTurn = 0;
  const PYLON_SCALE = 1.3;
  const gondolas: { mesh: THREE.Mesh; side: number; phase: number }[] = [];
  // Something that only comes out when the lights are off.
  let ufo: THREE.Mesh | null = null;
  const ufoFrom = new THREE.Vector3();
  const ufoTo = new THREE.Vector3();
  const UFO_TIME = 7.5;
  // A shooting star, for whoever looks through the telescope.
  let shootingStar: THREE.Mesh | null = null;
  let starAt = -1;
  const starFrom = new THREE.Vector3();
  const starTo = new THREE.Vector3();
  const STAR_TIME = 1.1;
  // Butterflies, and the bees at the hive. `gate` names a project: those only show at that project's spot.
  let flutterLeft: THREE.InstancedMesh | null = null;
  let flutterRight: THREE.InstancedMesh | null = null;
  const flutterSeeds: { x: number; y: number; z: number; r: number; phase: number; speed: number; size: number; gate: number }[] = [];
  // One little set piece per project board, shown only while that project is being looked at.
  const projectProps: THREE.Mesh[] = [];
  const PROP_SCALE = 1.25;
  // Far-off ranges of hills, nearest first. Their colour follows the sky (see update()).
  const ridges: { material: THREE.MeshBasicMaterial; base: THREE.Color }[] = [];
  const labels: Label[] = [];
  // Where each block of text stands in the world, and whether it is currently on show. Same order as `labels`.
  const anchors: Anchor[] = [];
  const shown: boolean[] = [];
  // When the opening started (see begin()), or 0 while the loading screen is still up.
  let lettersLandedAt = 0;
  let shadowDirty = true;
  // When the paper plane was last sent off, or -1 while it is circling.
  let launchedAt = -1;
  const launchFrom = new THREE.Vector3();
  const launchNear = new THREE.Vector3();
  const launchFar = new THREE.Vector3();

  const fireY = heightAt(FIRE.x, FIRE.z);
  const fireLight = new THREE.PointLight('#FF9A3C', 0, 34, 1.6);
  fireLight.position.set(FIRE.x, fireY + 1.4, FIRE.z);
  scene.add(fireLight);

  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const yawQuat = new THREE.Quaternion();
  const flapQuat = new THREE.Quaternion();
  const scaleVec = new THREE.Vector3();
  const posVec = new THREE.Vector3();
  const tint = new THREE.Color();
  const euler = new THREE.Euler();
  const UP = new THREE.Vector3(0, 1, 0);
  const FORWARD = new THREE.Vector3(0, 0, 1);

  /** Draws many copies of one model, grouped into map cells so hidden cells cost nothing. */
  const scatter = (
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    spots: Spot[],
    castShadow: boolean,
  ): void => {
    const cells = new Map<string, Spot[]>();
    spots.forEach((spot) => {
      const key = `${Math.floor(spot.x / CELL)}:${Math.floor(spot.z / CELL)}`;
      let list = cells.get(key);
      if (!list) {
        list = [];
        cells.set(key, list);
      }
      list.push(spot);
    });
    cells.forEach((list) => {
      const mesh = track(new THREE.InstancedMesh(geometry, material, list.length));
      list.forEach((s, i) => {
        posVec.set(s.x, heightAt(s.x, s.z) + (s.lift ?? 0), s.z);
        quaternion.setFromAxisAngle(UP, s.turn);
        scaleVec.setScalar(s.scale);
        mesh.setMatrixAt(i, matrix.compose(posVec, quaternion, scaleVec));
      });
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      // Bounds that cover every copy in the cell, so the renderer can tell when the whole cell is out of view.
      mesh.computeBoundingSphere();
      scene.add(mesh);
    });
  };

  const place = (geometry: THREE.BufferGeometry, x: number, z: number, scale: number, turn: number): THREE.Mesh => {
    const mesh = new THREE.Mesh(geometry, skin(geometry));
    mesh.position.set(x, heightAt(x, z), z);
    mesh.rotation.y = turn;
    mesh.scale.setScalar(scale);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  };

  /** One wing of a butterfly: a single triangle hinged along the body. */
  const flutterWing = (side: number): THREE.BufferGeometry => {
    const geometry = track(new THREE.BufferGeometry());
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.5, 0, 0, -0.5, side * 1.1, 0, 0.1], 3));
    return geometry;
  };

  /**
   * A ring of jagged hills seen from the inside: a wall of triangles whose top edge runs up and
   * down. There is no detail to it at all, only an outline, which is all a far-off range is.
   */
  const ridgeGeometry = (radius: number, height: number, seed: number): THREE.BufferGeometry => {
    const steps = 96;
    const points: number[] = [];
    const top = (i: number): number => {
      const a = (i / steps) * Math.PI * 2;
      // Two slow waves for the big shapes, then a jitter per point for the peaks.
      const shape = 0.55 + 0.25 * Math.sin(a * 3 + seed * 1.7) + 0.12 * Math.sin(a * 7 - seed) + 0.2 * (hash(i % steps, 300 + seed) - 0.5);
      return height * Math.max(0.2, shape);
    };
    for (let i = 0; i < steps; i++) {
      const a0 = (i / steps) * Math.PI * 2;
      const a1 = ((i + 1) / steps) * Math.PI * 2;
      const x0 = Math.cos(a0) * radius, z0 = Math.sin(a0) * radius;
      const x1 = Math.cos(a1) * radius, z1 = Math.sin(a1) * radius;
      // Two triangles per step, wound to face the middle of the ring.
      points.push(x0, 0, z0, x1, top(i + 1), z1, x1, 0, z1, x0, 0, z0, x0, top(i), z0, x1, top(i + 1), z1);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    return geometry;
  };

  const populate = (models: Models, sightlines: Sightline[]): void => {
    const g = (name: PropName): THREE.BufferGeometry => track(models.props[name]);
    SURFACES.forEach((surface, i) => {
      const map = models.textures[surface];
      if (!map) return;
      track(map);
      // Sharper where a wall or a roof is seen at a shallow angle.
      map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      // The texture is laid over the model's own colours: it only adds the boards, stones and shingles.
      skins[i] = track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, map }));
    });
    // True for a spot that would put a plant between a block of text and the people reading it.
    // A `reach` above zero is for trees, rocks and bushes, which are kept out of the whole wedge
    // and a little way behind the words. Grass only gets in the way close to the foot of the letters.
    const inSight = (x: number, z: number, reach: number): boolean =>
      sightlines.some((line) => {
        const t = alongSightline(line, x, z, reach);
        return t >= (reach ? 0 : line.low) && t <= 1 + (reach ? 5 : 1.5) / line.length;
      });

    // The name. Each letter is its own mesh so it can drop in, and hop, on its own.
    const baseY = heightAt(HERO.x, HERO.z) + 0.35;
    // The sun sits behind the name, so its white faces would be in shade and come out grey.
    // They are given a glow of their own, scaled by each face's colour so the dark sides stay dark.
    const nameMaterial = track(
      new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, emissive: '#ffffff', emissiveIntensity: 0.95 }),
    );
    nameMaterial.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= diffuseColor.rgb;',
      );
    };
    models.letters.forEach((letter) => {
      const mesh = new THREE.Mesh(track(letter.geometry), nameMaterial);
      mesh.scale.setScalar(LETTER_SCALE);
      mesh.position.set(HERO.x + letter.x * LETTER_SCALE * LETTER_SPACING, baseY, HERO.z);
      // The thin side faces pick up striped self-shadowing with the sun behind them, so the letters only cast.
      mesh.castShadow = true;
      // Kept out of sight until begin(), so the drop is not played behind the loading screen.
      mesh.visible = false;
      letterMeshes.push(mesh);
      letterRest.push(baseY);
      letterHop.push(-1);
      scene.add(mesh);
    });

    // Sample the camera's flight once, so trees can be kept out of its way. Always the
    // desktop route, so the forest is the same on every screen size.
    const flight: THREE.Vector3[] = [];
    buildView(1.6).legs.forEach((leg) => {
      for (let i = 0; i <= 40; i++) flight.push(leg.getPointAt(i / 40));
    });
    const nearFlight = (x: number, z: number, gap: number): boolean =>
      flight.some((p) => Math.hypot(p.x - x, p.z - z) < gap && p.y - heightAt(x, z) < 26);
    const clearings: { x: number; z: number; r: number }[] = [
      { x: HERO.x, z: HERO.z + 14, r: 46 },
      { x: CAMP.x + 4, z: CAMP.z + 6, r: 24 },
      { x: LAKE.x, z: LAKE.z, r: LAKE.radius * 1.9 },
      { x: TERRACE.x, z: TERRACE.z + 8, r: 38 },
      // The side trips each get open ground around their centrepiece.
      { x: EASEL.x, z: EASEL.z + 3, r: 17 },
      { x: CABIN.x, z: CABIN.z + 4, r: 18 },
      { x: LOOKOUT.x, z: LOOKOUT.z, r: 13 },
      { x: FALLS.x, z: FALLS.z + 9, r: 17 },
      { x: FIELD.x, z: FIELD.z, r: 18 },
    ];
    // Where the camera rests at each side trip. A tree right beside the lens would fill the screen.
    const lookouts = PLANTED_FOR.flatMap(([w, h]) => Object.values(buildPlaces(w / h)).map((trip) => trip.cam));
    const blocked = (x: number, z: number, reach: number): boolean =>
      clearings.some((c) => Math.hypot(c.x - x, c.z - z) < c.r) ||
      lookouts.some((p) => Math.hypot(p.x - x, p.z - z) < reach + 3) ||
      inSight(x, z, reach);

    // Trees: thick in the forest stretch, thinner everywhere else, none above the tree line.
    const pinesA: Spot[] = [];
    const pinesB: Spot[] = [];
    for (let i = 0; i < 2600; i++) {
      const x = (hash(i, 1) - 0.5) * 420;
      const z = 60 - hash(i, 2) * 600;
      const inForest = z < -140 && z > -330;
      if (hash(i, 3) > (inForest ? 0.92 : 0.2)) continue;
      const y = heightAt(x, z);
      if (y > 44 || y < WATER_Y + 1.2 || blocked(x, z, TREE_REACH) || nearFlight(x, z, 6) || nearPath(x, z, 4.5)) continue;
      const spot = { x, z, scale: 0.85 + hash(i, 4) * 0.9, turn: hash(i, 5) * Math.PI * 2 };
      (hash(i, 6) > 0.4 ? pinesA : pinesB).push(spot);
    }
    scatter(g('pine_a'), treeMaterial, pinesA, true);
    scatter(g('pine_b'), treeMaterial, pinesB, true);

    const rocks: Spot[] = [];
    const bushes: Spot[] = [];
    for (let i = 0; i < 520; i++) {
      const x = (hash(i, 11) - 0.5) * 380;
      const z = 60 - hash(i, 12) * 700;
      const y = heightAt(x, z);
      if (y < WATER_Y + 0.6 || blocked(x, z, BUSH_REACH) || nearFlight(x, z, 5) || nearPath(x, z, 3)) continue;
      if (y > 26 || hash(i, 13) > 0.6) {
        // Sunk into the ground a little so rocks do not look like they were dropped on top.
        rocks.push({ x, z, scale: 0.6 + hash(i, 14) * (y > 40 ? 3.4 : 1.4), turn: hash(i, 15) * 6.28, lift: -0.2 });
      } else {
        bushes.push({ x, z, scale: 0.7 + hash(i, 14) * 0.9, turn: hash(i, 15) * 6.28 });
      }
    }
    scatter(g('rock'), solid, rocks, true);
    scatter(g('bush'), bushMaterial, bushes, true);

    // Grass and flowers, only in the meadows the camera actually stops in. They do not cast
    // shadows: there are thousands of them and nobody would see the difference.
    const meadows = [
      { x: HERO.x, z: HERO.z + 16, r: 64, count: 1100 },
      { x: CAMP.x + 6, z: CAMP.z + 4, r: 46, count: 800 },
      { x: 2, z: -225, r: 55, count: 500 },
      { x: TERRACE.x, z: TERRACE.z + 6, r: 22, count: 260 },
      { x: EASEL.x, z: EASEL.z + 4, r: 22, count: 420 },
      { x: CABIN.x - 2, z: CABIN.z + 8, r: 22, count: 260 },
    ];
    const tufts: Spot[] = [];
    const blooms: Spot[] = [];
    // Where the camera stands at each stop. A blade right in front of the lens would fill half the screen.
    const stands = [
      ...buildView(1.6).legs.flatMap((leg) => [leg.getPointAt(0), leg.getPointAt(1)]),
      ...lookouts,
    ];
    const atLens = (x: number, z: number): boolean => stands.some((p) => Math.hypot(p.x - x, p.z - z) < 7);
    meadows.forEach((meadow, k) => {
      for (let i = 0; i < meadow.count; i++) {
        const angle = hash(i, 50 + k) * Math.PI * 2;
        // Square root spreads the points evenly over the disc instead of bunching them in the middle.
        const d = meadow.r * Math.sqrt(hash(i, 60 + k));
        const x = meadow.x + Math.cos(angle) * d;
        const z = meadow.z + Math.sin(angle) * d;
        const y = heightAt(x, z);
        const steep = Math.hypot(heightAt(x + 1, z) - y, heightAt(x, z + 1) - y) > 0.7;
        const underLetters = Math.abs(x - HERO.x) < 21 && Math.abs(z - HERO.z) < 2;
        const inCamp = Math.hypot(x - FIRE.x, z - FIRE.z) < 2.6 || Math.hypot(x - (CAMP.x - 3), z - (CAMP.z - 3)) < 4.6;
        // Nothing grows through the floor of the cabin or under the feet of the easel.
        // ...or through the ploughed field.
        const inYard =
          Math.hypot(x - CABIN.x, z - CABIN.z) < 7.5 || Math.hypot(x - EASEL.x, z - EASEL.z) < 3.2 ||
          (Math.abs(x - FIELD.x) < 13.5 && Math.abs(z - FIELD.z) < 8);
        if (steep || underLetters || inCamp || inYard || atLens(x, z) || inSight(x, z, 0)) continue;
        if (y < WATER_Y + 1 || nearPath(x, z, 1.4)) continue;
        const turn = hash(i, 70 + k) * Math.PI * 2;
        if (hash(i, 80 + k) > 0.86) blooms.push({ x, z, scale: 0.75 + hash(i, 90 + k) * 0.5, turn });
        else tufts.push({ x, z, scale: 1.1 + hash(i, 90 + k) * 1.1, turn });
      }
    });
    scatter(g('grass'), grassMaterial, tufts, false);
    scatter(g('flowers'), grassMaterial, blooms, false);

    // The footpath. The ground under it is already painted as worn earth (see groundColour);
    // on top go flagstones, and log steps wherever it climbs.
    const pathNormal = new THREE.Vector3();
    const pathTilt = new THREE.Quaternion();
    const slabs = [0, 1, 2].map((variant) => ({ geometry: track(slabGeometry(variant)), spots: [] as THREE.Matrix4[], tints: [] as number[] }));
    const logs: THREE.Matrix4[] = [];
    // Lays something flat on the ground mesh at a point, turned by `turn` about the ground's own normal.
    const layFlat = (x: number, z: number, lift: number, turn: number, sx: number, sy: number, sz: number): THREE.Matrix4 => {
      posVec.set(x, surfaceAt(x, z, pathNormal) + lift, z);
      pathTilt.setFromUnitVectors(UP, pathNormal);
      quaternion.setFromAxisAngle(UP, turn).premultiply(pathTilt);
      return new THREE.Matrix4().compose(posVec, quaternion, scaleVec.set(sx, sy, sz));
    };
    TRAIL_SAMPLES.forEach((p, i) => {
      const next = TRAIL_SAMPLES[Math.min(i + 1, TRAIL_SAMPLES.length - 1)];
      const before = TRAIL_SAMPLES[Math.max(i - 1, 0)];
      // Which way the path runs here, and the direction straight across it.
      const along = Math.atan2(next.x - before.x, next.z - before.z);
      const acrossX = Math.cos(along);
      const acrossZ = -Math.sin(along);
      const climb = Math.abs(heightAt(next.x, next.z) - heightAt(before.x, before.z)) / Math.max(0.01, next.distanceTo(before));

      // One big stone a stride, set a little to the left then a little to the right, the way
      // stepping stones are walked. A few are missing, so it does not look machine-made.
      if (hash(i, 43) < 0.9) {
        const side = (i % 2 ? 0.42 : -0.42) + (hash(i, 41) - 0.5) * 0.3;
        const size = 1.15 + hash(i, 44) * 0.5;
        const slab = slabs[Math.floor(hash(i, 47) * 3)];
        slab.spots.push(layFlat(
          p.x + acrossX * side + (hash(i, 42) - 0.5) * 0.2, p.z + acrossZ * side, 0.02, hash(i, 45) * 6.28,
          size, 0.85 + hash(i, 48) * 0.4, size * (0.8 + hash(i, 49) * 0.3),
        ));
        slab.tints.push(0.88 + hash(i, 46) * 0.24);
      }
      // Small ones fill the edges.
      if (hash(i, 51) < 0.55) {
        const side = (hash(i, 52) < 0.5 ? -1 : 1) * (1.05 + hash(i, 53) * 0.5);
        const size = 0.4 + hash(i, 54) * 0.35;
        const slab = slabs[Math.floor(hash(i, 55) * 3)];
        slab.spots.push(layFlat(p.x + acrossX * side, p.z + acrossZ * side, 0, hash(i, 56) * 6.28, size, 0.8, size));
        slab.tints.push(0.8 + hash(i, 57) * 0.25);
      }
      // A log across the path every other stride on the climbs, held by the hill behind it.
      if (climb > 0.24 && i % 2 === 0) logs.push(layFlat(p.x, p.z, 0.05, along + (hash(i, 58) - 0.5) * 0.12, 1, 1, 1));
    });
    slabs.forEach((slab) => {
      const mesh = track(new THREE.InstancedMesh(slab.geometry, solid, slab.spots.length));
      slab.spots.forEach((spot, i) => {
        mesh.setMatrixAt(i, spot);
        mesh.setColorAt(i, tint.setScalar(slab.tints[i]));
      });
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      scene.add(mesh);
    });
    const steps = track(new THREE.InstancedMesh(track(logStepGeometry()), solid, logs.length));
    logs.forEach((spot, i) => steps.setMatrixAt(i, spot));
    steps.receiveShadow = true;
    steps.castShadow = true;
    steps.computeBoundingSphere();
    scene.add(steps);

    // Camp: tent facing the camera, fire in front of it, signpost to one side.
    tent = place(g('tent'), CAMP.x, CAMP.z - 4, 1.5, 0.15);
    place(g('campfire'), FIRE.x, FIRE.z, 1.4, 0);
    signpost = place(g('signpost'), SIGNPOST.x, SIGNPOST.z, 1.5, -0.5);
    flame = place(g('flame'), FIRE.x, FIRE.z, 1.4, 0);
    // The flame glows on its own rather than being lit, and should not cast a shadow of itself.
    flame.material = track(new THREE.MeshBasicMaterial({ vertexColors: true }));
    flame.castShadow = false;

    // --- the side trips -------------------------------------------------------
    // A child of a model sits in that model's own units, so it is scaled and turned along with it.
    // Model files are Z-up and three.js is Y-up: a point (x, y, z) in the Blender script is (x, z, -y) here.
    const attach = (parent: THREE.Mesh, geometry: THREE.BufferGeometry, x: number, y: number, z: number): THREE.Mesh => {
      const mesh = new THREE.Mesh(geometry, skin(geometry));
      mesh.position.set(x, y, z);
      // Moving parts do not cast shadows: the shadow map is only redrawn when the camera moves.
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    // Windows with the lamps lit: unlit patches laid just over the glass, so they glow at dusk.
    const lamplight = track(new THREE.MeshBasicMaterial({ color: '#FFC76B' }));
    const windowPane = track(new THREE.PlaneGeometry(1, 1));
    const lit = (parent: THREE.Mesh, x: number, y: number, z: number, width: number, height: number): void => {
      const pane = new THREE.Mesh(windowPane, lamplight);
      pane.position.set(x, y, z);
      pane.scale.set(width, height, 1);
      parent.add(pane);
    };
    /** A point given in a model's own units, as a point in the world. */
    const worldPoint = (parent: THREE.Mesh, x: number, y: number, z: number): THREE.Vector3 => {
      parent.updateMatrixWorld(true);
      return parent.localToWorld(new THREE.Vector3(x, y, z));
    };

    // Design: a painter's easel on the knoll, far bigger than life, with a brush that paints by itself.
    const easel = place(g('easel'), EASEL.x, EASEL.z, EASEL_SET.scale, EASEL_SET.turn);
    brush = attach(easel, g('brush'), 0, 3.6, 1.1);
    [
      { x: -4.4, z: -3.6, turn: 0.4, tilt: 0.3, scale: 1.25 },
      { x: 7.8, z: -1.5, turn: 2.6, tilt: -0.3, scale: 1.05 },
    ].forEach((p) => {
      const pencil = place(g('pencil'), EASEL.x + p.x, EASEL.z + p.z, p.scale, p.turn);
      // Stuck in the ground point first, leaning over.
      pencil.rotation.z = p.tilt;
      pencil.position.y -= 0.15;
    });

    // Build: a log cabin still going up, with a hammer tapping away on the scaffold.
    const cabin = place(g('cabin'), CABIN.x, CABIN.z, CABIN_SET.scale, CABIN_SET.turn);
    hammer = attach(cabin, g('hammer'), 5.0, 4.05, 0.2);
    lit(cabin, 2.0, 1.9, 2.84, 0.9, 0.8);

    // Web apps: a watermill on the lake. The wheel and the two cogs on its front wall all turn together.
    const mill = place(g('mill'), MILL.x, MILL.z, MILL_SET.scale, MILL_SET.turn);
    wheel = attach(mill, g('wheel'), 3.9, 2.5, 0);
    wheel.scale.setScalar(1.28);
    [
      { x: -1.3, y: 3.5, size: 0.75, speed: 1 },
      // The small cog turns the other way, and faster by as much as it is smaller.
      { x: 0.03, y: 4.0, size: 0.5, speed: -1.5 },
    ].forEach((c) => {
      const cog = attach(mill, g('cog'), c.x, c.y, 2.4);
      cog.scale.setScalar(c.size);
      cogs.push({ mesh: cog, speed: c.speed });
    });
    lit(mill, 1.3, 3.5, 2.27, 0.8, 0.8);
    lit(mill, 0, 5.5, 2.72, 0.6, 0.6);

    // Care: a lookout tower on a shoulder of the mountain, its lamp always on.
    const lookout = place(g('lookout'), LOOKOUT.x, LOOKOUT.z, LOOKOUT_SET.scale, LOOKOUT_SET.turn);
    // Its own material, so the lamp can be made to blink without the windows of the cabin joining in.
    lanternLight = track(new THREE.MeshBasicMaterial({ color: '#FFC76B' }));
    const lantern = new THREE.Mesh(track(new THREE.BoxGeometry(3.94, 1.16, 3.94)), lanternLight);
    lantern.position.set(0, 10.72, 0);
    lookout.add(lantern);

    // Smoke: pale puffs that rise, swell, then shrink away to nothing. One set for the campfire,
    // one for the cabin's chimney and one for the lookout's stovepipe.
    smokeSources.push(
      new THREE.Vector3(FIRE.x, fireY + 1.3, FIRE.z),
      worldPoint(cabin, -1.6, 6.0, -3.1),
      worldPoint(lookout, 1.1, 13.5, -0.8),
    );
    smoke = track(new THREE.InstancedMesh(
      track(new THREE.IcosahedronGeometry(0.5, 0)),
      track(new THREE.MeshLambertMaterial({ color: '#DAD6CF', flatShading: true, transparent: true, opacity: 0.55 })),
      PUFFS * smokeSources.length,
    ));
    smoke.frustumCulled = false;
    scene.add(smoke);

    // --- wildlife -------------------------------------------------------------
    // Deer grazing. Each is its own copy of one rigged model (see deer.ts).
    [
      { x: 23, z: -17, turn: 2.3 },
      { x: 15, z: -232, turn: -0.9 },
      { x: 20, z: -239, turn: 0.6 },
    ].forEach((spot, i) => {
      const deer = createDeer(models.deer, solid, i * 2.4);
      deer.group.position.set(spot.x, heightAt(spot.x, spot.z), spot.z);
      deer.group.rotation.y = spot.turn;
      deer.group.scale.setScalar(1.5);
      scene.add(deer.group);
      herd.push(deer);
    });

    // Rabbits, each hopping round a small circle of its own.
    [
      { x: -15, z: 13, r: 2.6 },
      { x: 17, z: 20, r: 2.2 },
      { x: CAMP.x - 9, z: CAMP.z + 11, r: 2.4 },
      { x: EASEL.x + 9, z: EASEL.z + 9, r: 2 },
      { x: CABIN.x - 9, z: CABIN.z + 10, r: 2.4 },
    ].forEach((home, i) => {
      const mesh = new THREE.Mesh(g('rabbit'), skin(g('rabbit')));
      mesh.scale.setScalar(1.25);
      mesh.receiveShadow = true;
      scene.add(mesh);
      rabbits.push({ mesh, ...home, phase: i * 1.7, beat: i * 1.7 });
    });

    // A fox asleep by the fire.
    fox = place(g('fox'), FIRE.x + 2.3, FIRE.z + 1.1, 1.3, -0.6);

    // Ducks paddling round the middle of the lake.
    for (let i = 0; i < 3; i++) {
      const mesh = new THREE.Mesh(g('duck'), skin(g('duck')));
      mesh.scale.setScalar(1.15);
      scene.add(mesh);
      // Kept to the middle: the sailing boat goes round outside them.
      ducks.push({ mesh, r: 2.2 + i * 1.2, phase: i * 2.1 });
    }

    // A postbox at the summit, where the contact form is.
    postbox = place(g('postbox'), SUMMIT.x - 3.2, SUMMIT.z + 2.2, 1.5, 0.5);

    // Something of its own beside each project board: a surveyor's level for PropScribe, a stack
    // of parcels for Brandemic, a beehive and a washing line of merch for Merch Hive.
    (['survey', 'parcels', 'hive'] as const).forEach((name, i) => {
      const spot = boardSpot(i);
      // On the grass in front of the board, under the screenshot and a little to the left of
      // the middle. Out to one side it would be off the edge of the close-up, on a phone most of all.
      // The hive has a washing line running off to its right, so it stands further over.
      const across = i === 2 ? -2.8 : -0.9;
      const x = spot.x + Math.cos(spot.turn) * across + Math.sin(spot.turn) * 2.6;
      const z = spot.z - Math.sin(spot.turn) * across + Math.cos(spot.turn) * 2.6;
      const prop = place(g(name), x, z, 0.001, spot.turn - 0.3);
      prop.visible = false;
      projectProps.push(prop);
    });

    // Butterflies over the meadows: two triangles each, like the birds, but small, bright and never in a straight line.
    const flutterColours = ['#FFD84D', '#FFFFFF', '#F47FA4', '#8FD3FF', '#FF9A5C'];
    const swarms = [
      { x: EASEL.x, z: EASEL.z + 5, y: 1.6, spread: 11, count: 12 },
      { x: HERO.x - 10, z: HERO.z + 20, y: 1.4, spread: 16, count: 9 },
      { x: CAMP.x + 10, z: CAMP.z + 12, y: 1.4, spread: 12, count: 6 },
      { x: CABIN.x - 4, z: CABIN.z + 10, y: 1.4, spread: 9, count: 5 },
    ];
    swarms.forEach((swarm, k) => {
      for (let i = 0; i < swarm.count; i++) {
        const x = swarm.x + (hash(i, 200 + k) - 0.5) * 2 * swarm.spread;
        const z = swarm.z + (hash(i, 210 + k) - 0.5) * 2 * swarm.spread;
        flutterSeeds.push({
          x, y: heightAt(x, z) + swarm.y + hash(i, 220 + k) * 1.6, z,
          r: 1.2 + hash(i, 230 + k) * 2.2, phase: hash(i, 240 + k) * 6.28, speed: 0.5 + hash(i, 250 + k) * 0.5,
          size: 0.2 + hash(i, 260 + k) * 0.1, gate: -1,
        });
      }
    });
    // Bees round the hive. Much smaller and much quicker.
    const hive = projectProps[2];
    for (let i = 0; i < 7; i++) {
      flutterSeeds.push({
        x: hive.position.x, y: hive.position.y + 2.6 + hash(i, 270) * 1.2, z: hive.position.z,
        r: 0.7 + hash(i, 271) * 0.9, phase: hash(i, 272) * 6.28, speed: 2.4 + hash(i, 273) * 1.4, size: 0.07, gate: 2,
      });
    }
    const flutterMaterial = track(new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide }));
    flutterLeft = track(new THREE.InstancedMesh(flutterWing(-1), flutterMaterial, flutterSeeds.length));
    flutterRight = track(new THREE.InstancedMesh(flutterWing(1), flutterMaterial, flutterSeeds.length));
    flutterSeeds.forEach((seed, i) => {
      tint.set(seed.gate >= 0 ? '#F2B93B' : flutterColours[i % flutterColours.length]);
      flutterLeft?.setColorAt(i, tint);
      flutterRight?.setColorAt(i, tint);
    });
    flutterLeft.frustumCulled = false;
    flutterRight.frustumCulled = false;
    scene.add(flutterLeft, flutterRight);

    // Far-off hills in three ranges, each paler than the one in front. The fog does the fading:
    // the further a range is, the more of the horizon's colour it takes on.
    [
      { radius: 470, height: 78, colour: '#2F5F5A', seed: 1 },
      { radius: 600, height: 120, colour: '#3F6F78', seed: 2 },
      { radius: 760, height: 175, colour: '#5A8496', seed: 3 },
    ].forEach((range) => {
      // Drawn from both sides, so it does not matter which way round the wall was wound.
      const material = track(new THREE.MeshBasicMaterial({ color: range.colour, side: THREE.DoubleSide }));
      const mesh = new THREE.Mesh(track(ridgeGeometry(range.radius, range.height, range.seed)), material);
      mesh.position.set(0, -24, -300);
      scene.add(mesh);
      ridges.push({ material, base: new THREE.Color(range.colour) });
    });

    // A rowing boat on the lake. Bobbing would mean redrawing shadows every frame, so it casts none.
    boat = new THREE.Mesh(g('boat'), skin(g('boat')));
    boat.scale.setScalar(1.6);
    boat.position.set(BOAT.x, WATER_Y + 0.02, BOAT.z);
    boat.receiveShadow = true;
    scene.add(boat);

    // Work: three trail boards on the shelf, fanned slightly towards the camera.
    const textures = new THREE.TextureLoader();
    const picture = track(new THREE.PlaneGeometry(4.0, 2.25));
    const boardGeometry = g('board');
    BOARD_IMAGES.forEach((src, i) => {
      const spot = boardSpot(i);
      const board = place(boardGeometry, spot.x, spot.z, BOARD_SCALE, spot.turn);
      const texture = track(textures.load(src));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
      // Unlit and not tone mapped, so the screenshots keep their real colours whatever the sky is doing.
      const screen = new THREE.Mesh(picture, track(new THREE.MeshBasicMaterial({ map: texture, toneMapped: false })));
      screen.position.set(0, 2.5, 0.07);
      board.add(screen);
      boards.push(board);
      screens.push(screen);
    });

    // Contact: flag on the summit and a paper plane circling it.
    const flag = place(g('flag'), SUMMIT.x, SUMMIT.z, 1.6, 0.6);
    paperPlane = new THREE.Mesh(g('plane'), solid);
    paperPlane.scale.setScalar(2.4);
    scene.add(paperPlane);

    // Hot-air balloons hanging in the sky: two seen from the hill, one by the mountain, one for the summit view.
    const balloonA = g('balloon_a');
    const balloonB = g('balloon_b');
    [
      { geometry: balloonA, x: -64, y: 42, z: -150, s: 2.4 },
      { geometry: balloonB, x: -128, y: 42, z: -270, s: 2.2 },
      { geometry: balloonB, x: 75, y: 120, z: -400, s: 3 },
      { geometry: balloonA, x: -130, y: 112, z: -540, s: 2.5 },
    ].forEach((b) => {
      const mesh = new THREE.Mesh(b.geometry, solid);
      mesh.scale.setScalar(b.s);
      scene.add(mesh);
      balloons.push({ mesh, x: b.x, y: b.y, z: b.z, s: b.s });
    });

    // Birds: each one is two triangles, a left and a right wing, that flap about the body.
    const wing = (side: number): THREE.BufferGeometry => {
      const geometry = track(new THREE.BufferGeometry());
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.32, 0, 0, -0.3, side * 1.35, 0, -0.12], 3));
      return geometry;
    };
    const birdMaterial = track(new THREE.MeshBasicMaterial({ color: '#2E3338', side: THREE.DoubleSide }));
    const flocks = [
      { cx: 12, cy: 30, cz: -128, r: 36, count: 7, speed: 0.33 },
      { cx: 40, cy: 36, cz: -60, r: 34, count: 5, speed: -0.28 },
      { cx: -20, cy: 60, cz: -330, r: 48, count: 6, speed: 0.24 },
    ];
    flocks.forEach((flock, k) => {
      for (let i = 0; i < flock.count; i++) {
        birdSeeds.push({
          cx: flock.cx, cy: flock.cy + (hash(i, 100 + k) - 0.5) * 6, cz: flock.cz,
          r: flock.r + (hash(i, 110 + k) - 0.5) * 10, phase: hash(i, 120 + k) * 1.3, speed: flock.speed,
        });
      }
    });
    wingsLeft = track(new THREE.InstancedMesh(wing(-1), birdMaterial, birdSeeds.length));
    wingsRight = track(new THREE.InstancedMesh(wing(1), birdMaterial, birdSeeds.length));
    wingsLeft.frustumCulled = false;
    wingsRight.frustumCulled = false;
    scene.add(wingsLeft, wingsRight);

    // Clouds drift slowly sideways and wrap round when they leave the map.
    for (let i = 0; i < 22; i++) {
      cloudSeeds.push({
        x: (hash(i, 21) - 0.5) * 700, y: 62 + hash(i, 22) * 95, z: 40 - hash(i, 23) * 720,
        s: 3.5 + hash(i, 24) * 6, speed: 0.6 + hash(i, 25) * 1.2,
      });
    }
    // Emissive so the undersides pick up the sky colour instead of going grey-green from the ground bounce.
    cloudMaterial = track(new THREE.MeshLambertMaterial({
      vertexColors: true, flatShading: true, emissive: '#ffffff', emissiveIntensity: 0.4,
    }));
    clouds = track(new THREE.InstancedMesh(g('cloud'), cloudMaterial, cloudSeeds.length));
    clouds.frustumCulled = false;
    scene.add(clouds);

    // Points draw as hard squares by default. A small radial gradient turns each one into a soft round dot.
    const dot = document.createElement('canvas');
    dot.width = dot.height = 32;
    const ctx = dot.getContext('2d');
    if (ctx) {
      const glow = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
      glow.addColorStop(0, 'rgba(255,255,255,1)');
      glow.addColorStop(0.4, 'rgba(255,255,255,0.6)');
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, 32, 32);
    }
    const dotTexture = track(new THREE.CanvasTexture(dot));

    // Fireflies hanging in the forest air. A nod to the point-cloud idea from the mock-ups.
    const fireflySpots = new Float32Array(320 * 3);
    for (let i = 0; i < 320; i++) {
      let x = (hash(i, 31) - 0.5) * 90;
      const z = -160 - hash(i, 32) * 130;
      // Keep them out of a strip down the middle near the skills stop, where one would sit right on the lens as a big blob.
      if (Math.abs(x - 5) < 14 && Math.abs(z + 205) < 22) x += x < 5 ? -16 : 16;
      fireflySpots.set([x, heightAt(x, z) + 1 + hash(i, 33) * 9, z], i * 3);
    }
    const fireflyGeometry = track(new THREE.BufferGeometry());
    fireflyGeometry.setAttribute('position', new THREE.BufferAttribute(fireflySpots, 3));
    fireflies = new THREE.Points(fireflyGeometry, track(new THREE.PointsMaterial({
      map: dotTexture, color: '#FFF2A8', size: 0.55, sizeAttenuation: true, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })));
    scene.add(fireflies);

    // Snow drifting down around the summit.
    const flakes = new Float32Array(500 * 3);
    for (let i = 0; i < 500; i++) {
      flakes.set([
        SUMMIT.x + (hash(i, 131) - 0.5) * 110, SUMMIT.y - 25 + hash(i, 132) * 65, SUMMIT.z + (hash(i, 133) - 0.5) * 110,
      ], i * 3);
      snowSpeeds.push(1.6 + hash(i, 134) * 2.2);
    }
    const snowGeometry = track(new THREE.BufferGeometry());
    snowGeometry.setAttribute('position', new THREE.BufferAttribute(flakes, 3));
    snow = new THREE.Points(snowGeometry, track(new THREE.PointsMaterial({
      map: dotTexture, color: '#ffffff', size: 0.5, sizeAttenuation: true, transparent: true, opacity: 0.9, depthWrite: false,
    })));
    // The flakes move every frame, so the bounds worked out from their first positions would go stale.
    snow.frustumCulled = false;
    snow.visible = false;
    scene.add(snow);

    // The waterfall under the work terrace. The rock is a model; the water is drawn here, and is
    // hung on the rock so it turns and scales with it.
    const fallsRock = place(g('waterfall'), FALLS.x, FALLS.z, FALLS_SET.scale, FALLS_SET.turn);
    // Sunk a little: the hillside is steeper on one side of it than the other.
    // Stood a little proud of the ground. The model's pool is sunk below its own origin: this
    // keeps the water above the grass, and leaves the ring of stones only just clear of it.
    fallsRock.position.y += FALLS_LIFT;
    // Bare rock gets the crag's material; the den's furniture keeps its own.
    fallsRock.material = skins.map((material, i) => (i === 0 ? crag : material));
    // The ground does not cast shadows, so the mountain's rock is never in its own shade. The
    // crag was, for most of the day, which was the other half of why it looked like another stone.
    fallsRock.receiveShadow = false;
    falls = track(createWaterfall({
      lip: new THREE.Vector3(0, 11.8, 0.8), width: 3, pool: new THREE.Vector3(0, -0.12, 4.6), poolRadius: 3.8,
    }));
    fallsRock.add(falls.group);

    // The stream that feeds it: it wells up among stones in the channel on top of the rock and
    // runs out over the lip. Without it the water began at the lip, out of dry rock. It is
    // kept short on purpose. The work text stands on top of the falls, and white words with
    // running water behind them could not be read.
    // Rows are [how far back from the face, half its width], in the rock model's own measure.
    const SPRING = 8.2;
    const banks: { left: THREE.Vector3; right: THREE.Vector3 }[] = [];
    for (let back = SPRING; back >= -0.76; back -= 0.64) {
      const half = 0.62 + 0.55 * smoothstep((SPRING - back) / 5);
      // Level behind the stones of the lip, which stand a little proud of the channel's bed,
      // then following the bed as it climbs towards the back of the rock.
      const y = Math.max(11.88, 11.77 + 0.042 * back);
      banks.push({ left: new THREE.Vector3(-half, y, -back), right: new THREE.Vector3(half, y, -back) });
    }
    stream = track(createStream(banks));
    fallsRock.add(stream.mesh);
    // The stones it rises under, sat down into the channel.
    ([[0.1, SPRING + 0.5, 1.5], [-1.15, SPRING - 0.3, 1.05], [1.2, SPRING - 0.1, 1.15]] as const).forEach(([across, back, size], i) => {
      const x = FALLS.x + (across * Math.cos(FALLS_SET.turn) - back * Math.sin(FALLS_SET.turn)) * FALLS_SET.scale;
      const z = FALLS.z - (across * Math.sin(FALLS_SET.turn) + back * Math.cos(FALLS_SET.turn)) * FALLS_SET.scale;
      place(g('rock'), x, z, size, hash(i, 91) * 6.28).position.y = fallsRock.position.y + 11.55 * FALLS_SET.scale;
    });
    // The lantern on the desk in the den. Dim behind the water, bright once the curtain parts.
    denLight = new THREE.PointLight('#FFC873', 0, 16, 1.6);
    // Just over the glass of the lantern in the model.
    denLight.position.set(-0.1, 1.3, -4.1);
    fallsRock.add(denLight);

    // --- more life ---------------------------------------------------------------
    // Sheep on the hill, a few either side of the name.
    const pasture: [number, number][] = [[-22, -6], [-27, -11], [-18, -1], [-29, -2], [26, -19], [31, -24], [22, -13]];
    pasture.forEach(([x, z], i) => {
      const mesh = new THREE.Mesh(g('sheep'), skin(g('sheep')));
      mesh.scale.setScalar(1.15 + hash(i, 201) * 0.25);
      scene.add(mesh);
      flock.push({ mesh, x, z, r: 1.4 + hash(i, 202) * 1.4, beat: hash(i, 203) * 9 });
    });
    // The van that brought everything, parked on the hill where the trail starts.
    van = place(g('van'), 21, 9, 1.3, -0.75);
    // ...and whoever drove it here, about to set off.
    hiker = createHiker(models.hiker, solid);
    scene.add(hiker.group);

    // Round the camp: somewhere to sit by the fire, and a picnic down by the water.
    place(g('campseat'), FIRE.x, FIRE.z - 3.5, 1.3, 0.15);
    const picnic = place(g('picnic'), 8, -107.5, 1.2, 0.5);
    // A kite, tied to the picnic basket and left to fly itself.
    kite = new THREE.Mesh(g('kite'), skin(g('kite')));
    kite.scale.setScalar(1.6);
    scene.add(kite);
    kitePeg.set(picnic.position.x + 1.2, picnic.position.y + 0.3, picnic.position.z - 0.6);
    // High over the far shore: low enough to stay under the page's menu when seen from the camp.
    kiteHome.set(14, picnic.position.y + 11, -127);
    kiteString = new THREE.Line(
      track(new THREE.BufferGeometry().setFromPoints(Array.from({ length: 12 }, () => new THREE.Vector3()))),
      track(new THREE.LineBasicMaterial({ color: '#F4F1E6' })),
    );
    // Its points move every frame, so the bounds worked out from the first ones would go stale.
    kiteString.frustumCulled = false;
    scene.add(kiteString);

    // The lake. How far out from the middle the water is deep enough to float something, in a direction.
    const shore = (angle: number): number => {
      let r = 3;
      while (r < 16 && heightAt(LAKE.x + Math.cos(angle) * (r + 0.5), LAKE.z + Math.sin(angle) * (r + 0.5)) < WATER_Y - 0.3) r += 0.5;
      return r;
    };
    // Lily pads in the shallows, mostly on the side the camp looks at. Two to a clump.
    const clumps = [1.65, 1.95, 2.25, 2.6, 2.95, 3.4, 0.5, 1.05, 5.8];
    const lilies = track(new THREE.InstancedMesh(g('lily'), skin(g('lily')), clumps.length * 2));
    clumps.forEach((angle, i) => {
      for (let k = 0; k < 2; k++) {
        const a = angle + k * 0.11;
        const r = shore(a) - 0.6 - k * 0.9 - hash(i, 210 + k) * 0.4;
        posVec.set(LAKE.x + Math.cos(a) * r, WATER_Y + 0.02, LAKE.z + Math.sin(a) * r);
        quaternion.setFromAxisAngle(UP, hash(i, 212 + k) * 6.28);
        lilies.setMatrixAt(i * 2 + k, matrix.compose(posVec, quaternion, scaleVec.setScalar(0.9 + hash(i, 214 + k) * 0.5)));
        if (k === 0) lilyPads.push(posVec.clone());
      }
    });
    lilies.computeBoundingSphere();
    scene.add(lilies);
    frog = new THREE.Mesh(g('frog'), skin(g('frog')));
    frog.scale.setScalar(1.3);
    scene.add(frog);
    // Two fish, which is enough for there always to be one about to jump.
    fish = track(new THREE.InstancedMesh(g('fish'), skin(g('fish')), 2));
    fish.frustumCulled = false;
    scene.add(fish);
    sailboat = new THREE.Mesh(g('sailboat'), skin(g('sailboat')));
    sailboat.scale.setScalar(0.8);
    scene.add(sailboat);
    nessie = new THREE.Mesh(g('nessie'), skin(g('nessie')));
    nessie.scale.setScalar(1.1);
    nessie.visible = false;
    scene.add(nessie);

    // The summit: someone built a snowman, and left a telescope pointing at the sunset.
    snowman = place(g('snowman'), SUMMIT.x + 8, SUMMIT.z + 7, 1.4, 0.6);
    const telescope = place(g('telescope'), SUMMIT.x + 12, SUMMIT.z + 4, 1.3, -2.47);
    // On the drawn ground under its lowest leg. Near the rim of the flat top that is a little
    // under the smooth shape place() uses, which left the tripod's feet off the snow.
    telescope.position.y = Math.min(
      ...[0, 1, 2, 3].map((i) => surfaceAt(telescope.position.x + Math.cos(i * 1.57) * 0.7, telescope.position.z + Math.sin(i * 1.57) * 0.7)),
    );

    // An owl on the lookout's rail. Its head is a part of its own, so it can turn right round.
    const owl = attach(lookout, g('owl'), 3.5, 10.25, 3.5);
    owl.rotation.y = 0.6;
    owlHead = attach(owl, g('owl_head'), 0, 0.62, 0);

    // A cable car up the east side of the mountain, well clear of the trail.
    const cableFrom = new THREE.Vector3(72, 0, -350);
    const cableTo = new THREE.Vector3(36, 0, -450);
    cableTurn = Math.atan2(cableTo.x - cableFrom.x, cableTo.z - cableFrom.z);
    cableAcross.set(Math.cos(cableTurn), 0, -Math.sin(cableTurn));
    const PYLONS = 5;
    for (let i = 0; i < PYLONS; i++) {
      posVec.lerpVectors(cableFrom, cableTo, i / (PYLONS - 1));
      const pylon = place(g('pylon'), posVec.x, posVec.z, PYLON_SCALE, cableTurn);
      // Sunk a little, so the downhill feet still reach the slope.
      pylon.position.y -= 0.4;
      // The model's crossarm is nine units up.
      cableTops.push(new THREE.Vector3(posVec.x, pylon.position.y + 9 * PYLON_SCALE, posVec.z));
    }
    const cableMaterial = track(new THREE.LineBasicMaterial({ color: '#2E3238' }));
    [-1, 1].forEach((side) => {
      // The sheaves are 1.2 out from the middle of the crossarm: one cable each side.
      const cable = new THREE.Line(
        track(new THREE.BufferGeometry().setFromPoints(
          cableTops.map((top) => top.clone().addScaledVector(cableAcross, side * 1.2 * PYLON_SCALE)),
        )),
        cableMaterial,
      );
      scene.add(cable);
      const mesh = new THREE.Mesh(g('gondola'), skin(g('gondola')));
      mesh.scale.setScalar(1.25);
      scene.add(mesh);
      gondolas.push({ mesh, side, phase: side > 0 ? 0 : Math.PI });
    });

    // Way markers along the trail, on alternate sides, wherever they would not stand in front of any words.
    TRAIL_SAMPLES.forEach((p, i) => {
      if (i % 38 !== 19) return;
      const next = TRAIL_SAMPLES[Math.min(i + 1, TRAIL_SAMPLES.length - 1)];
      const along = Math.atan2(next.x - p.x, next.z - p.z);
      const side = Math.floor(i / 38) % 2 ? 2.5 : -2.5;
      const x = p.x + Math.cos(along) * side;
      const z = p.z - Math.sin(along) * side;
      if (!blocked(x, z, 1.5)) waymarks.push(place(g('waymark'), x, z, 1.25, along));
    });

    // The saucer and its beam, out of sight until the sun is switched off.
    ufo = new THREE.Mesh(g('ufo'), skin(g('ufo')));
    ufo.scale.setScalar(1.7);
    ufo.visible = false;
    scene.add(ufo);
    ufo.add(new THREE.Mesh(
      track(new THREE.ConeGeometry(2.2, 9, 12, 1, true).translate(0, -4.5, 0)),
      track(new THREE.MeshBasicMaterial({
        color: '#FFF3A6', transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide, fog: false,
      })),
    ));

    // A shooting star: a sliver with its head at the origin and its tail trailing behind.
    const streak = new THREE.Shape();
    streak.moveTo(0, 0.5);
    streak.lineTo(0, -0.5);
    streak.lineTo(-1, 0);
    shootingStar = new THREE.Mesh(
      track(new THREE.ShapeGeometry(streak)),
      track(new THREE.MeshBasicMaterial({ color: '#FFF8D6', fog: false, depthTest: false, toneMapped: false, side: THREE.DoubleSide })),
    );
    shootingStar.renderOrder = 10;
    shootingStar.visible = false;
    scene.add(shootingStar);

    // --- easter eggs ----------------------------------------------------------
    bursts = track(createBursts(scene));
    // Where something is right now, a little above its feet, for working out what a click landed on.
    const over = (thing: THREE.Object3D, lift: number) => (out: THREE.Vector3): THREE.Vector3 => {
      thing.getWorldPosition(out);
      out.y += lift;
      return out;
    };
    if (fox) secrets.add('home-fox', 1.8, over(fox, 0.6));
    rabbits.forEach((rabbit, i) => secrets.add('home-rabbit', 1.4, over(rabbit.mesh, 0.6), i));
    herd.forEach((deer, i) => secrets.add('home-deer', 2.8, over(deer.group, 2.4), i));
    ducks.forEach((duck, i) => secrets.add('home-duck', 1.3, over(duck.mesh, 0.4), i));
    secrets.add('home-fire', 1.7, (out) => out.set(FIRE.x, fireY + 1, FIRE.z));
    if (tent) secrets.add('home-tent', 3, over(tent, 2));
    if (signpost) secrets.add('home-signpost', 2.3, over(signpost, 3.2));
    if (boat) secrets.add('home-boat', 2.8, over(boat, 0.6));
    if (wheel) secrets.add('home-mill', 4.4, over(wheel, 0));
    secrets.add('home-easel', 4.6, over(easel, 4.6));
    secrets.add('home-cabin', 5.5, over(cabin, 3.2));
    secrets.add('home-lookout', 5.5, over(lookout, 16));
    // The model stands on its basket, 10.5 tall: the envelope is the top two thirds of it.
    balloons.forEach((balloon, i) => secrets.add('home-balloon', balloon.s * 3.8, over(balloon.mesh, balloon.s * 6.8), i));
    if (postbox) secrets.add('home-postbox', 1.8, over(postbox, 2.2));
    secrets.add('home-flag', 2.6, over(flag, 4.5));
    // Not secrets, but just as good at standing in front of the walker.
    solids.add('seat', 2.6, (out) => out.set(FIRE.x, heightAt(FIRE.x, FIRE.z - 3.5) + 1, FIRE.z - 3.5));
    boards.forEach((board) => solids.add('board', 4.6, over(board, 2.5 * BOARD_SCALE)));
    // The whole face of the fall. Clicking it parts the water and leads to the den behind.
    secrets.add('home-waterfall', 4.5 * FALLS_SET.scale, over(fallsRock, 6 * FALLS_SET.scale));
    if (hiker) secrets.add('home-hiker', 2.3, over(hiker.group, 1.6));
    flock.forEach((one, i) => secrets.add('home-sheep', 1.5, over(one.mesh, 0.8), i));
    if (van) secrets.add('home-van', 3.2, over(van, 1.6));
    if (kite) secrets.add('home-kite', 2.4, over(kite, 0));
    if (frog) secrets.add('home-frog', 0.9, over(frog, 0.2));
    if (snowman) secrets.add('home-snowman', 2, over(snowman, 1.7));
    secrets.add('home-telescope', 1.6, over(telescope, 1.4));
    if (owlHead) secrets.add('home-owl', 1.3, over(owlHead, 0.3));
    // A cabin hangs from its grip on the cable, so the middle of it is well below its origin.
    gondolas.forEach((car, i) => secrets.add('home-gondola', 2.6, over(car.mesh, -2), i));
    // Each way marker turns the year on by a season.
    waymarks.forEach((mark, i) => secrets.add('home-season', 1.5, over(mark, 1.2), i));
    extras = createExtras({
      scene, g, skin, place, track, secrets, bursts, blocked,
      play: (name, volume) => options.sound?.play(name, volume),
      still: options.reducedMotion,
      pushes: options.data?.pushes ?? [],
      flags: options.data?.flags ?? [],
      complete: countFound(SECRETS) === SECRETS.length,
    });
    // Only there to be clicked while it is out.
    secrets.add('home-ufo', 5.5, (out) => (ufo?.visible ? out.copy(ufo.position) : out.set(0, -1e5, 0)));

    // A star with four long points and four short ones between them, like a glint drawn in a cartoon.
    const star = new THREE.Shape();
    for (let i = 0; i < 16; i++) {
      const radius = i % 4 === 0 ? 1 : i % 4 === 2 ? 0.4 : 0.13;
      const angle = (i / 16) * Math.PI * 2;
      if (i === 0) star.moveTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
      else star.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
    }
    // Never fogged or hidden: it marks a point far off in the haze, which is exactly where fog is thickest.
    glint = new THREE.Mesh(
      track(new THREE.ShapeGeometry(star)),
      track(new THREE.MeshBasicMaterial({ color: '#FFF8D6', fog: false, depthTest: false, toneMapped: false })),
    );
    glint.renderOrder = 10;
    glint.visible = false;
    scene.add(glint);

    // The festival's balloons, kept out of sight until it is set off.
    const festivalGeometry = g('balloon_b');
    festival = track(new THREE.InstancedMesh(festivalGeometry, skin(festivalGeometry), FESTIVAL));
    for (let i = 0; i < FESTIVAL; i++) {
      // Instance colours multiply the model's own, so pale tints keep the stripes and only shift the hue.
      festival.setColorAt(i, tint.set(['#FFFFFF', '#FFD3DC', '#D2F0FF', '#FFF1B8', '#D9FFDF'][i % 5]));
    }
    festival.frustumCulled = false;
    festival.visible = false;
    scene.add(festival);

    shadowDirty = true;
  };

  /** 1 at the moment something happens, easing down to 0 over `span` seconds. */
  const fading = (age: number, span: number): number => (age >= span ? 0 : 1 - smoothstep(age / span));

  /** True when the ground stands between two points, so a click cannot reach something over the hill. */
  const hiddenByGround = (from: THREE.Vector3, to: THREE.Vector3): boolean => {
    for (let i = 1; i < 10; i++) {
      posVec.lerpVectors(from, to, i / 10);
      if (heightAt(posVec.x, posVec.z) > posVec.y + 0.4) return true;
    }
    return false;
  };

  /** True when a ray comes down on the lake's open water, and where. */
  const onWater = (ray: THREE.Ray, out: THREE.Vector3): boolean => {
    if (ray.direction.y >= -0.01) return false;
    ray.at((WATER_Y - ray.origin.y) / ray.direction.y, out);
    return (
      Math.hypot(out.x - LAKE.x, out.z - LAKE.z) < LAKE.radius &&
      heightAt(out.x, out.z) < WATER_Y - 0.5 &&
      !hiddenByGround(ray.origin, out.clone().setY(WATER_Y + 0.5))
    );
  };

  /**
   * How good a place a point of the walker's route is to stand in, from where the camera is now.
   * Higher is better, and -Infinity means "cannot be seen from here". The best spots are a
   * comfortable distance off, to the right of the words on a wide screen and above them on a
   * phone, and never behind any text.
   */
  const hikerScore = (distance: number): number => {
    if (!hiker) return -Infinity;
    hiker.point(distance, posVec);
    // About chest height, so a walker whose feet are just under the edge of the screen does not count.
    posVec.y = heightAt(posVec.x, posVec.z) + 1.6;
    const far = posVec.distanceTo(camera.position);
    if (far < 11 || far > 140) return -Infinity;
    scaleVec.copy(posVec).project(camera);
    if (scaleVec.z > 1 || Math.abs(scaleVec.x) > 0.86 || scaleVec.y < -0.8 || scaleVec.y > 0.7) return -Infinity;
    const tall = camera.aspect < 1;
    const dx = scaleVec.x - (tall ? 0 : 0.32);
    const dy = scaleVec.y - (tall ? 0.1 : -0.22);
    let score = -Math.abs(Math.log(far / 30)) * 1.1 - (dx * dx + dy * dy);
    // A margin round the words, wider than the walker is.
    if (textRects.some(([l, r, b, t]) => scaleVec.x > l - 0.09 && scaleVec.x < r + 0.09 && scaleVec.y > b - 0.2 && scaleVec.y < t + 0.06)) score -= 4;
    return score;
  };

  /** Sends the walker to the best place on their route that the camera can see. */
  const pickHikerGoal = (): void => {
    if (!hiker) return;
    textRects.length = 0;
    labels.forEach((label, i) => {
      if (!shown[i]) return;
      const anchor = anchors[i];
      const rect: [number, number, number, number] = [1, -1, 1, -1];
      // The four corners of the block of text, each put through the camera.
      for (let corner = 0; corner < 4; corner++) {
        posVec
          .set(((corner & 1) - 0.5) * label.textWidth, ((corner >> 1) - 0.5) * label.textHeight, 0)
          .multiplyScalar(anchor.unit)
          .applyQuaternion(anchor.quaternion)
          .add(anchor.position)
          .project(camera);
        rect[0] = Math.min(rect[0], posVec.x);
        rect[1] = Math.max(rect[1], posVec.x);
        rect[2] = Math.min(rect[2], posVec.y);
        rect[3] = Math.max(rect[3], posVec.y);
      }
      textRects.push(rect);
    });

    // Where they are heading already gets a head start, so they do not dither between two spots
    // that are about as good as each other.
    const current = hikerScore(hikerGoal) + 0.2;
    let best = current;
    let bestAt = hikerGoal;
    for (let d = 0; d <= hiker.length; d += 2.5) {
      const score = hikerScore(d);
      if (score <= best) continue;
      // Last, because it is the dear one: is there a hill, a tent or a signpost in the way?
      hiker.point(d, posVec);
      posVec.y = heightAt(posVec.x, posVec.z) + 1.6;
      const chest = posVec.clone();
      if (hiddenByGround(camera.position, chest)) continue;
      sightRay.origin.copy(camera.position);
      sightRay.direction.subVectors(chest, camera.position).normalize();
      // Anything clickable is a thing with a size and a place, which is all this needs to know.
      const reach = chest.distanceTo(camera.position) - 1.5;
      const inFront = secrets.pick(sightRay, reach, () => false);
      if ((inFront && inFront.id !== 'home-hiker') || solids.pick(sightRay, reach, () => false)) continue;
      best = score;
      bestAt = d;
    }
    // Nothing on the route is in the picture (halfway up the climb the camera looks at bare
    // rock). Head for whichever point is nearest to the edge of the picture, so they are already
    // there when the trail comes back into view.
    if (best === -Infinity) {
      let nearest = Infinity;
      for (let d = 0; d <= hiker.length; d += 2.5) {
        hiker.point(d, posVec);
        posVec.y = heightAt(posVec.x, posVec.z) + 1.6;
        const far = posVec.distanceTo(camera.position);
        posVec.project(camera);
        if (posVec.z > 1) continue;
        // Off the edge of the screen counts for more than being a long way off.
        const off = Math.max(Math.abs(posVec.x), Math.abs(posVec.y)) + far / 400;
        if (off < nearest) {
          nearest = off;
          bestAt = d;
        }
      }
    }
    hikerGoal = bestAt;
  };

  /** Puts the number of secrets found so far into the scene's text. Kept short: it has to fit one line on a phone. */
  const showSecretCount = (): void => {
    const found = countFound(SECRETS);
    const text =
      found === 0
        ? `${SECRETS.length} hidden secrets to find`
        : found === SECRETS.length
          ? `found all ${found} secrets. nice.`
          : `${found} of ${SECRETS.length} secrets found`;
    labels.forEach((label) => label.type('secrets', text));
    toast?.type('secrets', text);
  };

  /** Sets a secret off. The first time, the count pops up over it. */
  const reveal = (id: SecretId, index: number, point: THREE.Vector3, time: number): void => {
    secrets.trigger(id, index, time);
    if (!findEgg(id)) return;
    options.sound?.play('find');
    showSecretCount();
    toastAt.copy(point);
    toastUntil = time + TOAST_TIME;
    // Words still up about some other thing would sit right where this goes. They make way.
    if (captionAt.distanceTo(point) > 1) captionUntil = -1;
    // That was the last one: out comes the cup, and the balloons go up.
    if (countFound(SECRETS) === SECRETS.length) {
      extras?.award(time);
      options.sound?.play('all');
      festivalDue = true;
    }
  };

  /** Pops a few words up over a point in the world. Long ones stay up longer. */
  const say = (words: string, point: THREE.Vector3, time: number): void => {
    caption?.type('caption', words);
    captionAt.copy(point);
    captionUntil = time + 2.6 + words.length * 0.05;
  };

  /** A shooting star across the top of whatever is being looked at, right to left and falling. */
  const shoot = (time: number): void => {
    const ahead = camera.getWorldDirection(posVec).multiplyScalar(220);
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    starFrom.copy(camera.position).add(ahead).addScaledVector(right, 95).addScaledVector(UP, 85);
    starTo.copy(camera.position).add(ahead).addScaledVector(right, -70).addScaledVector(UP, 40);
    starAt = time;
  };

  const startFestival = (time: number): void => {
    festivalAt = time;
    // Let off around whatever is being looked at, so it fills the view wherever the visitor is.
    festivalFrom.copy(camLook);
    reveal('home-festival', 0, camLook, time);
  };

  /** What happens straight away when something is clicked. The rest is played from its age, in update(). */
  const react = (hit: Hit, time: number): void => {
    const lively = !options.reducedMotion;
    if (hit.id === 'home-fox' && lively) bursts?.hearts(posVec.copy(hit.point).setY(hit.point.y + 1.2), 4);
    if (hit.id === 'home-fire' && lively) bursts?.sparks(hit.point, ['#FFD27A', '#FF9A3C', '#FF6A2B'], 34, 4.2);
    if (hit.id === 'home-balloon') {
      if (lively) bursts?.sparks(hit.point, CONFETTI, 46, 9);
      balloonsPopped += 1;
      // Pop enough of them and the rest of the fleet turns up. Phones have no keyboard for the cheat code.
      if (balloonsPopped % 3 === 0) festivalDue = true;
    }
    if (hit.id === 'home-flag') fireworks = 0;
    if (hit.id === 'home-postbox') launchPlane();
    if (hit.id === 'home-waterfall') options.onVisit?.('now');
    if (hit.id === 'home-hiker' && lively) bursts?.hearts(posVec.copy(hit.point).setY(hit.point.y + 2.4), 3);
    if (hit.id === 'home-sheep' && lively) bursts?.hearts(posVec.copy(hit.point).setY(hit.point.y + 1.4), 2);
    if (hit.id === 'home-van' && lively) bursts?.sparks(hit.point, ['#FFD84D', '#FFFFFF', '#8FD3FF'], 16, 4.5);
    if (hit.id === 'home-snowman' && lively) bursts?.sparks(hit.point, ['#FFFFFF', '#E6F1FA'], 30, 5);
    if (hit.id === 'home-frog' && lively) bursts?.sparks(hit.point, ['#BFE6FF', '#FFFFFF'], 14, 3.5);
    if (hit.id === 'home-ufo' && lively) bursts?.sparks(hit.point, ['#9DFFB0', '#FFF3A6', '#FFFFFF'], 40, 12);
    if (hit.id === 'home-telescope' && lively) shoot(time);
    const noise = SOUNDS[hit.id];
    if (noise) options.sound?.play(noise);
    let words = extras?.react(hit, time) ?? null;
    if (hit.id === 'home-season') {
      seasonNow = (seasonNow + 1) % 3;
      words = SEASON_WORDS[seasonNow];
    }
    if (words) say(words, hit.point, time);
    // The flags and the cup can be clicked, but they are not secrets to be counted.
    if ((SECRETS as readonly string[]).includes(hit.id)) reveal(hit.id as SecretId, hit.index, hit.point, time);
  };

  const launchPlane = (): void => {
    if (!paperPlane || options.reducedMotion) return;
    launchedAt = clock.elapsedTime;
    launchFrom.copy(paperPlane.position);
    // Both points are measured from where the camera is right now, so the flight always crosses
    // the open sky to the right of the form's text, whichever step of the form it was sent from.
    const ahead = camera.getWorldDirection(posVec);
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    // Close past the lens, a little to the right...
    launchNear.copy(camera.position).addScaledVector(ahead, 8).addScaledVector(right, 3.5);
    launchNear.y -= 0.6;
    // ...then away into the distance, climbing.
    launchFar.copy(camera.position).addScaledVector(ahead, 260).addScaledVector(right, 70);
    launchFar.y += 60;
  };

  // --- per-frame update ------------------------------------------------------
  let target = 0;
  let progress = 0;
  const pointer = new THREE.Vector2();
  let pointerMoved = false;
  // False until the pointer first moves, and again once it leaves the page or a touch ends.
  let pointerActive = false;
  // True for the one frame after a click or tap.
  let poked = false;
  let hoveredBoard: number | null = null;
  let hoveredLink: string | null = null;
  const lean = new THREE.Vector2();
  const colourA = new THREE.Color();
  const colourB = new THREE.Color();
  const sunDir = new THREE.Vector3();
  const sunDirB = new THREE.Vector3();
  const right = new THREE.Vector3();
  const shadowLook = new THREE.Vector3(Infinity, 0, 0);
  const shadowSun = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  let lastYaw = Number.NaN;
  let bank = 0;

  const blend = (a: string, b: string, e: number, out: THREE.Color): THREE.Color =>
    out.copy(colourA.set(a)).lerp(colourB.set(b), e);

  const setHovered = (board: number | null, link: string | null): void => {
    const was = hoveredBoard !== null || hoveredLink !== null;
    hoveredBoard = board;
    hoveredLink = link;
    const is = board !== null || link !== null;
    if (is !== was) options.onHover?.(is);
  };

  const clock = new THREE.Clock();
  let frame = 0;
  let disposed = false;

  const update = (): void => {
    if (disposed) return;
    frame = requestAnimationFrame(update);
    const delta = clock.getDelta();
    const dt = Math.min(delta, 0.1);
    const time = clock.elapsedTime;
    const still = options.reducedMotion;
    // Only once the models are in: before that the scene is nearly empty and tells us nothing.
    if (lettersLandedAt > 0) watchFrameRate(delta);

    // Ease towards the scroll position instead of jumping to it, so wheel steps feel like a glide.
    // A soft catch-up: quick enough to feel tied to the wheel, slow enough that the steps of a
    // mouse wheel blur into one glide.
    progress = still ? target : progress + (target - progress) * (1 - Math.exp(-dt * 4.2));
    const { seg, e } = locate(progress);
    const from = STOPS[seg];
    const to = STOPS[seg + 1];

    // Camera along the flight path, never closer than 2.5 units to the ground.
    view.legs[seg].getPointAt(e, camPos);
    if (!still && lettersLandedAt > 0) {
      // A short glide in from further back when the page first appears.
      const arrived = smoothstep((performance.now() - lettersLandedAt) / 2600);
      camPos.addScaledVector(ARRIVE_FROM, 1 - arrived);
    }
    camLook.copy(view.looks[seg]).lerp(view.looks[seg + 1], e);

    // Side trips: a link in the scene pulls the camera off the trail to a place of its own.
    if (trip) {
      const goal = places[trip];
      if (tripMix === 0) {
        // Setting off from the trail: aim straight for the place. The further away it is, the
        // longer the flight takes, so the camera travels at much the same speed wherever it goes.
        tripCam.copy(goal.cam);
        tripLook.copy(goal.look);
        tripTime = THREE.MathUtils.clamp(1 + camPos.distanceTo(goal.cam) / 55, 1.2, 3.6);
        hopTo = trip;
        hop = 1;
      } else {
        // Already out on a trip (or part way back from one): fly across to the new place.
        if (trip !== hopTo) {
          hopFromCam.copy(tripCam);
          hopFromLook.copy(tripLook);
          hopTo = trip;
          hop = 0;
          // Timed by the distance, like the flight out. Easing towards the place by a share of
          // what is left each frame would start a long hop (the mill to the lookout, say) at a sprint.
          hopTime = THREE.MathUtils.clamp(0.8 + hopFromCam.distanceTo(goal.cam) / 45, 1, 4.2);
        }
        hop = still ? 1 : Math.min(1, hop + dt / hopTime);
        const h = smoothstep(hop);
        tripCam.lerpVectors(hopFromCam, goal.cam, h);
        // Up and over, the same as the flight out from the trail.
        tripCam.y += Math.sin(Math.PI * h) * Math.min(22, hopFromCam.distanceTo(goal.cam) * 0.14);
        // The eyes get there first: the camera turns to face the new place over the first 60% of
        // the flight and then flies in looking at it. Turning in step with the move would leave it
        // staring straight down at the grass at the top of the arc.
        tripLook.lerpVectors(hopFromLook, goal.look, smoothstep(clamp01(hop / 0.6)));
      }
    }
    tripMix = still ? (trip ? 1 : 0) : clamp01(tripMix + (trip ? dt : -dt) / tripTime);
    if (tripMix > 0) {
      const m = smoothstep(tripMix);
      // Rise in the middle of the hop, so the flight clears the tree tops instead of ploughing through them.
      const rise = Math.sin(Math.PI * m) * Math.min(20, camPos.distanceTo(tripCam) * 0.15);
      camPos.lerp(tripCam, m);
      camPos.y += rise;
      camLook.lerp(tripLook, m);
    }
    camPos.y = Math.max(camPos.y, heightAt(camPos.x, camPos.z) + 2.5);

    // Bank gently into turns like a glider.
    const yaw = Math.atan2(camLook.x - camPos.x, camLook.z - camPos.z);
    if (!still && dt > 0.001 && !Number.isNaN(lastYaw)) {
      // Going through atan2 keeps the turn in -PI..PI, so crossing the seam is not read as a full spin.
      const turn = Math.atan2(Math.sin(yaw - lastYaw), Math.cos(yaw - lastYaw));
      const bankTarget = THREE.MathUtils.clamp((turn / dt) * 0.14, -0.09, 0.09);
      bank += (bankTarget - bank) * (1 - Math.exp(-dt * 3));
    }
    lastYaw = yaw;

    lean.lerp(pointer, 1 - Math.exp(-dt * 3));
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    camera.updateMatrixWorld();
    // Lean sideways and up/down with the pointer, keeping the same thing in view.
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    camera.position.addScaledVector(right, lean.x * 1.6);
    camera.position.y += lean.y * 0.9;
    camera.lookAt(camLook);
    camera.rotateZ(bank);
    camera.updateMatrixWorld();

    // The words stand at fixed spots in the world. The trail's text arrives as the camera comes
    // within reach of it and folds away again once the camera has gone past (see inReach()), so
    // how long it stays is a matter of where the camera is, not of a timer. Text that belongs to
    // a side trip shows once the camera is most of the way there, and the trail's own text steps
    // aside meanwhile. None of it arrives until the name has finished dropping in when the page
    // first opens.
    const journey = progress * (STOP_COUNT - 1);
    const introDone = lettersLandedAt > 0 && (still || performance.now() - lettersLandedAt > 1500);
    // Re-aimed every frame, not only when the pointer moves: the camera drifts under a still pointer.
    if (pointerActive) raycaster.setFromCamera(pointer, camera);
    let link: string | null = null;
    const onTrail = trip === null && tripMix < 0.35;
    labelBack.setFromMatrixColumn(camera.matrixWorld, 2);
    labels.forEach((label, i) => {
      const { block } = label;
      // Every frame, not only on a resize: typing into the form changes how big its text is.
      standLabel(label, anchors[i]);
      shown[i] =
        introDone &&
        (block.place
          ? block.place === trip && tripMix > 0.6 && hop > 0.6
          : onTrail && Math.abs(journey - block.stop) < 0.8 && inReach(anchors[i], shown[i]));
      label.update(dt, time, shown[i], pointerActive ? raycaster.ray : null, poked, still);
      // Letters that are arriving or leaving take their shadows with them.
      if (label.moving) shadowDirty = true;
      link ??= label.link();
    });

    // Easter eggs. A click that lands on a link or a board is for that, not for what is behind it.
    if (poked && pointerActive && introDone && !link && hoveredBoard === null) {
      // The reach has to take in the balloons, which drift a long way off.
      const hit = secrets.pick(raycaster.ray, 700, hiddenByGround);
      if (seg === 0 && e < 0.2 && raycaster.intersectObjects(letterMeshes, false).length) {
        // The name: every letter hops, one after the other.
        if (!still) letterMeshes.forEach((_, i) => { letterHop[i] = time + i * 0.09; });
        reveal('home-name', 0, posVec.set(HERO.x, letterRest[0] + 13, HERO.z), time);
      } else if (hit) {
        react(hit, time);
      } else if (onWater(raycaster.ray, waterAt)) {
        // Open water: a stone goes skimming across it.
        skims += 1;
        extras?.skim(camera.position, waterAt, time);
        reveal('home-skim', 0, posVec.copy(waterAt).setY(WATER_Y + 1.5), time);
        // Every third stone wakes whatever lives down there, and it comes up facing whoever threw it.
        if (skims % 3 === 0) {
          nessieAt.copy(waterAt);
          if (nessie) nessie.rotation.y = Math.atan2(camera.position.x - nessieAt.x, camera.position.z - nessieAt.z);
          options.sound?.play('splash');
          reveal('home-nessie', 0, posVec.copy(nessieAt).setY(WATER_Y + 3.5), time);
        }
      } else if (raycaster.ray.direction.dot(sunDir) > 0.9975 && sunDir.y > 0) {
        // Within about four degrees of the middle of the sun. sunDir still holds last frame's value here.
        reveal('home-sun', 0, posVec.copy(camera.position).addScaledVector(sunDir, 60), time);
        // With the lights out, a visitor crosses the sky in front of the camera.
        const ahead = camera.getWorldDirection(posVec).multiplyScalar(60);
        right.setFromMatrixColumn(camera.matrixWorld, 0);
        ufoFrom.copy(camera.position).add(ahead).addScaledVector(right, 48).addScaledVector(UP, 20);
        ufoTo.copy(camera.position).add(ahead).addScaledVector(right, -48).addScaledVector(UP, 13);
      }
    }
    if (festivalDue) {
      festivalDue = false;
      startFestival(time);
    }

    // Time of day.
    blend(from.skyTop, to.skyTop, e, skyUniforms.uTop.value);
    blend(from.skyHorizon, to.skyHorizon, e, skyUniforms.uHorizon.value);
    blend(from.sun, to.sun, e, skyUniforms.uSun.value);
    skyUniforms.uNight.value = from.night + (to.night - from.night) * e;
    skyUniforms.uTime.value = time;
    // Easter egg: clicking the sun puts the lights out for a few seconds, and the stars come out.
    nightPulse += ((secrets.age('home-sun', time) < 7 ? 1 : 0) - nightPulse) * (still ? 1 : 1 - Math.exp(-dt * 2.2));
    if (nightPulse > 0.002) {
      skyUniforms.uTop.value.lerp(colourA.set('#0E1238'), nightPulse * 0.9);
      skyUniforms.uHorizon.value.lerp(colourA.set('#2B2E63'), nightPulse * 0.85);
      skyUniforms.uNight.value = Math.max(skyUniforms.uNight.value, nightPulse);
    }
    // The weather. A shower greys the sky over, and when it passes a rainbow stands for a while
    // in whichever part of the sky the camera was facing.
    if (weather && introDone) {
      if (showerAt < 0 && time > nextShower && !trip) showerAt = time;
      const sinceShower = showerAt < 0 ? -1 : time - showerAt;
      rain += ((sinceShower >= 0 && sinceShower < SHOWER ? 1 : 0) - rain) * (1 - Math.exp(-dt * 0.7));
      if (sinceShower >= SHOWER && bowAt < showerAt) {
        bowAt = time;
        // The middle of the ring is below the horizon, so only the top of it shows: an arch.
        camera.getWorldDirection(skyUniforms.uBowDir.value).setY(0).normalize().setY(-0.32).normalize();
      }
      if (sinceShower > SHOWER + BOW) {
        showerAt = -1;
        nextShower = time + 150 + hash(Math.floor(time), 5) * 70;
      }
    }
    const bowAge = bowAt < 0 ? BOW : time - bowAt;
    // Fades in over a few seconds, out over a few more, and is not there at all after dark.
    skyUniforms.uRainbow.value =
      smoothstep(clamp01(bowAge / 4)) * (1 - smoothstep(clamp01((bowAge - (BOW - 6)) / 6))) * (1 - skyUniforms.uNight.value);
    if (rain > 0.002) {
      skyUniforms.uTop.value.lerp(colourA.set('#7F8C99'), rain * 0.5);
      skyUniforms.uHorizon.value.lerp(colourA.set('#A9B2BA'), rain * 0.45);
    }
    // Northern lights whenever the stars are out. Turned down on a side trip up there: the
    // contact form hangs in that part of the sky, and its words are white too.
    skyUniforms.uAurora.value = smoothstep(clamp01((skyUniforms.uNight.value - 0.45) / 0.45)) * (1 - smoothstep(tripMix) * 0.75);
    if (!still && introDone && skyUniforms.uNight.value > 0.6 && time > nextStar && time - starAt > STAR_TIME) {
      shoot(time);
      nextStar = time + 7 + hash(Math.floor(time), 9) * 10;
    }
    // The seasons glide from one to the next rather than snapping.
    const turnYear = still ? 1 : 1 - Math.exp(-dt * 1.1);
    season.autumn.value += ((seasonNow === 1 ? 1 : 0) - season.autumn.value) * turnYear;
    season.winter.value += ((seasonNow === 2 ? 1 : 0) - season.winter.value) * turnYear;
    weather?.update(
      time, camera, renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)),
      rain, season.autumn.value * 0.7, season.winter.value * 0.75,
    );
    if (options.sound) {
      // How loud something is from here: full volume on top of it, gone by `reach` units away.
      const near = (spot: { x: number; z: number }, reach: number): number =>
        clamp01(1 - Math.hypot(camera.position.x - spot.x, camera.position.z - spot.z) / reach) ** 2;
      const night = skyUniforms.uNight.value;
      options.sound.ambience({
        birds: (1 - night) * (1 - rain),
        fire: near(FIRE, 45),
        water: near(LAKE, 60),
        fall: near(FALLS, 70),
        wind: clamp01((camera.position.y - 40) / 60),
        rain,
        night,
      });
    }

    fog.color.copy(skyUniforms.uHorizon.value);
    sunDir.set(...from.sunDir).normalize().lerp(sunDirB.set(...to.sunDir).normalize(), e).normalize();
    skyUniforms.uSunDir.value.copy(sunDir);
    sky.position.copy(camera.position);

    blend(from.light, to.light, e, sun.color);
    sun.intensity = (from.lightIntensity + (to.lightIntensity - from.lightIntensity) * e) * (1 - nightPulse * 0.7) * (1 - rain * 0.4);
    hemisphere.intensity = (from.ambient + (to.ambient - from.ambient) * e) * (1 - nightPulse * 0.45);
    hemisphere.color.copy(skyUniforms.uTop.value).lerp(colourA.set('#ffffff'), 0.5);
    // The shadow map only covers a patch of ground, so keep that patch centred on what is being looked at.
    sun.target.position.copy(camLook);
    sun.position.copy(camLook).addScaledVector(sunDir, 220);
    fill.position.copy(camera.position);
    fill.target.position.copy(camLook);

    if (!still) windTime.value = time;
    waterUniforms.uTime.value = still ? 0 : time;
    (waterUniforms.uSky.value as THREE.Color).copy(skyUniforms.uHorizon.value).lerp(colourA.set('#ffffff'), 0.5);

    // Pointer: the name's letters hop when it brushes them and boards lift when it is over them.
    const atHome = seg === 0 && e < 0.12;
    const atWork = (seg === 2 && e > 0.9) || (seg === 3 && e < 0.1);
    if (pointerActive && pointerMoved && atHome && !still) {
      const hit = raycaster.intersectObjects(letterMeshes, false)[0];
      const index = hit ? letterMeshes.indexOf(hit.object as THREE.Mesh) : -1;
      if (index >= 0 && letterHop[index] < 0) letterHop[index] = time;
    }
    // Text wins over a board behind it: the words stand in front of the boards.
    let board: number | null = null;
    if (pointerActive && !link && atWork) {
      const hit = raycaster.intersectObjects(screens, false)[0];
      board = hit ? screens.indexOf(hit.object as THREE.Mesh) : null;
    }
    setHovered(board, link);
    pointerMoved = false;
    poked = false;

    // Letters fall into place one after another with a small bounce, and hop when touched.
    if (letterMeshes.length && lettersLandedAt > 0) {
      const since = (performance.now() - lettersLandedAt) / 1000;
      letterMeshes.forEach((mesh, i) => {
        const t = still ? 1 : Math.min(1, Math.max(0, (since - 0.25 - i * 0.11) / 0.85));
        const fall = 1 - t;
        const bounce = Math.sin(t * Math.PI * 2.5) * (1 - t) * 1.6;
        // A hop can be booked a moment ahead (the wave along the name), so it may not have started yet.
        let hop = letterHop[i] < 0 ? 1 : Math.max(0, (time - letterHop[i]) / 0.7);
        if (hop >= 1) {
          hop = 1;
          letterHop[i] = -1;
        }
        mesh.position.y = letterRest[i] + fall * fall * 46 + Math.abs(bounce) + Math.sin(hop * Math.PI) * 2.4;
        mesh.rotation.z = fall * (i % 2 ? 0.35 : -0.35) + Math.sin(hop * Math.PI * 4) * (1 - hop) * 0.14;
        mesh.visible = since > 0.25 + i * 0.11 - 0.05 || still;
        if (t < 1 || hop < 1) shadowDirty = true;
      });
    }

    // At a project's own spot the other two boards shrink away, so nothing bright is left
    // standing behind the words. They grow back once the camera heads off again.
    const focus = trip ? PROJECTS.findIndex((project) => project.place === trip) : -1;
    boards.forEach((board, i) => {
      const goal = focus >= 0 && focus !== i ? 0.001 : BOARD_SCALE * (hoveredBoard === i ? 1.06 : 1);
      if (Math.abs(board.scale.x - goal) < 0.0005) return;
      board.scale.setScalar(board.scale.x + (goal - board.scale.x) * (1 - Math.exp(-dt * 10)));
      shadowDirty = true;
    });
    // ...and the project's own set piece pops up beside its board.
    projectProps.forEach((prop, i) => {
      const goal = focus === i ? PROP_SCALE : 0.001;
      if (Math.abs(prop.scale.x - goal) < 0.0005) return;
      prop.scale.setScalar(prop.scale.x + (goal - prop.scale.x) * (1 - Math.exp(-dt * 7)));
      prop.visible = prop.scale.x > 0.01;
      shadowDirty = true;
    });

    if (flame) {
      const flicker = 1 + Math.sin(time * 11) * 0.09 + Math.sin(time * 23.7) * 0.06;
      // Poked, the fire roars up for a moment.
      const roar = 1 + fading(secrets.age('home-fire', time), 2.6) * 0.9;
      flame.scale.set(1.4 * (0.6 + roar * 0.4), 1.4 * flicker * roar, 1.4 * (0.6 + roar * 0.4));
      fireLight.intensity = 55 * flicker * roar;
    }

    if (smoke) {
      for (let i = 0; i < smoke.count; i++) {
        const source = smokeSources[Math.floor(i / PUFFS)];
        // Each puff loops through its life (0 to 1) a seventh of a cycle behind the one before.
        // The second term keeps the three chimneys from puffing in step with each other.
        const life = (time * 0.2 + (i % PUFFS) / PUFFS + Math.floor(i / PUFFS) * 0.37) % 1;
        posVec.set(
          source.x + life * life * 2.6 + Math.sin(i * 12.9 + life * 6) * 0.25,
          source.y + life * 5.5,
          source.z + Math.cos(i * 7.3 + life * 5) * 0.3,
        );
        quaternion.setFromAxisAngle(UP, i + life * 2);
        scaleVec.setScalar(Math.sin(life * Math.PI) * (0.45 + life * 0.55));
        smoke.setMatrixAt(i, matrix.compose(posVec, quaternion, scaleVec));
      }
      smoke.instanceMatrix.needsUpdate = true;
    }

    // The side trips' moving parts. Held still for anyone who has asked for less motion.
    const tick = still ? 0 : time;
    if (!still) {
      // Each of these runs faster for a few seconds after its secret has been set off.
      brushClock += dt * (1 + fading(secrets.age('home-easel', time), 3.5) * 4);
      hammerClock += dt * (1 + fading(secrets.age('home-cabin', time), 3.5) * 2.6);
      wheelTurn += dt * (1 + fading(secrets.age('home-mill', time), 4.5) * 6);
    }
    if (brush) {
      // Wanders over the canvas in a slow figure of eight, dabbing in and out as it goes.
      brush.position.set(
        0.3 + Math.sin(brushClock * 0.7) * 1.3, 3.75 + Math.sin(brushClock * 1.4) * 0.7, 1.0 + Math.sin(brushClock * 5) * 0.12,
      );
      brush.rotation.set(Math.sin(brushClock * 1.4) * 0.25 - 0.2, Math.sin(brushClock * 0.7) * 0.3, 0);
    }
    if (hammer) {
      // Up slowly, down fast: the square root makes it linger at the top of the swing.
      hammer.rotation.z = 0.5 + (1 - Math.sqrt(Math.abs(Math.sin(hammerClock * 3.6)))) * 1.05;
    }
    if (wheel) wheel.rotation.x = wheelTurn * 0.55;
    cogs.forEach((cog) => {
      cog.mesh.rotation.z = wheelTurn * 0.9 * cog.speed;
    });
    if (lanternLight) {
      // The lookout's lamp signals back: five quick blinks.
      const age = secrets.age('home-lookout', time);
      lanternLight.color.set(age < 2.4 && !still ? (Math.floor(age * 4.5) % 2 ? '#FFF1C2' : '#4A3418') : '#FFC76B');
    }

    herd.forEach((deer, i) => {
      // Clicked, a deer stops grazing and looks up for a while.
      if (deer.update(dt, time, secrets.age('home-deer', time, i) < 4.5, still)) shadowDirty = true;
    });

    rabbits.forEach((rabbit, i) => {
      // One hop a beat: move during the first half of it, sit for the second. A startled rabbit bolts.
      if (!still) rabbit.beat += dt * 0.85 * (secrets.age('home-rabbit', time, i) < 4 ? 3.4 : 1);
      const hop = clamp01((rabbit.beat % 1) / 0.45);
      const angle = (Math.floor(rabbit.beat) + smoothstep(hop)) * (1.3 / rabbit.r);
      const x = rabbit.x + Math.cos(angle) * rabbit.r;
      const z = rabbit.z + Math.sin(angle) * rabbit.r;
      rabbit.mesh.position.set(x, heightAt(x, z) + Math.sin(hop * Math.PI) * 0.6, z);
      // Facing the way it is going round the circle. The model's nose points along +Z.
      rabbit.mesh.rotation.set(-Math.sin(hop * Math.PI * 2) * 0.25, -angle, 0);
    });

    ducks.forEach((duck, i) => {
      const angle = tick * 0.16 + duck.phase;
      // Clicked, a duck jumps clean out of the water and turns head over tail.
      const flipAge = secrets.age('home-duck', time, i);
      const flip = flipAge < 0.9 && !still ? flipAge / 0.9 : 1;
      duck.mesh.position.set(
        LAKE.x + Math.cos(angle) * duck.r,
        WATER_Y - 0.03 + Math.sin(tick * 1.6 + duck.phase) * 0.04 + Math.sin(flip * Math.PI) * 1.1,
        LAKE.z + Math.sin(angle) * duck.r,
      );
      duck.mesh.rotation.set(flip * Math.PI * 2, -angle, Math.sin(tick * 1.2 + duck.phase) * 0.06);
    });

    if (fox) {
      // Breathing, slowly.
      fox.scale.set(1.3, 1.3 * (1 + Math.sin(tick * 1.5) * 0.04), 1.3);
      // Clicked, it wakes with a start: two hops and a turn on the spot, then back to sleep.
      const age = secrets.age('home-fox', time);
      const hop = age < 1.2 && !still ? age / 1.2 : 1;
      fox.position.y = heightAt(fox.position.x, fox.position.z) + Math.abs(Math.sin(hop * Math.PI * 2)) * (1 - hop) * 1.3;
      fox.rotation.y = -0.6 + smoothstep(hop) * Math.PI * 2;
      if (hop < 1) shadowDirty = true;
    }

    if (tent) {
      // Someone inside turns over.
      const age = secrets.age('home-tent', time);
      const wobble = still ? 0 : fading(age, 1.4) * Math.sin(age * 19);
      tent.scale.set(1.5 * (1 - wobble * 0.06), 1.5 * (1 + wobble * 0.09), 1.5 * (1 - wobble * 0.06));
      if (age < 1.4) shadowDirty = true;
    }
    if (signpost) {
      // Spins round twice and settles pointing the way it did.
      const age = secrets.age('home-signpost', time);
      signpost.rotation.y = -0.5 + (age < 1.3 && !still ? smoothstep(age / 1.3) * Math.PI * 4 : 0);
      if (age < 1.3) shadowDirty = true;
    }
    if (postbox) {
      // A little jump as the letter goes.
      const age = secrets.age('home-postbox', time);
      postbox.position.y =
        heightAt(postbox.position.x, postbox.position.z) + (age < 0.5 && !still ? Math.sin((age / 0.5) * Math.PI) * 1.1 : 0);
      if (age < 0.5) shadowDirty = true;
    }

    // Fireworks over the summit: three bursts, a beat apart.
    const showAge = secrets.age('home-flag', time);
    while (!still && fireworks < 3 && showAge >= fireworks * 0.5) {
      posVec.set(SUMMIT.x + (fireworks - 1) * 7, SUMMIT.y + 13 + fireworks * 2.5, SUMMIT.z - 2);
      bursts?.sparks(posVec, CONFETTI, 44, 11);
      fireworks += 1;
    }

    if (festival) {
      const age = festivalAt < 0 ? FESTIVAL_TIME : time - festivalAt;
      festival.visible = age < FESTIVAL_TIME && !still;
      if (festival.visible) {
        for (let i = 0; i < FESTIVAL; i++) {
          const angle = hash(i, 400) * Math.PI * 2;
          const reach = 10 + hash(i, 401) * 48;
          const x = festivalFrom.x + Math.cos(angle) * reach;
          const z = festivalFrom.z + Math.sin(angle) * reach;
          // Each one sets off a little after the last and climbs at its own pace.
          const flying = age - hash(i, 402) * 4;
          posVec.set(x + Math.sin(time * 0.6 + i) * 1.5, heightAt(x, z) + Math.max(0, flying) * (1.5 + hash(i, 403) * 2.2), z);
          quaternion.setFromAxisAngle(UP, time * 0.2 + i);
          // Swells up off the ground, and shrinks away again near the end.
          scaleVec.setScalar((0.6 + hash(i, 404) * 0.9) * smoothstep(flying / 1.2) * (1 - smoothstep((age - FESTIVAL_TIME + 3) / 3)));
          festival.setMatrixAt(i, matrix.compose(posVec, quaternion, scaleVec));
        }
        festival.instanceMatrix.needsUpdate = true;
      }
    }

    if (falls) {
      // The curtain parts once the camera is most of the way to the den, and closes behind it.
      const parted = trip === 'now' && tripMix > 0.55 ? 1 : 0;
      fallsOpen = still ? parted : fallsOpen + (parted - fallsOpen) * (1 - Math.exp(-dt * 2.4));
      falls.update(time, smoothstep(fallsOpen), still);
      stream?.update(time, still);
      if (denLight) denLight.intensity = (14 + fallsOpen * 60) * (1 + Math.sin(time * 9) * 0.05);
    }

    if (hiker) {
      // Looking for a better spot is a few hundred sums, so it is done a few times a second, not every frame.
      if (introDone && --hikerLook <= 0) {
        hikerLook = 8;
        pickHikerGoal();
      }
      // Whether they can be seen right now. Unseen and far behind, they are allowed to skip ahead.
      posVec.copy(hiker.group.position).setY(hiker.group.position.y + 1.6).project(camera);
      const seen = posVec.z < 1 && Math.abs(posVec.x) < 1.05 && Math.abs(posVec.y) < 1.05;
      if (hiker.update(dt, time, hikerGoal, camera.position, secrets.age('home-hiker', time), still, seen)) shadowDirty = true;
    }

    // --- more life ---------------------------------------------------------------
    flock.forEach((one, i) => {
      // A few steps round its patch, then a long graze, then a few more.
      if (!still) one.beat += dt * 0.11;
      const step = clamp01((one.beat % 1) / 0.3);
      const angle = (Math.floor(one.beat) + smoothstep(step)) * (1.1 / one.r) + i;
      const x = one.x + Math.cos(angle) * one.r;
      const z = one.z + Math.sin(angle) * one.r;
      // Clicked, a sheep jumps clean off the ground and turns right round in the air.
      const age = secrets.age('home-sheep', time, i);
      const jump = age < 0.9 && !still ? age / 0.9 : 1;
      one.mesh.position.set(x, heightAt(x, z) + Math.sin(jump * Math.PI) * 1.5 + Math.abs(Math.sin(step * Math.PI * 3)) * 0.06, z);
      // Head down a touch while grazing. The model's nose points along +Z.
      one.mesh.rotation.set(step >= 1 ? 0.1 + Math.sin(tick * 2.2 + i) * 0.04 : 0, -angle + jump * Math.PI * 2, 0);
    });

    if (van) {
      // A honk: it rocks on its springs.
      const age = secrets.age('home-van', time);
      const rock = still ? 0 : fading(age, 1.2) * Math.sin(age * 22);
      van.scale.set(1.3 * (1 + rock * 0.03), 1.3 * (1 - rock * 0.07), 1.3);
      van.rotation.z = rock * 0.03;
      if (age < 1.2) shadowDirty = true;
    }
    if (snowman) {
      const age = secrets.age('home-snowman', time);
      snowman.rotation.z = still ? 0 : fading(age, 1.6) * Math.sin(age * 14) * 0.22;
      if (age < 1.6) shadowDirty = true;
    }
    if (owlHead) {
      // Looks slowly from side to side. Clicked, the head goes all the way round, as owls nearly can.
      const age = secrets.age('home-owl', time);
      owlHead.rotation.y = Math.sin(tick * 0.4) * 0.9 + (age < 0.9 && !still ? smoothstep(age / 0.9) * Math.PI * 2 : 0);
    }

    if (sailboat) {
      // Round the outside of the lake, a little longer one way than the other, like the water.
      const a = tick * 0.07;
      sailboat.position.set(LAKE.x + 0.5 + Math.cos(a) * 6.6, WATER_Y + 0.02 + Math.sin(time * 1.4) * 0.04, LAKE.z + 1.2 + Math.sin(a) * 7.2);
      // Bow along the way it is going, heeled over a little by the wind.
      sailboat.rotation.set(Math.sin(time * 0.8) * 0.04, Math.atan2(-Math.sin(a) * 6.6, Math.cos(a) * 7.2), 0.1 + Math.sin(time * 1.1) * 0.05);
    }
    if (nessie) {
      // Up through the surface, a look round, and back down.
      const age = secrets.age('home-nessie', time);
      const up = still ? (age < 6 ? 1 : 0) : smoothstep(age / 1.4) * (1 - smoothstep((age - 5) / 1.6));
      nessie.visible = up > 0.01;
      nessie.position.set(nessieAt.x, WATER_Y - 5 * (1 - up), nessieAt.z);
      nessie.rotation.z = Math.sin(time * 1.3) * 0.04 * up;
    }
    if (frog && lilyPads.length > 4) {
      // Hops along three of the pads and back, with a sit on each.
      const round = [2, 3, 4, 3];
      const turnOf = Math.floor(tick / 5);
      const here = lilyPads[round[turnOf % 4]];
      const from = lilyPads[round[(turnOf + 3) % 4]];
      const hop = still ? 1 : clamp01((tick - turnOf * 5) / 0.6);
      // Clicked, it goes straight up with a somersault.
      const age = secrets.age('home-frog', time);
      const leap = age < 0.8 && !still ? age / 0.8 : 1;
      frog.position.lerpVectors(from, here, smoothstep(hop));
      frog.position.y += 0.06 + Math.sin(hop * Math.PI) * 0.9 + Math.sin(leap * Math.PI) * 1.7;
      frog.rotation.set(leap * Math.PI * 2, Math.atan2(here.x - from.x, here.z - from.z), 0);
    }
    if (fish) {
      for (let i = 0; i < fish.count; i++) {
        // Each jump is a new place and a new direction, picked from the number of the jump.
        const period = 6.3 + i * 2.7;
        const clock = tick + i * 3.1;
        const jumpNo = Math.floor(clock / period);
        const u = (clock - jumpNo * period) / 0.9;
        if (u >= 1 || still) {
          // Under the water between jumps.
          fish.setMatrixAt(i, matrix.makeScale(0, 0, 0));
          continue;
        }
        const from = hash(jumpNo, 220 + i) * Math.PI * 2;
        const out = 1.5 + hash(jumpNo, 221 + i) * 4;
        const heading = hash(jumpNo, 222 + i) * Math.PI * 2;
        posVec.set(
          LAKE.x + Math.cos(from) * out + Math.sin(heading) * 1.8 * u,
          WATER_Y - 0.2 + Math.sin(u * Math.PI) * 1.3,
          LAKE.z + Math.sin(from) * out + Math.cos(heading) * 1.8 * u,
        );
        // Nose up on the way out and down on the way back in.
        quaternion.setFromEuler(euler.set((u - 0.5) * 2.4, heading, 0, 'YXZ'));
        fish.setMatrixAt(i, matrix.compose(posVec, quaternion, scaleVec.setScalar(1.2)));
      }
      fish.instanceMatrix.needsUpdate = true;
    }

    if (kite && kiteString) {
      // A slow figure of eight. Clicked, it loops the loop.
      const age = secrets.age('home-kite', time);
      const loop = age < 1.6 && !still ? smoothstep(age / 1.6) * Math.PI * 2 : 0;
      kite.position.set(
        kiteHome.x + Math.sin(tick * 0.6) * 2.4 + Math.sin(loop) * 2.2,
        kiteHome.y + Math.sin(tick * 1.2) * 1.0 + (1 - Math.cos(loop)) * 1.4,
        kiteHome.z + Math.cos(tick * 0.4) * 1.2,
      );
      kite.rotation.set(-0.45, 0.25, Math.cos(tick * 0.6) * 0.3 + loop);
      // The string, from the picnic basket up to the kite, with some slack in it.
      const points = kiteString.geometry.getAttribute('position');
      for (let i = 0; i < points.count; i++) {
        const t = i / (points.count - 1);
        posVec.lerpVectors(kitePeg, kite.position, t);
        points.setXYZ(i, posVec.x, posVec.y - Math.sin(t * Math.PI) * 1.6, posVec.z);
      }
      points.needsUpdate = true;
    }

    gondolas.forEach((car, i) => {
      // Up one side and down the other, slowing into each end.
      const u = 0.5 - 0.5 * Math.cos(tick * 0.09 + car.phase);
      const along = u * (cableTops.length - 1);
      const span = Math.min(cableTops.length - 2, Math.floor(along));
      car.mesh.position
        .lerpVectors(cableTops[span], cableTops[span + 1], along - span)
        .addScaledVector(cableAcross, car.side * 1.2 * PYLON_SCALE);
      // Clicked, a cabin swings from side to side for a while.
      const age = secrets.age('home-gondola', time, i);
      car.mesh.rotation.set(Math.sin(tick * 0.9 + i) * 0.03, cableTurn, still ? 0 : fading(age, 3) * Math.sin(age * 5) * 0.45);
    });

    if (ufo) {
      // Out for as long as the lights are, unless it is spotted: then it is gone, straight up.
      const out = secrets.age('home-sun', time);
      const caught = secrets.age('home-ufo', time);
      const fled = caught < out;
      ufo.visible = !still && out < UFO_TIME && (!fled || caught < 0.9);
      if (ufo.visible) {
        ufo.position.lerpVectors(ufoFrom, ufoTo, out / UFO_TIME);
        ufo.position.y += Math.sin(time * 2.3) * 0.8 + (fled ? caught * caught * 170 : 0);
        ufo.rotation.set(Math.sin(time * 1.7) * 0.08, time * (fled ? 14 : 1.6), Math.cos(time * 1.3) * 0.08);
      }
    }
    if (shootingStar) {
      const age = starAt < 0 ? STAR_TIME : time - starAt;
      shootingStar.visible = age < STAR_TIME;
      if (shootingStar.visible) {
        const t = age / STAR_TIME;
        shootingStar.position.lerpVectors(starFrom, starTo, t);
        // Facing the viewer and turned to lie along its own path across the screen.
        shootingStar.quaternion.copy(camera.quaternion);
        posVec.subVectors(starTo, starFrom);
        right.setFromMatrixColumn(camera.matrixWorld, 0);
        scaleVec.setFromMatrixColumn(camera.matrixWorld, 1);
        shootingStar.rotateZ(Math.atan2(posVec.dot(scaleVec), posVec.dot(right)));
        const far = camera.position.distanceTo(shootingStar.position);
        // Long and thin, fattest in the middle of its run.
        shootingStar.scale.set(far * 0.16, far * 0.008 * Math.sin(t * Math.PI), 1);
      }
    }

    bursts?.update(dt, camera);
    if (extras?.update(dt, time)) shadowDirty = true;

    // Where a pop-up about the thing at `point` should hang: on the line from the camera to it,
    // but never more than a few paces from the camera. Hung at the thing itself, the words of
    // one that is tucked behind a roof or a tree were cut off by whatever stands in front.
    // Returns how far from the camera that is.
    const nearer = (out: THREE.Vector3, point: THREE.Vector3): number => {
      const distance = Math.min(camera.position.distanceTo(point), 9);
      out.copy(point).sub(camera.position).setLength(distance).add(camera.position);
      return distance;
    };

    // Slides a pop-up sideways until all of it is on the screen. Something near the edge of the
    // view would otherwise have half its words cut off. `unit` is the label's scale.
    const keepInView = (label: Label, unit: number): void => {
      const centre = posVec.copy(label.group.position).project(camera);
      const depth = camera.position.distanceTo(label.group.position);
      // Half the width of the view at that depth, in world units.
      const halfView = depth * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect;
      const half = Math.min(0.94, ((label.textWidth / 2) * unit) / halfView);
      const slide = Math.max(-0.94 + half, Math.min(0.94 - half, centre.x)) - centre.x;
      if (slide === 0) return;
      label.group.position.addScaledVector(labelBack.setFromMatrixColumn(camera.matrixWorld, 0), slide * halfView);
      label.group.updateMatrixWorld(true);
    };

    if (caption) {
      const showing = time < captionUntil;
      if (showing || caption.active) {
        // Above the thing and above the toast, or below both when the thing is high on the screen.
        const side = posVec.copy(captionAt).project(camera).y > 0.35 ? -1 : 1;
        const distance = nearer(caption.group.position, captionAt);
        // One CSS pixel of text, in world units, at this distance.
        const unit = (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / screen.height;
        caption.group.position.y += side * (distance * 0.11 + (caption.textHeight / 2) * unit);
        caption.group.quaternion.copy(camera.quaternion);
        caption.group.scale.setScalar(unit);
        caption.group.updateMatrixWorld(true);
        keepInView(caption, unit);
      }
      caption.update(dt, time, showing, null, false, still);
      if (caption.moving) shadowDirty = true;
    }

    if (glint) {
      const age = glintAt < 0 ? GLINT_TIME : time - glintAt;
      glint.visible = age < GLINT_TIME;
      if (glint.visible) {
        glint.position.copy(launchFar);
        // Facing the viewer, and sized by its distance so it is about a twelfth of the screen across at its biggest.
        glint.quaternion.copy(camera.quaternion);
        glint.rotateZ(age * 1.6);
        // Flares up fast and dies away slower, with a second smaller flash on the way down.
        const flare = Math.sin(Math.min(1, age / GLINT_TIME) ** 0.6 * Math.PI) * (1 + Math.sin(age * 26) * 0.12);
        glint.scale.setScalar(camera.position.distanceTo(launchFar) * 0.035 * Math.max(flare, 0.001));
      }
    }

    if (toast) {
      const showing = time < toastUntil;
      if (showing || toast.active) {
        // Over the find, unless that is right at the top of the screen, where the words would be cut off.
        const side = posVec.copy(toastAt).project(camera).y > 0.6 ? -1 : 1;
        // Floats up over the thing that was found, facing the viewer, the same size on screen
        // however far away it is.
        const distance = nearer(toast.group.position, toastAt);
        toast.group.position.y +=
          side * (distance * 0.06 + (1 - clamp01((toastUntil - time) / TOAST_TIME)) * distance * 0.03);
        toast.group.quaternion.copy(camera.quaternion);
        const unit = (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / screen.height;
        toast.group.scale.setScalar(unit);
        toast.group.updateMatrixWorld(true);
        keepInView(toast, unit);
      }
      toast.update(dt, time, showing, null, false, still);
      if (toast.moving) shadowDirty = true;
    }

    if (flutterLeft && flutterRight) {
      flutterSeeds.forEach((seed, i) => {
        const a = seed.phase + tick * seed.speed;
        // Two circles of different sizes and speeds added together: never the same loop twice.
        posVec.set(
          seed.x + Math.cos(a) * seed.r + Math.cos(a * 2.7 + i) * seed.r * 0.35,
          seed.y + Math.sin(a * 3.1 + i) * 0.5,
          seed.z + Math.sin(a) * seed.r + Math.sin(a * 2.3 + i) * seed.r * 0.35,
        );
        yawQuat.setFromAxisAngle(UP, -a);
        const flap = Math.sin(tick * (seed.gate >= 0 ? 40 : 13) + i * 1.9) * 0.9;
        // Bees only come out while their hive is on show.
        scaleVec.setScalar(seed.gate >= 0 && !projectProps[seed.gate]?.visible ? 0 : seed.size);
        quaternion.copy(yawQuat).multiply(flapQuat.setFromAxisAngle(FORWARD, flap));
        flutterRight?.setMatrixAt(i, matrix.compose(posVec, quaternion, scaleVec));
        quaternion.copy(yawQuat).multiply(flapQuat.setFromAxisAngle(FORWARD, -flap));
        flutterLeft?.setMatrixAt(i, matrix.compose(posVec, quaternion, scaleVec));
      });
      flutterLeft.instanceMatrix.needsUpdate = true;
      flutterRight.instanceMatrix.needsUpdate = true;
    }

    // The far ranges lean towards the colour of the sky above them, so they turn violet at dusk.
    ridges.forEach((ridge) => {
      ridge.material.color.copy(ridge.base).lerp(skyUniforms.uTop.value, 0.4);
    });

    if (boat) {
      // Clicked, it rocks hard and swings right round on its mooring.
      const age = secrets.age('home-boat', time);
      const rock = still ? 0 : fading(age, 2.4);
      boat.position.y = WATER_Y + 0.02 + Math.sin(time * 1.3) * 0.05;
      boat.rotation.set(
        Math.sin(time * 0.9) * 0.03,
        0.9 + Math.sin(time * 0.25) * 0.2 + (age < 2.4 && !still ? smoothstep(age / 2.4) * Math.PI * 2 : 0),
        Math.sin(time * 1.1) * 0.05 + Math.sin(age * 8) * 0.3 * rock,
      );
    }

    if (paperPlane) {
      const sent = launchedAt < 0 ? -1 : time - launchedAt;
      if (sent >= 0 && sent < LAUNCH_TIME) {
        // A message has just been sent: the plane leaves its circle, swoops close past the lens
        // and heads off into the distance. One curve through three points, slow at first.
        const t = (sent / LAUNCH_TIME) ** 1.5;
        const along = (u: number, out: THREE.Vector3): THREE.Vector3 =>
          out
            .copy(launchFrom)
            .multiplyScalar((1 - u) ** 2)
            .addScaledVector(launchNear, 2 * (1 - u) * u)
            .addScaledVector(launchFar, u * u);
        along(t, paperPlane.position);
        paperPlane.lookAt(along(Math.min(1, t + 0.02), posVec));
        // Two slow rolls on the way out. Seen from behind a paper plane is only a thin line, and
        // the rolls keep turning its wings towards the viewer.
        paperPlane.rotateZ(t * Math.PI * 4);
        paperPlane.scale.setScalar(2.4);
        paperPlane.visible = true;
      } else {
        // The moment it is gone: one bright twinkle where it vanished.
        if (sent >= LAUNCH_TIME && glintAt < launchedAt) glintAt = time;
        if (sent >= LAUNCH_TIME + 3) launchedAt = -1;
        // Fly a lazy circle round the summit, always pointing where it is about to be.
        const a = time * 0.45;
        const at = (angle: number, out: THREE.Vector3): THREE.Vector3 =>
          out.set(SUMMIT.x + Math.cos(angle) * 13, SUMMIT.y + 6 + Math.sin(angle * 2.3) * 1.8, SUMMIT.z + Math.sin(angle) * 13);
        at(a, paperPlane.position);
        paperPlane.lookAt(at(a + 0.25, posVec));
        paperPlane.rotateZ(-0.5);
        // After a send it stays away for a couple of seconds, then grows back on its circle.
        const size = sent < 0 ? 1 : smoothstep(sent - LAUNCH_TIME - 2);
        paperPlane.visible = size > 0.001;
        paperPlane.scale.setScalar(2.4 * Math.max(size, 0.001));
      }
    }

    balloons.forEach((b, i) => {
      b.mesh.position.set(b.x + Math.sin(time * 0.07 + i * 2.1) * 9, b.y + Math.sin(time * 0.45 + i) * 1.6, b.z);
      b.mesh.rotation.y = time * 0.05 + i;
      // Popped, it is gone in a blink, and a new one swells up in its place a moment later.
      const age = secrets.age('home-balloon', time, i);
      const size = still ? 1 : age < 0.12 ? 1 - age / 0.12 : age < 1.4 ? 0 : smoothstep((age - 1.4) / 2.6);
      b.mesh.scale.setScalar(b.s * Math.max(size, 0.001));
    });

    if (wingsLeft && wingsRight) {
      birdSeeds.forEach((bird, i) => {
        const a = bird.phase + time * bird.speed;
        posVec.set(bird.cx + Math.cos(a) * bird.r, bird.cy + Math.sin(a * 1.7 + i) * 2.5, bird.cz + Math.sin(a) * bird.r);
        // Turn the bird to face along its circle. Going the other way round the circle flips it by half a turn.
        yawQuat.setFromAxisAngle(UP, -a + (bird.speed < 0 ? Math.PI : 0));
        const flap = Math.sin(time * 8 + i * 1.9) * 0.55;
        scaleVec.setScalar(1.5);
        quaternion.copy(yawQuat).multiply(flapQuat.setFromAxisAngle(FORWARD, flap));
        wingsRight?.setMatrixAt(i, matrix.compose(posVec, quaternion, scaleVec));
        quaternion.copy(yawQuat).multiply(flapQuat.setFromAxisAngle(FORWARD, -flap));
        wingsLeft?.setMatrixAt(i, matrix.compose(posVec, quaternion, scaleVec));
      });
      wingsLeft.instanceMatrix.needsUpdate = true;
      wingsRight.instanceMatrix.needsUpdate = true;
    }

    if (clouds) {
      cloudSeeds.forEach((c, i) => {
        const x = ((c.x + time * c.speed + 350) % 700) - 350;
        posVec.set(x, c.y, c.z);
        quaternion.identity();
        scaleVec.setScalar(c.s);
        clouds?.setMatrixAt(i, matrix.compose(posVec, quaternion, scaleVec));
      });
      clouds.instanceMatrix.needsUpdate = true;
      cloudMaterial?.emissive.copy(skyUniforms.uHorizon.value);
    }

    if (fireflies) {
      fireflies.position.y = Math.sin(time * 0.6) * 0.5;
      (fireflies.material as THREE.PointsMaterial).opacity = 0.65 + Math.sin(time * 2.1) * 0.25;
    }

    if (snow) {
      // Only worth drawing (and moving) once the climb up the mountain has started.
      snow.visible = progress > 0.55;
      if (snow.visible && !still) {
        const flakes = snow.geometry.getAttribute('position') as THREE.BufferAttribute;
        const floor = SUMMIT.y - 25;
        for (let i = 0; i < flakes.count; i++) {
          let y = flakes.getY(i) - snowSpeeds[i] * dt;
          // A flake that reaches the bottom of the snowy volume goes back to the top of it.
          if (y < floor) y += 65;
          flakes.setY(i, y);
          flakes.setX(i, flakes.getX(i) + Math.sin(time * 0.8 + i) * dt * 0.5);
        }
        flakes.needsUpdate = true;
      }
    }

    // Redraw the shadows only if the lit patch or the sun has moved, or a shadow caster is mid-animation.
    if (shadowDirty || shadowLook.distanceToSquared(camLook) > 0.0004 || shadowSun.distanceToSquared(sunDir) > 1e-8) {
      renderer.shadowMap.needsUpdate = true;
      shadowLook.copy(camLook);
      shadowSun.copy(sunDir);
      shadowDirty = false;
    }

    renderer.render(scene, camera);
  };

  // --- text in the world ------------------------------------------------------
  // Each block of 3D text stands at a fixed spot in the world: where it would sit on screen with
  // the camera resting at its stop (or side trip), a set distance in front of that view, and
  // with its feet on the ground where its placement asks for that. The camera then moves about
  // it like anything else in the scene. scene/anchors.ts does the working out.
  const labelBack = new THREE.Vector3();
  const homeCam = new THREE.Vector3();
  const homeLook = new THREE.Vector3();
  const size = { width: 1, height: 1 };
  const screen: Screen = { width: 1, height: 1, fov: 45 };

  /** The view a block is laid out for: the camera at rest at its side trip, or at its stop of the trail. */
  const homeOf = (block: Block, route: View, trips: Record<PlaceId, PlaceView>): void => {
    if (block.place) {
      homeCam.copy(trips[block.place].cam);
      homeLook.copy(trips[block.place].look);
      return;
    }
    // Each leg of the route starts at one stop's camera and ends at the next one's.
    if (block.stop === 0) route.legs[0].getPointAt(0, homeCam);
    else route.legs[block.stop - 1].getPointAt(1, homeCam);
    homeLook.copy(route.looks[block.stop]);
  };

  const fitLabels = (width: number, height: number): void => {
    screen.width = width;
    screen.height = height;
    screen.fov = view.fov;
    labels.forEach((label) => label.fit(width));
    toast?.fit(width);
    caption?.fit(width);
  };

  const standLabel = (label: Label, anchor: Anchor): void => {
    const { block, group } = label;
    homeOf(block, view, places);
    size.width = label.textWidth;
    size.height = label.textHeight;
    standBlock(block, size, screen, homeCam, homeLook, anchor, footingAt);
    group.position.copy(anchor.position);
    group.quaternion.copy(anchor.quaternion);
    group.scale.setScalar(anchor.unit);
    // Brought up to date by hand because the pointer is checked against it before this frame is drawn.
    group.updateMatrixWorld(true);
  };

  /**
   * Whether the camera is somewhere a block of the trail's text can be read from: in front of
   * it, neither too far off nor about to fly through it, and with it roughly in the picture.
   * Text that is already showing gets a little more leeway (`was`), so it does not flicker in
   * and out at the edge of any of those limits.
   */
  const inReach = (anchor: Anchor, was: boolean): boolean => {
    const slack = was ? 1.3 : 1;
    posVec.copy(anchor.position).sub(camera.position);
    // How far in front of the lens the text is, measured straight ahead.
    const ahead = -posVec.dot(labelBack);
    if (ahead < (anchor.depth * 0.36) / slack || ahead > anchor.depth * 3.2 * slack) return false;
    // From behind, the words would read backwards.
    if (scaleVec.set(0, 0, 1).applyQuaternion(anchor.quaternion).dot(posVec) > 0) return false;
    posVec.copy(anchor.position).project(camera);
    return Math.abs(posVec.x) < 1.05 * slack && Math.abs(posVec.y) < 1.15 * slack;
  };

  /**
   * The wedges of ground that have to stay clear of trees so nothing grows in front of the words.
   * Worked out for a laptop and for a phone, so the forest is the same on every screen.
   */
  const sightlines = (): Sightline[] => {
    const lines: Sightline[] = [];
    const anchor = createAnchor();
    PLANTED_FOR.forEach(([width, height]) => {
      const route = buildView(width / height);
      const trips = buildPlaces(width / height);
      labels.forEach((label) => {
        const measured = label.measure(width);
        homeOf(label.block, route, trips);
        standBlock(label.block, measured, { width, height, fov: route.fov }, homeCam, homeLook, anchor, footingAt);
        lines.push(sightline(anchor, measured, homeCam));
      });
    });
    return lines;
  };

  const resize = (): void => {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    // 1.5 at most: a full 2x Retina frame is nearly twice the pixels for a difference that is
    // hard to see on soft low-poly shapes. Then the pixel ceiling, then the adaptive quality.
    const ceiling = Math.sqrt(MAX_PIXELS / (width * height));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5, ceiling) * quality);
    // false: let CSS decide the canvas size, only the drawing buffer is resized here.
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    view = buildView(camera.aspect);
    places = buildPlaces(camera.aspect);
    camera.fov = view.fov;
    camera.updateProjectionMatrix();
    fitLabels(width, height);
  };

  // --- adaptive quality ------------------------------------------------------
  // Frame times are sampled over a short window. If the window is slow, the resolution is
  // lowered one step as a trial. If that trial does not clearly speed things up, the slowness
  // was never about pixels (a 30 fps battery saver cap, a throttled background window), so the
  // resolution goes straight back and no further trials are made.
  const samples: number[] = [];
  let settling = 20;
  let trial: { quality: number; frameTime: number } | null = null;
  let qualityLocked = false;

  const watchFrameRate = (delta: number): void => {
    // A gap this long means the tab was hidden or the page was busy loading, not that drawing is slow.
    if (qualityLocked || delta > 0.25) return;
    // The first frames after a change are skipped: resizing the drawing buffer causes a hitch of its own.
    if (settling > 0) {
      settling--;
      return;
    }
    samples.push(delta);
    if (samples.length < 60) return;
    // The middle value rather than the average, so a few stray long frames do not sway the result.
    const frameTime = samples.sort((a, b) => a - b)[30];
    samples.length = 0;
    settling = 20;

    if (trial) {
      // A step removes a third of the pixels. If drawing them was the hold-up, frames get much quicker.
      if (frameTime > trial.frameTime * 0.85) {
        quality = trial.quality;
        qualityLocked = true;
        resize();
      }
      trial = null;
      return;
    }
    // Slower than about 50 frames a second, and still room to go lower.
    if (frameTime > 0.02 && quality > 0.55) {
      trial = { quality, frameTime };
      quality *= 0.8;
      resize();
    }
  };

  resize();
  update();

  const files = MODEL_FILES + FONT_FILES;
  let arrived = 0;
  const count = (): void => options.onProgress?.(++arrived / files);

  const ready = Promise.all([loadModels(count), loadFonts(count)]).then(([models, fonts]) => {
    if (disposed) return;
    BLOCKS.forEach((block) => {
      const label = track(createLabel(block, fonts));
      labels.push(label);
      anchors.push(createAnchor());
      shown.push(false);
      scene.add(label.group);
    });
    toast = track(createLabel(SECRET_TOAST, fonts));
    scene.add(toast.group);
    caption = track(createLabel(CAPTION, fonts));
    scene.add(caption.group);
    const outside = options.data?.weather;
    if (outside) labels.forEach((label) => label.type('weather', `${outside.summary} in norwich right now`));
    // The words come first: where they stand decides where trees and grass may not grow.
    populate(models, sightlines());
    showSecretCount();
    fitLabels(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight);
  });

  return {
    setProgress(value: number): void {
      target = value;
    },
    setPointer(x: number, y: number): void {
      pointer.set(x, y);
      pointerMoved = true;
      pointerActive = true;
    },
    releasePointer(): void {
      pointerActive = false;
    },
    poke(): void {
      poked = true;
    },
    linkAt(): string | null {
      if (hoveredLink) return hoveredLink;
      // A board leads to its project's own spot, the same as the project's name in the text does.
      return hoveredBoard === null ? null : `go:${PROJECTS[hoveredBoard].place}`;
    },
    goTo(next: PlaceId | null): void {
      trip = next;
    },
    setField(field: FieldName, text: string): void {
      labels.forEach((label) => label.type(field, text));
    },
    shake(): void {
      labels.forEach((label) => {
        if (label.active) label.shake();
      });
    },
    launch: launchPlane,
    key(key: string): void {
      keys.push(key.toLowerCase());
      if (keys.length > CHEAT.length) keys.shift();
      if (keys.length === CHEAT.length && keys.every((pressed, i) => pressed === CHEAT[i])) festivalDue = true;
    },
    plantFlag(name: string, saved: boolean): void {
      const at = extras?.plant(name, clock.elapsedTime);
      if (at) say(saved ? `${name} was here` : `${name} was here. it won’t be kept this time though.`, at, clock.elapsedTime);
    },
    snapshot(): string {
      // Drawn again right here: the browser clears a WebGL canvas once the frame has been shown,
      // so reading it at any other moment gives a blank picture.
      // Without the page's own words in it. A postcard has its greeting written over the view,
      // and the two lots of lettering would run into each other.
      const words = [...labels, toast, caption].filter((label): label is Label => label !== null);
      const showing = words.map((label) => label.group.visible);
      words.forEach((label) => {
        label.group.visible = false;
      });
      renderer.render(scene, camera);
      const picture = canvas.toDataURL('image/jpeg', 0.92);
      words.forEach((label, i) => {
        label.group.visible = showing[i];
      });
      return picture;
    },
    begin(): void {
      if (lettersLandedAt === 0) lettersLandedAt = performance.now();
    },
    resize,
    ready,
    dispose(): void {
      disposed = true;
      cancelAnimationFrame(frame);
      disposables.forEach((item) => item.dispose());
      renderer.dispose();
    },
  };
}
