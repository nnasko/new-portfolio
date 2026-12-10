import * as THREE from 'three';
import type { Block, Line } from '../../world/content';
import { countFound, findEgg } from '../../world/eggs';
import { createAnchor, standBlock, type Anchor, type Screen } from '../../world/scene/anchors';
import { loadProps, loadTextures, SURFACES, TEXTURE_FILES } from '../../world/scene/assets';
import { createLabel, FONT_FILES, loadFonts, type Fonts, type Label } from '../../world/scene/labels';
import { clamp01, smoothstep } from '../../world/scene/progress';
import { secretsLine, type RoomContent } from '../types';

// The stage both indoor pages are played on. It owns everything the two have in common: the
// renderer, the camera's glide from stop to stop as the page scrolls, the 3D text, the pointer,
// and the little pop-up words a secret says when it is found. What is actually in the room (the
// furniture, the lights, what each secret does) comes from a RoomSet: see studio.ts and desk.ts.

export type Triple = [number, number, number];

/** Where the camera rests at one stop. */
export interface Viewpoint {
  cam: Triple;
  look: Triple;
  /** The same for a tall phone screen, which sees a much narrower slice of the room. */
  narrowCam?: Triple;
  narrowLook?: Triple;
  /** Extra points the camera flies through on its way here from the stop before. */
  via?: Triple[];
}

/** What a set gets to build its room with. */
export interface Stage {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** True for visitors who have asked for less motion: things then change state without moving about. */
  still: boolean;
  /** The plain flat-shaded material every model is drawn with, coloured by the model itself. */
  solid: THREE.MeshLambertMaterial;
  /** The geometry of one of the set's models. */
  model(name: string): THREE.BufferGeometry;
  /** The material, or materials, to draw a model with: textured models come split into groups. */
  skin(geometry: THREE.BufferGeometry): THREE.Material | THREE.Material[];
  /** Stands one of the set's models in the room. `turn` is in radians about the upright axis. */
  put(name: string, x: number, y: number, z: number, scale?: number, turn?: number): THREE.Mesh;
  /** Hands something over to be disposed of with the room. */
  track<T extends { dispose(): void }>(item: T): T;
  /** Makes something clickable. The pointer turns into a hand over it. */
  clickable(target: THREE.Object3D, onClick: () => void): void;
  /** Pops a word or two up over a spot in the room, as small 3D text that fades away again. */
  say(at: THREE.Vector3, text: string): void;
  /**
   * A few words of 3D text that stay where the set puts them: written on a note, say. They are
   * laid out as on a wide screen whatever the screen is, so they always fit what they are written
   * on. The set places and scales `group` itself. Its origin is the middle of the words, and one
   * unit is one CSS pixel of text until it is scaled.
   */
  write(lines: Line[], width?: number): Label;
  /**
   * Marks a secret as found and says `text` over the spot. The first time, the pop-up also
   * says how many have been found so far.
   */
  secret(id: string, at: THREE.Vector3, text: string): void;
}

/** A room once it is built: called every frame to move whatever moves. */
export interface Act {
  /** `journey` is how far down the page the visitor is, in stops: 1.5 is half way from stop 1 to stop 2. */
  update(dt: number, time: number, journey: number): void;
}

export interface RoomSet {
  /** Model files this room needs, as paths under /world without the .glb. */
  props: readonly string[];
  /** One viewpoint per stop of the page's content. */
  views: Viewpoint[];
  /** What is behind everything. */
  background: string;
  /** How far the camera leans with the pointer, in world units. */
  lean: number;
  /** Where the camera glides in from when the page opens, measured from its first viewpoint. */
  arrive: Triple;
  /** How high the surface the text stands on is at a point: the floor, or the top of the desk. */
  ground(x: number, z: number): number;
  build(stage: Stage): Act;
}

export interface RoomOptions {
  reducedMotion: boolean;
  /** Called when the pointer moves on to or off something clickable in the scene. */
  onHover?(clickable: boolean): void;
  /** Called as the models and fonts arrive, with the share that has loaded so far, 0 to 1. */
  onProgress?(loaded: number): void;
}

export interface Room {
  /** Overall scroll progress through the page, 0 to 1. */
  setProgress(progress: number): void;
  /** Pointer position as -1..1 on both axes. Leans the camera and drives hover. */
  setPointer(x: number, y: number): void;
  /** The pointer has left the page, or a touch has ended: nothing is being pointed at any more. */
  releasePointer(): void;
  /** A press at the current pointer position. Makes the 3D text under it jump. */
  poke(): void;
  /**
   * A click at the current pointer position. Returns where the link under it leads, or null.
   * If it landed on one of the room's clickable things instead, that thing does its trick.
   */
  click(): string | null;
  /** Starts the opening. Call once the scene is on show. */
  begin(): void;
  resize(): void;
  dispose(): void;
  /** Resolves once the models are in the scene. */
  ready: Promise<void>;
}

// A block of text is on show while the page is within this many stops of its own. The second
// figure is for text that is already showing, so it does not flicker at the edge.
const SHOW_WITHIN = 0.4;
const KEEP_WITHIN = 0.46;
// Seconds a pop-up stays before it folds away.
const POPUP_TIME = 2.6;
// How near a screen edge a pop-up may come, in CSS pixels. Four times this at the top and bottom,
// which clears the page's links.
const POPUP_MARGIN = 18;
// The screen width fixed words in the scene are laid out for.
const WIDE_SCREEN = 1440;
// The widest shape of window the words are laid out for, as width over height. See resize().
const WIDEST = 16 / 9;
// Most pixels drawn per frame, the same ceiling as the home page.
const MAX_PIXELS = 3.2e6;

interface Popup {
  label: Label;
  at: THREE.Vector3;
  age: number;
}

interface Clickable {
  target: THREE.Object3D;
  onClick(): void;
}

export function createRoom(canvas: HTMLCanvasElement, content: RoomContent, set: RoomSet, options: RoomOptions): Room {
  const still = options.reducedMotion;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(set.background);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.3, 600);

  const disposables: { dispose(): void }[] = [];
  let disposed = false;
  const track = <T extends { dispose(): void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const solid = track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  // One material for each kind of surface a model can have. Until the textures have loaded they are all the plain one.
  const skins: THREE.MeshLambertMaterial[] = SURFACES.map(() => solid);

  // --- camera path -----------------------------------------------------------
  let cams: THREE.Vector3[] = [];
  let looks: THREE.Vector3[] = [];
  let legs: THREE.CatmullRomCurve3[] = [];
  const buildRoute = (aspect: number): number => {
    // 0 on a desktop-shaped screen, 1 on a tall phone. The same measure the home page uses.
    const narrow = clamp01((1.25 - aspect) / 0.8);
    cams = set.views.map((view) => new THREE.Vector3(...view.cam).lerp(new THREE.Vector3(...(view.narrowCam ?? view.cam)), narrow));
    looks = set.views.map((view) => new THREE.Vector3(...view.look).lerp(new THREE.Vector3(...(view.narrowLook ?? view.look)), narrow));
    legs = [];
    for (let i = 0; i < cams.length - 1; i++) {
      const via = (set.views[i + 1].via ?? []).map((point) => new THREE.Vector3(...point));
      legs.push(new THREE.CatmullRomCurve3([cams[i], ...via, cams[i + 1]], false, 'centripetal'));
    }
    // A tall screen gets a wider lens, as on the home page.
    return 45 + narrow * 20;
  };

  // --- state -----------------------------------------------------------------
  const clock = new THREE.Clock();
  let target = 0;
  let progress = 0;
  let begunAt = 0;
  let frame = 0;
  const pointer = new THREE.Vector2();
  let pointerActive = false;
  let poked = false;
  const lean = new THREE.Vector2();
  const raycaster = new THREE.Raycaster();
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const right = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const arrive = new THREE.Vector3(...set.arrive);

  let fonts: Fonts | null = null;
  const labels: Label[] = [];
  const anchors: Anchor[] = [];
  const shown: boolean[] = [];
  const size = { width: 1, height: 1 };
  const screen: Screen = { width: 1, height: 1, fov: 45 };
  const popups: Popup[] = [];
  // Scratch values for keeping a pop-up on the screen.
  const popupSpot = new THREE.Vector3();
  const unturn = new THREE.Quaternion();
  // Words the set has written into the scene itself.
  const notes: Label[] = [];
  const clickables: Clickable[] = [];
  let hoveredLink: string | null = null;
  let hoveredThing: Clickable | null = null;
  let wasClickable = false;
  let act: Act | null = null;

  const writeSecrets = (): void => {
    const line = secretsLine(countFound(content.eggs), content.eggs.length);
    // Every block is told. Only the one with a line for it shows it.
    labels.forEach((label) => label.type('secrets', line));
  };

  // --- pop-ups ---------------------------------------------------------------
  const say = (at: THREE.Vector3, text: string, small?: string): void => {
    if (!fonts) return;
    // Laid out like any other block of text, but it is placed by hand (above the spot, facing the
    // camera) rather than for a stop, so the placement fields are never read.
    const block: Block = {
      stop: 0, align: 'center', width: 380, depth: 1,
      wide: { x: 0.5, y: 0.5, ax: 0.5, ay: 0.5 },
      narrow: { x: 0.5, y: 0.5, ax: 0.5, ay: 0.5 },
      lines: [{ kind: 'lead', text }, ...(small ? [{ kind: 'note' as const, text: small }] : [])],
    };
    const label = createLabel(block, fonts);
    label.fit(screen.width);
    scene.add(label.group);
    popups.push({ label, at: at.clone(), age: 0 });
    // Clicking away at something should not stack a tower of words over it.
    while (popups.length > 3) {
      const oldest = popups.shift();
      if (oldest) {
        scene.remove(oldest.label.group);
        oldest.label.dispose();
      }
    }
  };

  const stage: Stage = {
    scene,
    camera,
    still,
    solid,
    model: () => {
      throw new Error('Models are not loaded yet');
    },
    skin: (geometry) => (geometry.groups.length ? skins : solid),
    put(name, x, y, z, scale = 1, turn = 0) {
      const geometry = stage.model(name);
      const mesh = new THREE.Mesh(geometry, stage.skin(geometry));
      mesh.position.set(x, y, z);
      mesh.rotation.y = turn;
      mesh.scale.setScalar(scale);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      scene.add(mesh);
      return mesh;
    },
    track,
    clickable(target, onClick) {
      clickables.push({ target, onClick });
    },
    say: (at, text) => say(at, text),
    write(lines, width = 400) {
      if (!fonts) throw new Error('Fonts are not loaded yet');
      // Only the lines, the width and the alignment are read: the rest is what a block must have.
      const block: Block = {
        stop: 0, align: 'center', width, depth: 1,
        wide: { x: 0.5, y: 0.5, ax: 0.5, ay: 0.5 },
        narrow: { x: 0.5, y: 0.5, ax: 0.5, ay: 0.5 },
        lines,
      };
      const label = track(createLabel(block, fonts));
      label.fit(WIDE_SCREEN);
      scene.add(label.group);
      notes.push(label);
      return label;
    },
    secret(id, at, text) {
      const fresh = findEgg(id);
      // Ids that are not on the room's list still do their trick, they are just not counted.
      const counted = content.eggs.includes(id);
      const found = countFound(content.eggs);
      say(at, text, fresh && counted ? `secret ${found} of ${content.eggs.length}` : undefined);
      if (fresh) writeSecrets();
    },
  };

  // --- per frame ---------------------------------------------------------------
  const update = (): void => {
    frame = requestAnimationFrame(update);
    const dt = Math.min(clock.getDelta(), 0.1);
    const time = clock.elapsedTime;
    if (!legs.length) return;

    // Ease towards the scroll position instead of jumping to it, so wheel steps feel like a glide.
    progress = still ? target : progress + (target - progress) * (1 - Math.exp(-dt * 4.2));
    const last = cams.length - 1;
    const journey = clamp01(progress) * last;
    const seg = Math.min(last - 1, Math.floor(journey));
    const u = journey - seg;
    // The camera never parks, as on the home page: it slows to about half speed as it passes
    // each stop and keeps going, so the page always answers the scroll wheel.
    const e = u * 0.55 + smoothstep(u) * 0.45;
    legs[seg].getPointAt(e, camPos);
    camLook.copy(looks[seg]).lerp(looks[seg + 1], e);
    if (!still && begunAt > 0) {
      // A short glide in from further back when the page first appears.
      camPos.addScaledVector(arrive, 1 - smoothstep((performance.now() - begunAt) / 2400));
    }

    lean.lerp(pointer, 1 - Math.exp(-dt * 3));
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    camera.updateMatrixWorld();
    // Lean sideways and up/down with the pointer, keeping the same thing in view.
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    if (!still) {
      camera.position.addScaledVector(right, lean.x * set.lean);
      camera.position.y += lean.y * set.lean * 0.5;
      camera.lookAt(camLook);
      camera.updateMatrixWorld();
    }

    // Re-aimed every frame, not only when the pointer moves: the camera drifts under a still pointer.
    if (pointerActive) raycaster.setFromCamera(pointer, camera);
    const introDone = begunAt > 0 && (still || performance.now() - begunAt > 900);
    hoveredLink = null;
    labels.forEach((label, i) => {
      const { block, group } = label;
      // Every frame, not only on a resize: the secrets line changes how tall its block is.
      size.width = label.textWidth;
      size.height = label.textHeight;
      const anchor = standBlock(block, size, screen, cams[block.stop], looks[block.stop], anchors[i], set.ground);
      group.position.copy(anchor.position);
      group.quaternion.copy(anchor.quaternion);
      group.scale.setScalar(anchor.unit);
      // Brought up to date by hand because the pointer is checked against it before this frame is drawn.
      group.updateMatrixWorld(true);
      shown[i] = introDone && Math.abs(journey - block.stop) < (shown[i] ? KEEP_WITHIN : SHOW_WITHIN);
      label.update(dt, time, shown[i], pointerActive ? raycaster.ray : null, poked, still);
      hoveredLink ??= label.link();
    });

    // Pop-ups face the camera, drift upwards a little and are sized like text on the page,
    // however far away the thing they are about is.
    camera.getWorldDirection(forward);
    for (let i = popups.length - 1; i >= 0; i--) {
      const popup = popups[i];
      popup.age += dt;
      const { group } = popup.label;
      group.position.copy(popup.at);
      if (!still) group.position.y += popup.age * 0.25;
      group.quaternion.copy(camera.quaternion);
      const distance = Math.max(1, forward.dot(camPos.copy(group.position).sub(camera.position)));
      // World units to one CSS pixel, this far from the camera.
      const unit = (2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / screen.height;
      group.scale.setScalar(unit);
      // Kept on the screen, and under the page's links: a thing near an edge would otherwise say
      // half of its words off it. Worked out in the camera's own space, where x is across the
      // screen and y is up it.
      popupSpot.copy(group.position).sub(camera.position).applyQuaternion(unturn.copy(camera.quaternion).invert());
      const reachX = Math.max(0, screen.width / 2 - popup.label.textWidth / 2 - POPUP_MARGIN) * unit;
      const reachY = Math.max(0, screen.height / 2 - popup.label.textHeight / 2 - POPUP_MARGIN * 4) * unit;
      popupSpot.x = THREE.MathUtils.clamp(popupSpot.x, -reachX, reachX);
      popupSpot.y = THREE.MathUtils.clamp(popupSpot.y, -reachY, reachY);
      group.position.copy(popupSpot.applyQuaternion(camera.quaternion)).add(camera.position);
      popup.label.update(dt, time, popup.age < POPUP_TIME, null, false, still);
      if (popup.age > POPUP_TIME && !popup.label.active) {
        scene.remove(group);
        popup.label.dispose();
        popups.splice(i, 1);
      }
    }

    notes.forEach((note) => note.update(dt, time, introDone, null, false, still));

    // What the pointer is on. A link in the text wins over a thing behind it.
    hoveredThing = null;
    if (pointerActive && !hoveredLink && clickables.length) {
      let nearest = Infinity;
      clickables.forEach((thing) => {
        const hit = raycaster.intersectObject(thing.target, true)[0];
        if (hit && hit.distance < nearest) {
          nearest = hit.distance;
          hoveredThing = thing;
        }
      });
    }
    const clickable = hoveredLink !== null || hoveredThing !== null;
    if (clickable !== wasClickable) {
      wasClickable = clickable;
      options.onHover?.(clickable);
    }
    poked = false;

    act?.update(dt, time, journey);
    renderer.render(scene, camera);
  };

  const resize = (): void => {
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    // 1.5 at most: a full 2x Retina frame is nearly twice the pixels for a difference that is
    // hard to see on soft low-poly shapes.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(MAX_PIXELS / (width * height))));
    // false: let CSS decide the canvas size, only the drawing buffer is resized here.
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.fov = buildRoute(camera.aspect);
    camera.updateProjectionMatrix();
    // The words are laid out as if the window were no wider than this. They are placed by how far
    // across the screen they sit, so on a very wide window they were pushed out through the side
    // wall of the room and hidden behind it. Past this shape the extra width only shows more room.
    screen.width = Math.min(width, height * WIDEST);
    screen.height = height;
    screen.fov = camera.fov;
    labels.forEach((label) => label.fit(screen.width));
    popups.forEach((popup) => popup.label.fit(screen.width));
  };

  resize();
  update();

  const files = set.props.length + TEXTURE_FILES + FONT_FILES;
  let arrived = 0;
  const count = (): void => options.onProgress?.(++arrived / files);

  const ready = Promise.all([loadProps(set.props, count), loadTextures(count), loadFonts(count)]).then(
    ([models, textures, loadedFonts]) => {
      if (disposed) return;
      fonts = loadedFonts;
      SURFACES.forEach((surface, i) => {
        const map = textures[surface];
        if (!map) return;
        track(map);
        map.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        // The texture is laid over the model's own colours: it only adds the boards, the weave and so on.
        skins[i] = track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, map }));
      });
      stage.model = (name: string): THREE.BufferGeometry => {
        const geometry = models[name];
        if (!geometry) throw new Error(`The room has no model called ${name}`);
        return geometry;
      };
      Object.values(models).forEach((geometry) => track(geometry));

      content.blocks.forEach((block) => {
        const label = track(createLabel(block, loadedFonts));
        labels.push(label);
        anchors.push(createAnchor());
        shown.push(false);
        scene.add(label.group);
      });
      writeSecrets();
      act = set.build(stage);
      labels.forEach((label) => label.fit(screen.width));
    },
  );

  return {
    setProgress(value: number): void {
      target = value;
    },
    setPointer(x: number, y: number): void {
      pointer.set(x, y);
      pointerActive = true;
    },
    releasePointer(): void {
      pointerActive = false;
    },
    poke(): void {
      poked = true;
    },
    click(): string | null {
      if (hoveredLink) return hoveredLink;
      // Read into a local first: the frame loop clears and sets it again 60 times a second.
      const thing = hoveredThing as Clickable | null;
      thing?.onClick();
      return null;
    },
    begin(): void {
      if (begunAt === 0) begunAt = performance.now();
    },
    resize,
    ready,
    dispose(): void {
      disposed = true;
      cancelAnimationFrame(frame);
      popups.forEach((popup) => popup.label.dispose());
      disposables.forEach((item) => item.dispose());
      renderer.dispose();
    },
  };
}
