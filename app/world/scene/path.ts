import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { hash } from './terrain';

// The footpath's own pieces. They are simple enough to make here, and there are hundreds of
// them, so each is a handful of triangles with its colours baked in, like the Blender models.

const STONE = new THREE.Color('#C6C3BA');
const MOSS = new THREE.Color('#6FA35A');
const BARK = new THREE.Color('#6B4A2E');
const CUT_WOOD = new THREE.Color('#D2A76C');

/**
 * A flagstone about one unit across: an uneven polygon with a chamfered edge, lying on y 0 and
 * carrying on a little below it so it never shows a gap on rough ground. `variant` picks one
 * of a few shapes, so a run of them does not look stamped out.
 */
export function slabGeometry(variant: number): THREE.BufferGeometry {
  const sides = 6 + (variant % 3);
  const rim: THREE.Vector3[] = [];
  const top: THREE.Vector3[] = [];
  for (let i = 0; i < sides; i++) {
    const angle = ((i + (hash(i, 60 + variant) - 0.5) * 0.5) / sides) * Math.PI * 2;
    const radius = 0.5 * (0.82 + hash(i, 70 + variant) * 0.36);
    rim.push(new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius));
    // The top face is smaller than the outline and not quite level.
    top.push(new THREE.Vector3(Math.cos(angle) * radius * 0.8, 0.12 + hash(i, 80 + variant) * 0.03, Math.sin(angle) * radius * 0.8));
  }
  const centre = new THREE.Vector3(0, 0.145, 0);

  const positions: number[] = [];
  const colours: number[] = [];
  const colour = new THREE.Color();
  const normal = new THREE.Vector3();
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, shade: number, mossy = false): void => {
    // Turn the triangle to face outwards and up, whichever way round its corners were given.
    normal.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
    const outwards = normal.x * (a.x + b.x + c.x) + normal.z * (a.z + b.z + c.z) + normal.y * 0.6;
    const corners = outwards >= 0 ? [a, b, c] : [a, c, b];
    colour.copy(mossy ? MOSS : STONE).multiplyScalar(shade);
    corners.forEach((corner) => {
      positions.push(corner.x, corner.y, corner.z);
      colours.push(colour.r, colour.g, colour.b);
    });
  };
  const at = (point: THREE.Vector3, y: number): THREE.Vector3 => new THREE.Vector3(point.x, y, point.z);

  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    // The side wall, darker, from under the ground to the start of the chamfer.
    face(at(rim[i], -0.14), at(rim[j], -0.14), at(rim[j], 0.07), 0.7);
    face(at(rim[i], -0.14), at(rim[j], 0.07), at(rim[i], 0.07), 0.7);
    // The chamfer, catching the light.
    const lit = 1.04 + hash(i, 90 + variant) * 0.06;
    face(at(rim[i], 0.07), at(rim[j], 0.07), top[j], lit);
    face(at(rim[i], 0.07), top[j], top[i], lit);
    // The top. One face of the third shape has moss on it.
    face(top[i], top[j], centre, 0.93 + hash(i, 100 + variant) * 0.1, variant % 3 === 2 && i === 1);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  geometry.computeVertexNormals();
  return geometry;
}

/** Paints a whole geometry one colour, or two: `ends` for the faces that point along X. */
function painted(geometry: THREE.BufferGeometry, body: THREE.Color, ends?: THREE.Color): THREE.BufferGeometry {
  const flat = geometry.toNonIndexed();
  flat.computeVertexNormals();
  const normals = flat.getAttribute('normal');
  const colours = new Float32Array(normals.count * 3);
  for (let i = 0; i < normals.count; i++) {
    const colour = ends && Math.abs(normals.getX(i)) > 0.9 ? ends : body;
    colours.set([colour.r, colour.g, colour.b], i * 3);
  }
  flat.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  // The pieces are merged, and merging needs every piece to carry the same attributes.
  flat.deleteAttribute('uv');
  geometry.dispose();
  return flat;
}

/**
 * A step for the climbs: a log lying along X, half sunk, pinned by a stake at each end.
 * Its origin is on the ground in the middle of the path.
 */
export function logStepGeometry(): THREE.BufferGeometry {
  const log = painted(new THREE.CylinderGeometry(0.19, 0.17, 2.7, 7).rotateZ(Math.PI / 2).translate(0, 0.06, 0), BARK, CUT_WOOD);
  const stakes = [-1.05, 1.05].map((x) =>
    painted(new THREE.CylinderGeometry(0.06, 0.08, 0.62, 5).translate(x, 0.12, 0.24), BARK.clone().multiplyScalar(0.8)),
  );
  const merged = mergeGeometries([log, ...stakes]);
  [log, ...stakes].forEach((piece) => piece.dispose());
  return merged;
}
