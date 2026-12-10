import * as THREE from 'three';
import { EXTRAS } from '../../cv/content';
import type { Act, RoomSet, Stage, Viewpoint } from './createRoom';
import {
  addClockHands, createPuffs, createSnowGlobe, createSparkle, createTimeline, easeOut, glowing, hitBall, hump,
  paintCode, painted, paintMark, paintMountain, pull, spring,
} from './kit';

// The desk: one long desk, lamp-lit, with the CV laid out along it. The camera travels from left
// to right and stops once for each part: the printed CV, the textbooks, a stop for each job, the
// skills on their sticky notes, and the globe and the dumbbell at the far end.
//
// At every stop the words stand on the left half of the desk and the things they are about are
// on the right half, so neither hides the other. The camera sees less of the desk near its front
// edge than at the back, so things at the front are kept nearer the middle of each stop, and
// nothing on the desk sits far enough right to show up behind the next stop's words.
//
// Sizes are in desk units, about 3 cm each, the same as scripts/blender/build_room_models.py,
// which makes the models. Its (x, y, z) is (x, z, -y) here. The desk top is y = 0.

const STOPS = 8;
/** How far apart the stops are along the desk. */
const SPACING = 38;
// The desk top: where it starts, how long it is, and its front and back edges. Matches the model.
const TOP = { left: -26, length: 324, front: 12, back: -13 };
// The desk lamp's bulb, measured from the middle of its foot.
const LAMP_BULB = new THREE.Vector3(4.3, 9.0, 0);
// How tall the stack of textbooks is.
const BOOKS_TOP = 5.1;
// Where the laptop's lid is hinged, measured from the middle of its base.
const LAPTOP_HINGE = new THREE.Vector3(0, 0.42, -3.6);
// The globe: how high its middle sits on the stand, and how far its axis leans, in radians.
const GLOBE = { height: 5.1, tilt: (23 * Math.PI) / 180 };
// The house's three front windows: across, up, and how far out from its middle the wall is.
const HOUSE_WINDOWS: [number, number][] = [[-1.2, 1.79], [0.95, 1.79], [0.95, 0.89]];
const HOUSE_FRONT = 1.14;

const MODELS = [
  'desktop', 'desk_lamp', 'cv_sheet', 'pen', 'pencil', 'pen_pot', 'rubber_duck', 'books', 'certificate', 'notebook',
  'laptop_base', 'laptop_lid', 'phone', 'clipboard', 'house', 'a_frame', 'tape', 'cards', 'boxes', 'tape_roll',
  'paper_plane', 'tablet', 'stopwatch', 'blocks', 'sticky', 'sticky_pad', 'headphones', 'globe_stand', 'globe_ball',
  'passport', 'goggles', 'dumbbell', 'photos', 'corkboard', 'pin', 'mug', 'snowglobe', 'pot', 'leaves', 'flower',
  'frames', 'clock', 'keyboard', 'mouse',
] as const;

const WARM = '#FFD39A';
// Sticky notes come in colours dark enough for white writing to show on them.
const NOTE_COLOURS = ['#1E9E5A', '#2F6F7A', '#B8433A', '#C96A3F', '#5B4B8A'];
// The six colours of the puzzle cube's faces: +x, -x, +y, -y, +z, -z.
const CUBE_COLOURS = ['#C0392B', '#E67E22', '#F4F1E8', '#E2B23C', '#1E9E5A', '#2F6F9A'];
// The turns that scramble the cube: which axis (0 = x, 1 = y, 2 = z), which layer along it, and which way.
const SCRAMBLE: [number, number, number][] = [[0, 1, 1], [1, -1, 1], [2, 1, -1], [0, -1, 1], [1, 1, -1]];
const AXES = ['x', 'y', 'z'] as const;

function build(stage: Stage): Act {
  const { scene, solid, still, camera } = stage;
  /** Stands a model on the desk, `dx` to the right of where the camera stops for `stop`. */
  const put = (name: (typeof MODELS)[number], stop: number, dx: number, y: number, z: number, scale = 1, turn = 0): THREE.Mesh =>
    stage.put(`room/${name}`, stop * SPACING + dx, y, z, scale, turn);
  const timeline = createTimeline(still);
  const at = new THREE.Vector3();
  /** A point over one of the things on the desk, for the words it says. */
  const over = (thing: THREE.Object3D, lift: number): THREE.Vector3 => thing.getWorldPosition(at).add(new THREE.Vector3(0, lift, 0.5));

  // --- light -------------------------------------------------------------------
  // A dim room. Most of the light is a pool that travels along the desk with the camera, as if
  // every stretch of it had its own lamp, with the far ends falling into shadow.
  const sky = new THREE.HemisphereLight('#B9A894', '#140E0A', 0.42);
  scene.add(sky);
  const key = new THREE.DirectionalLight('#FFE6C4', 0.85);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.05;
  Object.assign(key.shadow.camera, { left: -36, right: 36, top: 30, bottom: -30, near: 1, far: 90 });
  scene.add(key, key.target);
  const pool = new THREE.PointLight(WARM, 150, 0, 1.6);
  scene.add(pool);

  // --- the desk and the wall behind it ---------------------------------------------
  stage.put('room/desktop', TOP.left, 0, 0);

  // Fairy lights strung along the wall, a loop between every two pins. They hang low enough to
  // stay clear of the page's links at the top of the screen, and far enough out from the wall to
  // pass in front of the frames on it.
  const BULBS = 11;
  const loops = Math.ceil(TOP.length / SPACING);
  const bulbs = new THREE.InstancedMesh(
    stage.track(new THREE.SphereGeometry(0.3, 8, 6)),
    stage.track(new THREE.MeshBasicMaterial({ toneMapped: false })),
    loops * BULBS,
  );
  const wire: THREE.Vector3[] = [];
  const bulbColours = ['#FFE2A8', '#FFB86B', '#8FE8B0'].map((hex) => new THREE.Color(hex));
  const place = new THREE.Matrix4();
  for (let loop = 0; loop < loops; loop++) {
    for (let i = 0; i <= BULBS; i++) {
      const t = i / BULBS;
      const x = TOP.left + 4 + (loop + t) * SPACING;
      // A parabola is near enough to how a string really hangs.
      const y = 12.4 - 4 * t * (1 - t) * 2.0;
      wire.push(new THREE.Vector3(x, y, TOP.back + 1.5));
      if (i === BULBS) continue;
      const index = loop * BULBS + i;
      bulbs.setMatrixAt(index, place.makeTranslation(x + SPACING / BULBS / 2, y - 0.35 - 2 * (1 / BULBS) * (1 - 2 * t), TOP.back + 1.5));
      bulbs.setColorAt(index, bulbColours[index % 3]);
    }
  }
  bulbs.frustumCulled = false;
  scene.add(bulbs);
  scene.add(new THREE.Line(
    stage.track(new THREE.BufferGeometry().setFromPoints(wire)),
    stage.track(new THREE.LineBasicMaterial({ color: '#0E0B09' })),
  ));

  // Stars on the wall, which only show once the lamp is switched off.
  const starSpots: number[] = [];
  for (let i = 0; i < 420; i++) {
    // Scattered by a fixed rule, not at random, so they are in the same places on every visit.
    starSpots.push(TOP.left + ((i * 0.618034) % 1) * TOP.length, 1.8 + ((i * 0.754877) % 1) * 13, TOP.back + 0.2);
  }
  const stars = createSparkle(starSpots, 0.5);
  stage.track(stars.points.geometry);
  stage.track(stars.points.material as THREE.Material);
  scene.add(stars.points);

  // --- stop 0: the CV itself, under the lamp ------------------------------------------
  const lampFoot = new THREE.Vector3(4.8, 0, -8.6);
  const lamp = put('desk_lamp', 0, lampFoot.x, 0, lampFoot.z);
  const bulbSpot = lampFoot.clone().add(LAMP_BULB);
  const bulbMaterial = stage.track(glowing('#FFE9C4'));
  const bulb = new THREE.Mesh(stage.track(new THREE.SphereGeometry(0.55, 10, 8)), bulbMaterial);
  bulb.position.copy(bulbSpot);
  scene.add(bulb);
  const lampGlow = new THREE.PointLight(WARM, 46, 0, 1.6);
  lampGlow.position.copy(bulbSpot).add(new THREE.Vector3(0.6, -1.2, 0.4));
  scene.add(lampGlow);
  // Secret: the lamp really is the light switch.
  let lightsOn = true;
  // 1 with the lamp on, 0 with it off. Eased, so the room dims and does not snap.
  let glow = 1;
  const lampHit = hitBall(2.6);
  lampHit.position.set(LAMP_BULB.x - 0.4, LAMP_BULB.y + 0.8, 0);
  lamp.add(lampHit);
  stage.clickable(lampHit, () => {
    lightsOn = !lightsOn;
    stage.secret('cv-lamp', at.copy(bulbSpot).add(new THREE.Vector3(1, 3.4, 0.5)), lightsOn ? 'and there was light' : 'click. look at the wall');
  });

  put('cv_sheet', 0, 10, 0, 2.4, 1, -0.1);
  put('pen', 0, 14.6, 0, 2.6, 1, 0.6);
  put('pen_pot', 0, 17, 0, -9.2, 1, 0.4);
  put('a_frame', 0, 17.5, 8.2, TOP.back + 0.55);

  // A mug of coffee. Secret: somebody takes a sip.
  const mugSpot = new THREE.Vector3(16, 0, -3.4);
  const mug = put('mug', 0, mugSpot.x, 0, mugSpot.z, 1, 2.3);
  const mugTop = mugSpot.clone().setY(3.1);
  const steam = createPuffs('#F4F1E8', 0.3, still ? undefined : mugTop);
  stage.track(steam.mesh.geometry);
  stage.track(steam.mesh.material as THREE.Material);
  scene.add(steam.mesh);
  stage.clickable(mug, () => {
    timeline.play(1.1, (t) => {
      mug.position.y = hump(t) * 3;
      mug.rotation.z = hump(t) * 0.7;
    });
    steam.burst(mugTop, 8);
    stage.secret('cv-mug', at.copy(mugTop).setY(7.5), 'slurp');
  });

  // Secret: the rubber duck. Every desk that has seen code written on it has one.
  const duck = put('rubber_duck', 0, 11.6, 0, -6.4, 1.15, 0.35);
  const duckHit = hitBall(1.9);
  duckHit.position.y = 1.2;
  duck.add(duckHit);
  stage.clickable(duckHit, () => {
    timeline.play(0.5, (t) => {
      // Squeezed flat and let go.
      const squeeze = hump(t) * 0.32;
      duck.scale.set(1.15 * (1 + squeeze * 0.6), 1.15 * (1 - squeeze), 1.15 * (1 + squeeze * 0.6));
    });
    stage.secret('cv-duck', over(duck, 5.2), 'quack');
  });

  // --- stop 1: education ---------------------------------------------------------------
  const booksSpot = new THREE.Vector3(SPACING + 6, 0, -5.2);
  stage.put('room/books', booksSpot.x, 0, booksSpot.z, 1, 0.12);
  put('certificate', 1, 13.2, 0, -9.4, 1, -0.14);
  put('notebook', 1, 7, 0, 5.2, 1, 0.22);
  put('pencil', 1, 14.6, 0, 0.4, 1, -0.5);

  // Secret: a puzzle cube on top of the books. A click scrambles it, another solves it.
  const CELL = 0.72;
  const cube = new THREE.Group();
  cube.position.set(booksSpot.x + 0.4, BOOKS_TOP + CELL * 1.5, booksSpot.z + 0.2);
  cube.rotation.y = 0.55;
  scene.add(cube);
  const pivot = new THREE.Group();
  cube.add(pivot);
  const colour = new THREE.Color();
  const cubelets: THREE.Mesh[] = [];
  for (let x = -1; x <= 1; x++) {
    for (let y = -1; y <= 1; y++) {
      for (let z = -1; z <= 1; z++) {
        const shape = stage.track(new THREE.BoxGeometry(CELL * 0.93, CELL * 0.93, CELL * 0.93));
        const colours: number[] = [];
        // A box is six faces of four corners each, in the order +x, -x, +y, -y, +z, -z. Only
        // faces on the outside of the whole cube get a colour: the rest are the dark plastic.
        const outside = [x === 1, x === -1, y === 1, y === -1, z === 1, z === -1];
        outside.forEach((shown, face) => {
          colour.set(shown ? CUBE_COLOURS[face] : '#17191B');
          for (let corner = 0; corner < 4; corner++) colours.push(colour.r, colour.g, colour.b);
        });
        shape.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
        const cubelet = new THREE.Mesh(shape, solid);
        cubelet.position.set(x * CELL, y * CELL, z * CELL);
        cubelet.castShadow = true;
        cube.add(cubelet);
        cubelets.push(cubelet);
      }
    }
  }
  /** Gives one layer of the cube a quarter turn, then calls `done`. */
  const twist = ([axis, layer, way]: [number, number, number], done: () => void): void => {
    const members = cubelets.filter((cubelet) => Math.round(cubelet.position.getComponent(axis) / CELL) === layer);
    pivot.rotation.set(0, 0, 0);
    cube.updateMatrixWorld(true);
    // The layer is handed to a pivot for the length of the turn, and handed back afterwards.
    members.forEach((member) => pivot.attach(member));
    timeline.play(0.32, (t) => {
      pivot.rotation[AXES[axis]] = easeOut(t) * way * (Math.PI / 2);
    }, () => {
      cube.updateMatrixWorld(true);
      members.forEach((member) => {
        cube.attach(member);
        // Snapped back on to the grid, so tiny errors do not add up over many turns.
        member.position.set(
          Math.round(member.position.x / CELL) * CELL, Math.round(member.position.y / CELL) * CELL, Math.round(member.position.z / CELL) * CELL,
        );
      });
      done();
    });
  };
  let scrambled = false;
  let turning = false;
  const cubeHit = hitBall(CELL * 2.4);
  cube.add(cubeHit);
  stage.clickable(cubeHit, () => {
    if (!turning) {
      turning = true;
      // Solving is the same turns backwards, each one the other way.
      const moves = scrambled
        ? [...SCRAMBLE].reverse().map(([axis, layer, way]): [number, number, number] => [axis, layer, -way])
        : SCRAMBLE;
      scrambled = !scrambled;
      const run = (i: number): void => {
        if (i === moves.length) turning = false;
        else twist(moves[i], () => run(i + 1));
      };
      run(0);
    }
    stage.secret('cv-cube', over(cube, 3.4), scrambled ? 'scrambled. click again' : 'solved');
  });

  // --- stop 2: Lancaster University, front end -------------------------------------------
  const laptop = put('laptop_base', 2, 8, 0, -1.2, 1, -0.1);
  const lid = new THREE.Mesh(stage.model('room/laptop_lid'), solid);
  lid.castShadow = true;
  lid.position.copy(LAPTOP_HINGE);
  const LID_OPEN = -0.3;
  lid.rotation.x = LID_OPEN;
  laptop.add(lid);
  const pictures = [
    painted((ctx, w, h) => paintCode(ctx, w, h, 5)),
    painted(paintMountain),
    painted(paintMark),
  ].map((texture) => stage.track(texture));
  const screenMaterial = stage.track(new THREE.MeshBasicMaterial({ map: pictures[0], toneMapped: false }));
  const display = new THREE.Mesh(stage.track(new THREE.PlaneGeometry(10.2, 6.4)), screenMaterial);
  display.position.set(0, 3.75, 0.15);
  lid.add(display);
  const screenGlow = new THREE.PointLight('#9FE8C0', 14, 0, 1.6);
  screenGlow.position.set(2 * SPACING + 8, 4, 2.5);
  scene.add(screenGlow);
  // Secret: shut the laptop. Opening it again shows something else on the screen.
  let lidOpen = true;
  let picture = 0;
  stage.clickable(laptop, () => {
    lidOpen = !lidOpen;
    if (lidOpen) {
      picture = (picture + 1) % pictures.length;
      screenMaterial.map = pictures[picture];
    }
    const from = lid.rotation.x;
    const to = lidOpen ? LID_OPEN : Math.PI / 2 - 0.03;
    timeline.play(0.7, (t) => {
      lid.rotation.x = from + (to - from) * easeOut(t);
    });
    stage.secret('cv-laptop', over(laptop, 9.5), lidOpen ? 'back to it' : 'taking a break');
  });
  put('phone', 2, 16.2, 0, -0.6, 1, 0.3);
  put('headphones', 2, 18.6, 0, -8.2, 1.35, 0.5);

  // --- stop 3: Kyurkchiev Group and PropScribe ---------------------------------------------
  put('clipboard', 3, 8.4, 0, 2.6, 1, 0.1);
  put('tape', 3, 6.5, 0, -10, 1, 2.95);
  put('cards', 3, 15.9, 0, 1, 1, -0.2);
  put('frames', 3, 9.5, 7.4, TOP.back + 0.06, 1.45);
  // Secret: somebody is at home in the model house.
  const house = put('house', 3, 14, 0, -6.4, 1.15, -0.25);
  const windowMaterial = stage.track(glowing('#FFD98A'));
  const pane = stage.track(new THREE.PlaneGeometry(0.56, 0.66));
  const panes = HOUSE_WINDOWS.map(([x, y]) => {
    const light = new THREE.Mesh(pane, windowMaterial);
    light.position.set(x, y, HOUSE_FRONT);
    light.visible = false;
    house.add(light);
    return light;
  });
  let atHome = false;
  stage.clickable(house, () => {
    atHome = !atHome;
    panes.forEach((light) => {
      light.visible = atHome;
    });
    stage.secret('cv-house', over(house, 7.4), atHome ? 'somebody is home' : 'lights out');
  });

  // --- stop 4: Surplush ---------------------------------------------------------------------
  put('boxes', 4, 11, 0, -5.6, 0.85, 0.08);
  put('tape_roll', 4, 5.6, 0, 5, 1, 0.3);
  // Secret: an order sheet folded into a paper dart. It does a lap of the desk and lands again.
  const planeHome = new THREE.Vector3(4 * SPACING + 13.6, 0.55, 3);
  const plane = new THREE.Mesh(stage.model('room/paper_plane'), solid);
  plane.castShadow = true;
  plane.position.copy(planeHome);
  // Its nose is its +Z, so a quarter turn points it along the desk, the way it sets off.
  plane.rotation.y = Math.PI / 2;
  scene.add(plane);
  const flightPath = (t: number, out: THREE.Vector3): THREE.Vector3 =>
    out.set(planeHome.x + Math.sin(t * Math.PI * 2) * 8, planeHome.y + Math.sin(t * Math.PI) * 7, planeHome.z - (1 - Math.cos(t * Math.PI * 2)) * 6);
  const ahead = new THREE.Vector3();
  let flying = false;
  const planeHit = hitBall(2.6);
  plane.add(planeHit);
  stage.clickable(planeHit, () => {
    if (!flying && !still) {
      flying = true;
      timeline.play(3.2, (t) => {
        flightPath(t, plane.position);
        plane.lookAt(flightPath(Math.min(1, t + 0.01), ahead));
      }, () => {
        flying = false;
        plane.position.copy(planeHome);
        plane.rotation.set(0, Math.PI / 2, 0);
      });
    }
    stage.secret('cv-plane', at.copy(planeHome).add(new THREE.Vector3(0, 4.4, 0)), 'order dispatched');
  });

  // --- stop 5: Engage Media --------------------------------------------------------------------
  put('tablet', 5, 8.8, 0, -6.6, 1, -0.15);
  put('blocks', 5, 15.4, 0, -2.4, 1, 0.2);
  const wallClock = put('clock', 5, -7, 8.2, TOP.back + 0.06, 2.3);
  const setClock = addClockHands(wallClock, stage.track);
  // Secret: the stopwatch. Its hand creeps round until it is clicked, then it races.
  const stopwatch = put('stopwatch', 5, 9.4, 0, 5.4, 1.2, 0.25);
  const sweep = stage.track(new THREE.BoxGeometry(0.06, 0.02, 1.2));
  // Moved so the hand turns about its foot and not its middle.
  sweep.translate(0, 0, -0.5);
  const sweepHand = new THREE.Mesh(sweep, stage.track(new THREE.MeshBasicMaterial({ color: '#B8433A' })));
  sweepHand.position.y = 0.58;
  stopwatch.add(sweepHand);
  let sweepTurn = 0;
  let racing = 0;
  const watchHit = hitBall(2.1);
  stopwatch.add(watchHit);
  stage.clickable(watchHit, () => {
    racing = 2.4;
    if (still) sweepTurn += 1.3;
    stage.secret('cv-stopwatch', over(stopwatch, 3.6), '20% quicker');
  });

  // --- stop 6: skills, one sticky note each ------------------------------------------------------
  const BOARD_SCALE = 0.9;
  const boardSpot = new THREE.Vector3(6 * SPACING + 1, 6.4, TOP.back + 0.7);
  stage.put('room/corkboard', boardSpot.x, boardSpot.y, boardSpot.z, BOARD_SCALE);
  // How far the face of the cork is in front of the board's middle.
  const corkFace = 0.3 * BOARD_SCALE;
  const skills = (EXTRAS.find((extra) => extra.label === 'Technical Skills')?.text ?? '').toLowerCase().split(', ');
  const noteMaterials = NOTE_COLOURS.map((hex) => stage.track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, color: hex, side: THREE.DoubleSide })));
  const pinMaterials = ['#F4F1E8', '#E2B23C'].map((hex) => stage.track(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, color: hex })));
  const stickyShape = stage.model('room/sticky');
  const pinShape = stage.model('room/pin');
  const COLUMNS = 7;
  const NOTE = 3.6;
  const GAP = 0.56;
  skills.forEach((skill, i) => {
    const column = i % COLUMNS;
    const row = Math.floor(i / COLUMNS);
    const note = new THREE.Mesh(stickyShape, noteMaterials[(i * 3 + row) % noteMaterials.length]);
    note.position.set(
      boardSpot.x + (column - (COLUMNS - 1) / 2) * (NOTE + GAP),
      boardSpot.y + (0.5 - row) * (NOTE + GAP),
      boardSpot.z + corkFace + 0.04,
    );
    // The model is 3 across. Every note is stuck on a little crooked, each in its own way.
    note.scale.setScalar(NOTE / 3);
    note.rotation.z = Math.sin(i * 2.3) * 0.07;
    scene.add(note);
    const pin = new THREE.Mesh(pinShape, pinMaterials[i % 2]);
    pin.position.set(0, 1.18, 0.05);
    pin.scale.setScalar(0.42);
    note.add(pin);
    // The skill itself, written on the note. One unit of the words is one pixel until scaled.
    const words = stage.write([{ kind: 'strong', text: skill }], 300);
    const scale = Math.min(0.031, (NOTE * 0.84) / Math.max(1, words.textWidth));
    words.group.scale.setScalar(scale);
    words.group.position.copy(note.position).add(new THREE.Vector3(0, -0.15, 0.1));
    words.group.rotation.z = note.rotation.z;
  });
  put('mouse', 6, 16.6, 0, 0.4, 5, -0.2);
  put('sticky_pad', 6, 15.5, 0, -6.4, 1, -0.3);
  put('pen', 6, 9.5, 0, 6.6, 1, 1.75);
  // Secret: the keyboard. It likes being typed on.
  const keyboard = put('keyboard', 6, 8.6, 0, 0.6, 5, 0.05);
  stage.clickable(keyboard, () => {
    timeline.play(0.6, (t) => {
      keyboard.position.y = Math.abs(Math.sin(t * Math.PI * 5)) * 0.25 * (1 - t);
    });
    stage.secret('cv-keys', over(keyboard, 4), 'clack clack clack');
  });

  // --- stop 7: languages and interests ---------------------------------------------------------------
  // Secret: the globe. Give it a spin.
  const stand = put('globe_stand', 7, 8.2, 0, -7.4, 1, 0.3);
  const axis = new THREE.Group();
  axis.position.y = GLOBE.height;
  // Leans the ball's axis over to the right, the way the stand's arc holds it.
  axis.rotation.z = -GLOBE.tilt;
  stand.add(axis);
  const ball = new THREE.Mesh(stage.model('room/globe_ball'), solid);
  ball.castShadow = true;
  axis.add(ball);
  let spin = 0;
  stage.clickable(ball, () => {
    spin = 11;
    if (still) ball.rotation.y += 2;
    stage.secret('cv-globe', over(stand, 10.6), 'zdravey. that is hello in bulgarian');
  });

  // Secret: the passport gets a stamp.
  const passport = put('passport', 7, 6.6, 0, 5.2, 1, 0.2);
  stage.clickable(passport, () => {
    timeline.play(0.9, (t) => {
      passport.position.y = hump(t) * 1.6;
      passport.rotation.z = Math.sin(t * Math.PI * 4) * 0.12 * (1 - t);
    });
    stage.secret('cv-passport', over(passport, 4), 'stamped. where next?');
  });
  put('photos', 7, 11.6, 0, 6, 0.75, 0.05);
  put('goggles', 7, 9.4, 0, -0.4, 1, -0.3);

  // Secret: three reps with the dumbbell.
  const dumbbell = put('dumbbell', 7, 15.6, 0, -1.4, 1, 0.45);
  stage.clickable(dumbbell, () => {
    timeline.play(1.8, (t) => {
      dumbbell.position.y = Math.abs(Math.sin(t * Math.PI * 3)) * 3.4;
      dumbbell.rotation.x = Math.sin(t * Math.PI * 3) * 0.2;
    });
    stage.secret('cv-dumbbell', over(dumbbell, 7.4), 'three reps. easy');
  });

  // Secret: the home page's mountain in a snow globe. Give it a shake.
  const globeSpot = new THREE.Vector3(7 * SPACING + 14.4, 0, -8.8);
  const snowGlobeModel = stage.put('room/snowglobe', globeSpot.x, 0, globeSpot.z, 1.15, 0.5);
  const snowGlobe = createSnowGlobe(snowGlobeModel, stage.track);
  stage.clickable(snowGlobe.hit, () => {
    snowGlobe.shake();
    timeline.play(0.7, (t) => {
      snowGlobeModel.rotation.z = Math.sin(t * Math.PI * 6) * 0.22 * (1 - t);
      snowGlobeModel.position.y = hump(t) * 0.9;
    });
    stage.secret('cv-snowglobe', at.copy(globeSpot).setY(7.6), 'it snows on the summit');
  });

  // Secret: the plant. It grows, and in the end it flowers.
  const PLANT = { x: 7 * SPACING + 21.6, z: -8.6 };
  stage.put('room/pot', PLANT.x, 0, PLANT.z, 1.6);
  const leaves = stage.put('room/leaves', PLANT.x, 2.6, PLANT.z, 1.2, 0.7);
  const flower = stage.put('room/flower', PLANT.x - 0.8, 6.6, PLANT.z + 1, 2.6);
  flower.visible = false;
  let growth = 0;
  const leafSize = spring(1.2);
  // Leaves are thin and full of gaps, so the thing to click is a ball around the whole plant.
  const plantHit = hitBall(3.4);
  plantHit.position.y = 3.8;
  leaves.add(plantHit);
  stage.clickable(plantHit, () => {
    growth = (growth + 1) % 4;
    flower.visible = growth === 3;
    if (still) leaves.scale.setScalar(1.2 + growth * 0.24);
    stage.secret('cv-plant', at.set(PLANT.x - 2, 12, PLANT.z), ['back to a sapling', 'it grew', 'still growing', 'it flowered'][growth]);
  });

  let clockTick = 0;
  return {
    update(dt: number, time: number): void {
      timeline.update(dt);

      // The shadows and the pool of light follow the camera along the desk. The shadow light is
      // moved a whole number of shadow-map pixels at a time, or the shadows' edges would shimmer.
      const texel = 72 / 2048;
      const x = Math.round(camera.position.x / texel) * texel;
      key.position.set(x, 36, 20);
      key.target.position.set(x, 0, -2);
      pool.position.set(camera.position.x + 6, 15, 9);

      // The lamp, eased towards on or off.
      glow = still ? Number(lightsOn) : glow + (Number(lightsOn) - glow) * (1 - Math.exp(-dt * 4));
      sky.intensity = 0.05 + glow * 0.37;
      key.intensity = 0.03 + glow * 0.82;
      pool.intensity = glow * 150;
      lampGlow.intensity = glow * 46;
      bulbMaterial.color.set('#FFE9C4').multiplyScalar(0.1 + glow * 0.9);
      screenGlow.intensity = lidOpen ? 14 + (1 - glow) * 12 : 0;
      stars.show(1 - glow);
      stars.update(time);

      // The clock is only moved once a second: that is all a clock needs.
      clockTick += dt;
      if (clockTick > 1) {
        clockTick = 0;
        setClock();
      }
      if (still) return;

      steam.update(dt);
      snowGlobe.update(dt);
      racing = Math.max(0, racing - dt);
      sweepTurn += dt * (racing > 0 ? 9 : 0.5);
      sweepHand.rotation.y = -sweepTurn;
      spin = Math.max(0.25, spin - spin * dt * 0.9);
      ball.rotation.y += spin * dt;
      pull(leafSize, 1.2 + growth * 0.24, 70, 7, dt);
      leaves.scale.setScalar(leafSize.value);
    },
  };
}

const views: Viewpoint[] = Array.from({ length: STOPS }, (_, i): Viewpoint => {
  const x = i * SPACING;
  // On a phone the words need more than half the screen, so the camera stands further back and
  // looks down past the desk's front edge: the desk and everything on it sit in the top half,
  // under the page's links, and the words hang in the dark in front of the desk.
  const view: Viewpoint = { cam: [x, 11.5, 23], look: [x + 2, 3.5, -2], narrowCam: [x + 9, 16, 40], narrowLook: [x + 9, -3.75, 10] };
  // The skills are on the wall, so a phone stands back and looks up at them instead.
  if (i === 6) return { ...view, narrowCam: [x + 1, 11, 45], narrowLook: [x + 1, -3, -13] };
  return view;
});

export const DESK: RoomSet = {
  props: MODELS.map((name) => `room/${name}`),
  views,
  background: '#0D0907',
  lean: 0.5,
  arrive: [0, 2, 5],
  ground: (x, z) => (x > TOP.left && x < TOP.left + TOP.length && z < TOP.front && z > TOP.back ? 0 : -200),
  build,
};
