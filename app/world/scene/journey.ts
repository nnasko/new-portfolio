import * as THREE from 'three';
import { clamp01 } from './progress';
import { CAMP, SUMMIT, TERRACE } from './terrain';

type Triple = [number, number, number];

export interface Stop {
  /** Where the camera rests at this stop, and what it looks at. */
  cam: Triple;
  look: Triple;
  /** Extra points the camera flies through on its way here from the previous stop. */
  via: Triple[];
  /** Sideways shift on wide screens, so the subject sits clear of the text in the bottom left. */
  cardShift?: number;
  /** How much further back the camera stands on a tall phone screen (0.5 means half as far again). */
  narrowPull?: number;
  skyTop: string;
  skyHorizon: string;
  sun: string;
  /** Direction towards the sun. Low y means a low sun and long shadows. */
  sunDir: Triple;
  light: string;
  lightIntensity: number;
  ambient: number;
  /** 0 for a daytime sky, 1 for stars fully out. */
  night: number;
}

// One entry per section of the page, in scroll order. The sky runs through a
// whole day on the way: misty dawn, bright morning, forest noon, dusk, sunset.
export const STOPS: Stop[] = [
  {
    // Home: the name on its hill, sun coming up behind the far mountain.
    cam: [0, 13.5, 43], look: [0, 11.2, 0], via: [], narrowPull: 1.2,
    skyTop: '#9CCBE8', skyHorizon: '#F8DDB8', sun: '#FFC45E', sunDir: [0.34, 0.15, -1],
    light: '#FFE3BC', lightIntensity: 2.3, ambient: 1.15, night: 0,
  },
  {
    // About: the camp by the lake. The camera climbs over the letters to get here.
    // Shifted to the left on a wide screen, which slides the tent out from behind the text.
    cam: [CAMP.x + 9, 6.2, CAMP.z + 22], look: [CAMP.x + 8, 2.4, CAMP.z - 4], via: [[0, 27, 8], [6, 15, -40]],
    cardShift: -8,
    skyTop: '#58AEE4', skyHorizon: '#D2EDF8', sun: '#FFF3C8', sunDir: [0.55, 0.55, -0.5],
    light: '#FFF5E0', lightIntensity: 2.7, ambient: 1.2, night: 0,
  },
  {
    // Skills: down among the trees.
    cam: [5, 6, -205], look: [-1, 7.5, -246], via: [[14, 9, -150]],
    skyTop: '#4AA3D6', skyHorizon: '#C4E6D2', sun: '#FFFBE0', sunDir: [0.25, 0.9, -0.3],
    light: '#F4FFE4', lightIntensity: 2.5, ambient: 1.1, night: 0,
  },
  {
    // Work: the shelf part way up the mountain, where the project boards stand.
    cam: [TERRACE.x, TERRACE.y + 5.8, TERRACE.z + 36], look: [TERRACE.x, TERRACE.y + 3.8, TERRACE.z],
    via: [[-16, 22, -300]], cardShift: -5.5, narrowPull: 0.5,
    skyTop: '#6A69B4', skyHorizon: '#F4BDA4', sun: '#FFB880', sunDir: [-0.5, 0.42, 0.55],
    light: '#FFCDA6', lightIntensity: 2.4, ambient: 1.0, night: 0.3,
  },
  {
    // Contact: the summit at sunset, looking into the sun.
    cam: [SUMMIT.x + 26, SUMMIT.y + 13, SUMMIT.z + 34], look: [SUMMIT.x, SUMMIT.y + 3, SUMMIT.z], via: [[44, 84, -396]],
    skyTop: '#3C3572', skyHorizon: '#FF9C5E', sun: '#FFD27A', sunDir: [-0.62, 0.05, -0.78],
    light: '#FF9E60', lightIntensity: 2.5, ambient: 1.3, night: 1,
  },
];

export interface View {
  /** One flight path per leg of the trip, from one stop's camera position to the next. */
  legs: THREE.CatmullRomCurve3[];
  /** What the camera looks at when it is resting at each stop. */
  looks: THREE.Vector3[];
  /** Vertical field of view, in degrees. */
  fov: number;
}

/**
 * Works out the camera route for a screen shape. A tall phone screen sees a much
 * narrower slice of the world than a desktop one, so there the lens is widened and
 * the camera stands further back at the stops that need the room.
 */
export function buildView(aspect: number): View {
  // 0 on a desktop-shaped screen, 1 on a tall phone.
  const narrow = clamp01((1.25 - aspect) / 0.8);
  const looks: THREE.Vector3[] = [];
  const cams: THREE.Vector3[] = [];
  STOPS.forEach((stop) => {
    // The text only sits beside the subject on wide screens, so only shift there.
    const shift = (stop.cardShift ?? 0) * (1 - narrow);
    const look = new THREE.Vector3(...stop.look);
    const cam = new THREE.Vector3(...stop.cam);
    look.x += shift;
    cam.x += shift;
    // Step back along the line of sight: same framing, more of it in view.
    cam.sub(look).multiplyScalar(1 + narrow * (stop.narrowPull ?? 0)).add(look);
    looks.push(look);
    cams.push(cam);
  });

  const legs: THREE.CatmullRomCurve3[] = [];
  for (let i = 0; i < STOPS.length - 1; i++) {
    const points = [cams[i], ...STOPS[i + 1].via.map((v) => new THREE.Vector3(...v)), cams[i + 1]];
    legs.push(new THREE.CatmullRomCurve3(points, false, 'centripetal'));
  }
  return { legs, looks, fov: 45 + narrow * 20 };
}
