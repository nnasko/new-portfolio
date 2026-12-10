import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Models exported by scripts/blender/build_world_models.py, one object per file.
const PROP_NAMES = [
  'pine_a', 'pine_b', 'rock', 'bush', 'tent', 'campfire', 'flame', 'signpost', 'board', 'plane', 'cloud', 'flag',
  'balloon_a', 'balloon_b', 'boat', 'grass', 'flowers',
  // The side trips, the wildlife and the bits and pieces by each project board.
  'easel', 'pencil', 'brush', 'cabin', 'hammer', 'mill', 'wheel', 'cog', 'lookout',
  'rabbit', 'fox', 'duck', 'survey', 'parcels', 'hive', 'postbox',
  // More life: the flock, the lake, the camp, the cable car and a visitor from further away.
  'sheep', 'van', 'campseat', 'picnic', 'kite', 'sailboat', 'lily', 'frog', 'fish', 'nessie',
  'snowman', 'telescope', 'owl', 'owl_head', 'pylon', 'gondola', 'ufo', 'waymark',
  'waterfall', 'bell', 'bell_swing', 'tractor', 'haybale', 'bottle',
  'toolboard', 'trophy',
] as const;

export type PropName = (typeof PROP_NAMES)[number];

/**
 * What a face of a model is made of. The Blender script gives each face a material with one of
 * these names. `plain` is the model's own colours and nothing else. Every other one also has a
 * painted texture of the same name in /world/textures (boards, stonework, roof shingles...),
 * which is laid over those colours.
 */
export const SURFACES = ['plain', 'planks', 'timber', 'stone', 'shingles', 'plaster', 'cloth'] as const;
export type Surface = (typeof SURFACES)[number];
const TEXTURED = SURFACES.filter((surface) => surface !== 'plain');

/** How many files loadModels() fetches, for the loading screen's count. */
export const MODEL_FILES = PROP_NAMES.length + 3 + TEXTURED.length;

export interface Letter {
  geometry: THREE.BufferGeometry;
  /** Where the letter sits along the word, in the model's own units. */
  x: number;
}

/** A model with a skeleton and the moves made for it, kept whole so the bones can be animated. */
export interface Rig {
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
}

export interface Models {
  /**
   * A model that is `plain` all over has no groups. Any other has one group for each surface it
   * uses, and the group's material index is that surface's place in SURFACES.
   */
  props: Record<PropName, THREE.BufferGeometry>;
  letters: Letter[];
  /** The walker on the trail: one skinned mesh with walk, run, climb, cheer, wave and idle clips. */
  hiker: Rig;
  /** A deer: one skinned mesh with graze, idle and alert clips. The scene makes a copy for each deer. */
  deer: Rig;
  /** The painted texture of every surface that has one. */
  textures: Partial<Record<Surface, THREE.Texture>>;
}

/**
 * A model as a single geometry. A model with more than one surface arrives from the file as one
 * mesh per surface. Those are joined back together, with a group for each, so the model can
 * still be placed, turned and animated as one thing.
 */
function modelGeometry(root: THREE.Object3D, name: string): THREE.BufferGeometry {
  const parts: { geometry: THREE.BufferGeometry; surface: number }[] = [];
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const material = child.material as THREE.Material;
    // A name the scene does not know is treated as plain.
    const surface = Math.max(0, SURFACES.indexOf(material.name as Surface));
    parts.push({ geometry: child.geometry as THREE.BufferGeometry, surface });
  });
  if (!parts.length) throw new Error(`Model ${name} has no mesh`);
  if (parts.length === 1 && parts[0].surface === 0) return parts[0].geometry;

  const merged = mergeGeometries(parts.map((part) => part.geometry), true);
  // Only happens if the parts do not all carry the same attributes (colours and texture coordinates).
  if (!merged) throw new Error(`Model ${name} has parts that cannot be joined`);
  // mergeGeometries numbers the groups in the order it was given the parts.
  merged.groups.forEach((group, i) => {
    group.materialIndex = parts[i].surface;
  });
  return merged;
}

const gltfLoader = new GLTFLoader();

/** Loads a set of models from /world by name, in parallel. `onLoad` is called once for each file as it arrives. */
export async function loadProps<T extends string>(
  names: readonly T[],
  onLoad?: () => void,
): Promise<Record<T, THREE.BufferGeometry>> {
  const files = await Promise.all(
    names.map(async (name) => {
      const file = await gltfLoader.loadAsync(`/world/${name}.glb`);
      onLoad?.();
      return file;
    }),
  );
  const props = {} as Record<T, THREE.BufferGeometry>;
  names.forEach((name, i) => {
    props[name] = modelGeometry(files[i].scene, name);
  });
  return props;
}

/** How many files loadTextures() fetches. */
export const TEXTURE_FILES = TEXTURED.length;

/** Loads the painted texture of every surface that has one. */
export async function loadTextures(onLoad?: () => void): Promise<Partial<Record<Surface, THREE.Texture>>> {
  const loader = new THREE.TextureLoader();
  const painted = await Promise.all(
    TEXTURED.map(async (surface) => {
      const texture = await loader.loadAsync(`/world/textures/${surface}.png`);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      // Model files measure texture coordinates from the top of the image, three.js from the bottom.
      texture.flipY = false;
      onLoad?.();
      return texture;
    }),
  );
  const textures: Partial<Record<Surface, THREE.Texture>> = {};
  TEXTURED.forEach((surface, i) => {
    textures[surface] = painted[i];
  });
  return textures;
}

/**
 * Loads everything the trail world needs, in parallel. Only the geometry of a model is kept:
 * the scene supplies its own materials. `onLoad` is called once for each file as it arrives.
 */
export async function loadModels(onLoad?: () => void): Promise<Models> {
  // Unlike the props, the hiker and the deer are not boiled down to bare geometry: the skeleton
  // and the animations are the point of them.
  const rig = (name: string): Promise<Rig> =>
    gltfLoader.loadAsync(`/world/${name}.glb`).then((file: GLTF): Rig => {
      onLoad?.();
      return { scene: file.scene, clips: file.animations };
    });
  const [props, hiker, deer, letterFile, textures] = await Promise.all([
    loadProps(PROP_NAMES, onLoad),
    rig('hiker'),
    rig('deer'),
    gltfLoader.loadAsync('/world/letters.glb').then((file: GLTF) => {
      onLoad?.();
      return file;
    }),
    loadTextures(onLoad),
  ]);

  const letters: Letter[] = [];
  letterFile.scene.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      letters.push({ geometry: child.geometry as THREE.BufferGeometry, x: child.position.x });
    }
  });
  letters.sort((a, b) => a.x - b.x);

  return { props, letters, hiker, deer, textures };
}
