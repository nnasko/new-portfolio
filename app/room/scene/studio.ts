import * as THREE from 'three';
import type { Act, RoomSet, Stage } from './createRoom';
import {
  addClockHands, clockTime, createPuffs, createSnowGlobe, createSparkle, createTimeline, easeOut, fitHeight, glowing, hitBall, hump, K_DOT, K_OUTLINE,
  paintCode, painted, paintMark, paintMountain, pull, spring,
} from './kit';

// The studio: a small Kyurkchiev Group office in the evening. Ink walls, a green rail, the K. lit
// up on the back wall, and a window on to the home page's mountain at dusk. The camera comes in
// through the missing front wall and visits the desk, the blackboard and the sofa.
//
// Sizes are in room units, four to a metre, the same as scripts/blender/build_room_models.py,
// which makes the models. Its (x, y, z) is (x, z, -y) here.

// Half the room's width and depth, and the height of its walls. Must match the model of the room.
const ROOM = { halfWidth: 22, halfDepth: 15, height: 15 };
// Where the loose book stands, measured from the bookcase's own middle.
const BOOK_GAP = new THREE.Vector3(1.55, 4.62, 0.12);
// The floor lamp's bulb, measured from its foot.
const FLOOR_LAMP_BULB = new THREE.Vector3(0, 7.5, 2.3);
// How far it is from the middle of the K's foot to where the wall mark starts, and how tall the K is.
const SIGN = { x: -14.3, y: 7.7, size: 5.4 };

const MODELS = [
  'studio', 'office_desk', 'monitor', 'keyboard', 'mouse', 'chair_base', 'chair_seat', 'shelf', 'book', 'board',
  'sofa', 'rug', 'table', 'floor_lamp', 'pendant', 'cat_body', 'cat_head', 'pot', 'leaves', 'flower', 'clock',
  'mug', 'snowglobe', 'frames', 'mountain',
] as const;
// Borrowed from the home page, for the view out of the window.
const OUTDOORS = ['pine_a', 'pine_b', 'cloud', 'balloon_a'] as const;

const WARM = '#FFD39A';

function build(stage: Stage): Act {
  const { scene, solid, still } = stage;
  const put = (name: (typeof MODELS)[number], x: number, y: number, z: number, scale = 1, turn = 0): THREE.Mesh =>
    stage.put(`room/${name}`, x, y, z, scale, turn);
  const timeline = createTimeline(still);
  const at = new THREE.Vector3();

  // --- light -----------------------------------------------------------------
  // Evening: not much from the sky, most of it from the lamps.
  const sky = new THREE.HemisphereLight('#7C8CB8', '#2A1D14', 0.75);
  scene.add(sky);
  // Stands in for all the light bouncing about a lit room, and is what casts the shadows.
  const key = new THREE.DirectionalLight('#FFE2BC', 1.1);
  key.position.set(9, 30, 22);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.06;
  Object.assign(key.shadow.camera, { left: -34, right: 34, top: 30, bottom: -30, near: 1, far: 90 });
  scene.add(key);
  // What is left of the daylight, coming in through the window.
  const dusk = new THREE.DirectionalLight('#8C7CC8', 0.35);
  dusk.position.set(8, 9, -30);
  scene.add(dusk);
  const lamp = (x: number, y: number, z: number, colour: string, power: number): THREE.PointLight => {
    const light = new THREE.PointLight(colour, power, 0, 1.6);
    light.position.set(x, y, z);
    scene.add(light);
    return light;
  };

  // --- the room ----------------------------------------------------------------
  put('studio', 0, 0, 0);
  // Dark ground outside, so the room does not seem to float in nothing.
  const ground = new THREE.Mesh(new THREE.CircleGeometry(260, 24), stage.track(new THREE.MeshBasicMaterial({ color: '#080B0A' })));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -1.5;
  scene.add(ground);

  // --- the K. on the wall ---------------------------------------------------------
  const outline = new THREE.Shape(K_OUTLINE.map(([x, y]) => new THREE.Vector2(x, y)));
  const letter = new THREE.Mesh(
    stage.track(new THREE.ExtrudeGeometry(outline, { depth: 0.07, bevelEnabled: false })),
    stage.track(glowing('#FFFEF8')),
  );
  letter.scale.setScalar(SIGN.size);
  letter.position.set(SIGN.x, SIGN.y, -ROOM.halfDepth + 0.05);
  scene.add(letter);
  const dotHome = new THREE.Vector3(SIGN.x + K_DOT[0] * SIGN.size, SIGN.y + K_DOT[1] * SIGN.size, -ROOM.halfDepth + 0.24);
  const dotMaterial = stage.track(glowing('#22B565'));
  const dot = new THREE.Mesh(stage.track(new THREE.CylinderGeometry(K_DOT[2] * SIGN.size, K_DOT[2] * SIGN.size, 0.4, 28)), dotMaterial);
  dot.rotation.x = Math.PI / 2;
  dot.position.copy(dotHome);
  scene.add(dot);
  const signGlow = lamp(SIGN.x + 3, SIGN.y + 2.5, -ROOM.halfDepth + 2.2, '#F2FFF6', 9);

  // Secret: the full stop bounces.
  const dotHit = hitBall(1.1);
  dot.add(dotHit);
  stage.clickable(dotHit, () => {
    timeline.play(1.5, (t) => {
      // Three bounces, each lower than the last, with a squash as it lands.
      const bounce = Math.abs(Math.sin(t * Math.PI * 3)) * (1 - t) ** 1.4;
      dot.position.y = dotHome.y + bounce * 3.2;
      const squash = 1 - Math.max(0, 0.25 - bounce * 2.5) * (1 - t);
      dot.scale.set(1 / squash, 1, squash);
    }, () => {
      dot.position.copy(dotHome);
      dot.scale.setScalar(1);
    });
    stage.secret('hire-dot', at.copy(dotHome).add(new THREE.Vector3(1.6, 2.6, 1)), 'boing');
  });

  // --- the desk --------------------------------------------------------------------
  const DESK = { x: -11, z: -12.5, top: 3 };
  put('office_desk', DESK.x, 0, DESK.z);
  put('keyboard', DESK.x - 1.1, DESK.top, DESK.z + 1.0, 1, 0.04);
  put('mouse', DESK.x + 1.0, DESK.top, DESK.z + 1.05, 1, -0.2);

  // Two screens on the riser. What they show is painted in code, and one of the secrets changes it.
  const screens = [
    painted((ctx, w, h) => paintCode(ctx, w, h, 3)),
    painted((ctx, w, h) => paintCode(ctx, w, h, 11)),
    painted(paintMountain),
    painted(paintMark),
  ].map((texture) => stage.track(texture));
  const glass = stage.track(new THREE.PlaneGeometry(3.5, 2.0));
  const displays = [-3.25, 0.65].map((dx, i) => {
    const monitor = put('monitor', DESK.x + dx, DESK.top + 0.52, DESK.z - 1.3, 1, i === 0 ? 0.16 : -0.16);
    const material = stage.track(new THREE.MeshBasicMaterial({ map: screens[i], toneMapped: false }));
    const display = new THREE.Mesh(glass, material);
    display.position.set(0, 1.95, 0.125);
    monitor.add(display);
    return { monitor, material };
  });
  const screenGlow = lamp(DESK.x - 1.3, DESK.top + 2.2, DESK.z + 0.8, '#9FE8C0', 5);
  let showing = 0;
  displays.forEach(({ monitor }, i) => {
    stage.clickable(monitor, () => {
      showing = (showing + 1) % 3;
      // Code on both, then the mountain and the mark, then the other way round.
      const pair = [[0, 1], [2, 3], [3, 2]][showing];
      displays.forEach((one, k) => {
        one.material.map = screens[pair[k]];
      });
      monitor.getWorldPosition(at);
      stage.secret('hire-screen', at.add(new THREE.Vector3(i === 0 ? 0.4 : -0.4, 4.1, 0.6)), showing === 0 ? 'back to work' : 'screen saver');
    });
  });

  // A mug of coffee, steaming. Secret: it gets drunk.
  const mug = put('mug', DESK.x + 3.4, DESK.top, DESK.z + 0.6, 0.2, 0.9);
  const mugTop = new THREE.Vector3(DESK.x + 3.4, DESK.top + 0.7, DESK.z + 0.6);
  const steam = createPuffs('#F4F1E8', 0.11, still ? undefined : mugTop);
  stage.track(steam.mesh.geometry);
  stage.track(steam.mesh.material as THREE.Material);
  scene.add(steam.mesh);
  const mugHit = hitBall(3.4);
  mug.add(mugHit);
  mugHit.position.y = 1.5;
  stage.clickable(mugHit, () => {
    timeline.play(1.1, (t) => {
      // Lifted and tipped, as if someone invisible took a sip.
      mug.position.y = DESK.top + hump(t) * 0.9;
      mug.rotation.z = hump(t) * 0.7;
    });
    steam.burst(mugTop, 8);
    stage.secret('hire-coffee', at.copy(mugTop).setY(DESK.top + 2.4), 'slurp');
  });

  // The chair. Secret: it spins.
  const CHAIR = { x: DESK.x - 0.6, z: DESK.z + 4.3 };
  put('chair_base', CHAIR.x, 0, CHAIR.z, 1, 0.5);
  const seatHome = Math.PI - 0.4;
  const seat = put('chair_seat', CHAIR.x, 0, CHAIR.z, 1, seatHome);
  let spinning = false;
  stage.clickable(seat, () => {
    if (!spinning) {
      spinning = true;
      timeline.play(2.6, (t) => {
        seat.rotation.y = seatHome + easeOut(t) * Math.PI * 6;
      }, () => {
        spinning = false;
      });
    }
    stage.secret('hire-chair', at.set(CHAIR.x, 6.2, CHAIR.z), 'wheee');
  });

  // --- the bookcase --------------------------------------------------------------------
  const SHELF = { x: -1.2, z: -14.1 };
  put('shelf', SHELF.x, 0, SHELF.z);
  const bookHome = new THREE.Vector3(SHELF.x + BOOK_GAP.x, BOOK_GAP.y, SHELF.z + BOOK_GAP.z);
  const book = put('book', bookHome.x, bookHome.y, bookHome.z);
  const bookHit = hitBall(1.0);
  bookHit.position.y = 0.75;
  book.add(bookHit);
  stage.clickable(bookHit, () => {
    timeline.play(1.8, (t) => {
      // Pulled half out and tipped forwards, then pushed back in.
      book.position.z = bookHome.z + hump(t) * 0.9;
      book.rotation.x = hump(t) * 0.5;
    });
    stage.secret('hire-book', at.copy(bookHome).add(new THREE.Vector3(0, 2.4, 1.6)), 'no hidden door. sorry');
  });

  // --- the blackboard, the wall the list is written on -----------------------------------
  put('board', -ROOM.halfWidth + 0.3, 0, 0.5, 1, Math.PI / 2);

  // --- the sofa corner -------------------------------------------------------------------
  const SOFA = { x: 19.55, z: -5.4 };
  put('sofa', SOFA.x, 0, SOFA.z, 1, -Math.PI / 2);
  put('frames', ROOM.halfWidth - 0.05, 9.6, SOFA.z, 1, -Math.PI / 2);
  put('rug', 12.4, 0.01, SOFA.z, 1, Math.PI / 2);
  put('table', 12.9, 0.1, SOFA.z + 0.2, 1, 0.4);
  const lampFoot = new THREE.Vector3(20.2, 0, -12.9);
  put('floor_lamp', lampFoot.x, 0, lampFoot.z);
  const bulbSpot = lampFoot.clone().add(FLOOR_LAMP_BULB);
  const bulbMaterial = stage.track(glowing('#FFE9C4'));
  const bulbShape = stage.track(new THREE.SphereGeometry(0.32, 10, 8));
  const floorBulb = new THREE.Mesh(bulbShape, bulbMaterial);
  floorBulb.position.copy(bulbSpot);
  scene.add(floorBulb);
  const floorGlow = lamp(bulbSpot.x - 0.6, bulbSpot.y - 0.6, bulbSpot.z, WARM, 30);

  // The cat, asleep on the sofa. Secret: it wakes up, has a look at you, and goes back to sleep.
  const cat = new THREE.Group();
  cat.position.set(SOFA.x - 0.75, 2.24, SOFA.z + 2.3);
  cat.rotation.y = -Math.PI / 2 + 0.25;
  scene.add(cat);
  const catBody = new THREE.Mesh(stage.model('room/cat_body'), solid);
  const catHead = new THREE.Mesh(stage.model('room/cat_head'), solid);
  catBody.castShadow = true;
  catHead.castShadow = true;
  const headHome = new THREE.Vector3(-1.32, 0.62, 0.62);
  catHead.position.copy(headHome);
  catHead.rotation.set(0.25, 0.5, 0.1);
  cat.add(catBody, catHead);
  // Open eyes, hidden while it sleeps: green, with a slit of a pupil.
  const eyeMaterial = stage.track(glowing('#B6E86A'));
  const pupilMaterial = stage.track(new THREE.MeshBasicMaterial({ color: '#17191B' }));
  const eyeShape = stage.track(new THREE.SphereGeometry(0.105, 10, 8));
  const eyes = new THREE.Group();
  [-1, 1].forEach((side) => {
    const eye = new THREE.Mesh(eyeShape, eyeMaterial);
    eye.position.set(side * 0.24, 0.14, 0.5);
    eye.scale.set(1, 1, 0.5);
    const pupil = new THREE.Mesh(eyeShape, pupilMaterial);
    pupil.scale.set(0.3, 0.85, 0.4);
    pupil.position.z = 0.08;
    eye.add(pupil);
    eyes.add(eye);
  });
  eyes.visible = false;
  catHead.add(eyes);
  let awake = 0;
  stage.clickable(cat, () => {
    awake = 5;
    cat.getWorldPosition(at);
    stage.secret('hire-cat', at.add(new THREE.Vector3(-1, 2.6, 0.4)), 'mrrp?');
  });
  const lift = spring(0);

  // A snow globe on the table: the mountain, in a jar. Secret: it gets a shake.
  const globeScale = 0.46;
  const globeSpot = new THREE.Vector3(13.5, 1.6, SOFA.z - 0.5);
  const globe = put('snowglobe', globeSpot.x, globeSpot.y, globeSpot.z, globeScale, 0.6);
  const snowGlobe = createSnowGlobe(globe, stage.track);
  stage.clickable(snowGlobe.hit, () => {
    snowGlobe.shake();
    timeline.play(0.7, (t) => {
      globe.rotation.z = Math.sin(t * Math.PI * 6) * 0.22 * (1 - t);
      globe.position.y = globeSpot.y + hump(t) * 0.35;
    });
    stage.secret('hire-globe', at.copy(globeSpot).add(new THREE.Vector3(0, 2.6, 0)), 'it snows on the summit');
  });

  // A big plant by the end of the sofa. Secret: it grows, and in the end it flowers.
  const PLANT = { x: 19.9, z: 2.2 };
  put('pot', PLANT.x, 0, PLANT.z, 1.15);
  const leaves = put('leaves', PLANT.x, 1.86, PLANT.z, 0.8, 0.7);
  const flower = put('flower', PLANT.x - 0.5, 4.4, PLANT.z + 0.6, 1.6);
  flower.visible = false;
  let growth = 0;
  const leafSize = spring(0.8);
  // Leaves are thin and full of gaps, so the thing to click is a ball around the whole plant.
  const plantHit = hitBall(3.4);
  plantHit.position.y = 3.8;
  leaves.add(plantHit);
  stage.clickable(plantHit, () => {
    growth = (growth + 1) % 4;
    flower.visible = growth === 3;
    if (still) leaves.scale.setScalar(0.8 + growth * 0.17);
    const words = ['back to a sapling', 'it grew', 'still growing', 'it flowered'][growth];
    stage.secret('hire-plant', at.set(PLANT.x - 1.2, 8.2, PLANT.z), words);
  });
  // A smaller one stands by the open front.
  put('pot', 20.4, 0, 11.4, 0.85);
  put('leaves', 20.4, 1.38, 11.4, 0.62, 2.2);

  // --- the clock, set to the visitor's own time -------------------------------------------
  const clockSpot = new THREE.Vector3(20.8, 11.2, -ROOM.halfDepth + 0.02);
  const clock = put('clock', clockSpot.x, clockSpot.y, clockSpot.z);
  const setClock = addClockHands(clock, stage.track);
  const clockHit = hitBall(1.6);
  clock.add(clockHit);
  stage.clickable(clockHit, () => {
    stage.secret('hire-clock', at.copy(clockSpot).add(new THREE.Vector3(-1.5, 2.3, 1)), `${clockTime(setClock())} where you are`);
  });

  // --- the lamps overhead. Secret: one of them is the light switch ---------------------------
  const pendants = [new THREE.Vector3(-5, 12.2, -4), new THREE.Vector3(12.6, 11.6, SOFA.z)].map((spot) => {
    const shade = put('pendant', spot.x, spot.y, spot.z);
    const bulb = new THREE.Mesh(bulbShape, bulbMaterial);
    bulb.position.y = 0.15;
    shade.add(bulb);
    return { shade, light: lamp(spot.x, spot.y - 1.1, spot.z, WARM, 46), sway: spring(0) };
  });
  // Stars on the walls and floating over the room, which only show once it is dark.
  const starSpots: number[] = [];
  for (let i = 0; i < 150; i++) {
    // Scattered by a fixed rule, not at random, so they are in the same places on every visit.
    const a = (i * 0.618034) % 1;
    const b = (i * 0.754877) % 1;
    const wall = i % 3;
    if (wall === 0) starSpots.push(-ROOM.halfWidth + a * ROOM.halfWidth * 2, 4.6 + b * 10, -ROOM.halfDepth + 0.15);
    else if (wall === 1) starSpots.push(-ROOM.halfWidth + 0.15, 4.6 + b * 10, -ROOM.halfDepth + a * ROOM.halfDepth * 2);
    else starSpots.push(ROOM.halfWidth - 0.15, 4.6 + b * 10, -ROOM.halfDepth + a * ROOM.halfDepth * 2);
  }
  const stars = createSparkle(starSpots, 0.34);
  stage.track(stars.points.geometry);
  stage.track(stars.points.material as THREE.Material);
  scene.add(stars.points);
  let lightsOn = true;
  // 1 with the lights on, 0 with them off. Eased, so the room dims and does not snap.
  let glow = 1;
  pendants.forEach((pendant) => {
    const hit = hitBall(1.9);
    pendant.shade.add(hit);
    stage.clickable(hit, () => {
      lightsOn = !lightsOn;
      pendant.sway.speed += 1.4;
      pendant.shade.getWorldPosition(at);
      stage.secret('hire-lights', at.add(new THREE.Vector3(0, -2.6, 1)), lightsOn ? 'and there was light' : 'lights off. look at the walls');
    });
  });

  // --- outside the window ----------------------------------------------------------------
  // The sky: a tall sheet behind everything, shading from night at the top to the last of the sunset.
  const skyShape = stage.track(new THREE.PlaneGeometry(520, 190, 1, 6));
  const skyColours: number[] = [];
  const stops = ['#0B0D14', '#0B0D14', '#0E1022', '#151938', '#2C2554', '#6E3B5E', '#D0704F'];
  const colour = new THREE.Color();
  const corners = skyShape.getAttribute('position');
  for (let i = 0; i < corners.count; i++) {
    // Rows run from the top of the sheet to the bottom, two corners to a row.
    colour.set(stops[Math.floor(i / 2)]);
    skyColours.push(colour.r, colour.g, colour.b);
  }
  skyShape.setAttribute('color', new THREE.Float32BufferAttribute(skyColours, 3));
  const skySheet = new THREE.Mesh(skyShape, stage.track(new THREE.MeshBasicMaterial({ vertexColors: true })));
  skySheet.position.set(0, 86, -150);
  scene.add(skySheet);
  const moon = new THREE.Mesh(stage.track(new THREE.CircleGeometry(4.2, 24)), stage.track(glowing('#FFF3D6')));
  moon.position.set(62, 50, -148);
  scene.add(moon);
  // Unlit copies of the model's material, so the far-off things keep their dusk colours whatever
  // the lamps in the room are doing.
  const far = stage.track(new THREE.MeshBasicMaterial({ vertexColors: true }));
  const mountain = put('mountain', 14, -1.5, -112, 1.5);
  mountain.material = far;
  mountain.castShadow = false;
  const dim = stage.track(new THREE.MeshBasicMaterial({ vertexColors: true, color: '#3C4A66' }));
  ([[1, -22, 1.5], [7, -27, 1.9], [12.5, -21, 1.3], [17, -30, 2.1], [22, -24, 1.6], [27, -34, 2.2], [-6, -30, 1.8], [-14, -25, 1.5], [-24, -32, 2.0], [34, -26, 1.7]] as const).forEach(
    ([x, z, size], i) => {
      const pine = stage.put(i % 3 === 2 ? 'pine_b' : 'pine_a', x, -1.5, z);
      fitHeight(pine, 7 * size);
      pine.material = dim;
      pine.castShadow = false;
    },
  );
  const cloudTint = stage.track(new THREE.MeshBasicMaterial({ vertexColors: true, color: '#9A6F86' }));
  const clouds = ([[-8, 22, -90, 14], [30, 30, -100, 18], [9, 14, -70, 8]] as const).map(([x, y, z, size]) => {
    const cloud = stage.put('cloud', x, y, z);
    fitHeight(cloud, size * 0.4);
    cloud.material = cloudTint;
    cloud.castShadow = false;
    return cloud;
  });
  // The balloon from the home page, drifting past. Secret: wave at it and it climbs.
  const balloonHome = new THREE.Vector3(13, 6.2, -40);
  const balloon = stage.put('balloon_a', balloonHome.x, balloonHome.y, balloonHome.z);
  const balloonScale = fitHeight(balloon, 9);
  balloon.material = stage.track(new THREE.MeshBasicMaterial({ vertexColors: true, color: '#E8D5C8' }));
  balloon.castShadow = false;
  const balloonHit = hitBall(5.5 / balloonScale);
  balloonHit.position.y = 4.5 / balloonScale;
  balloon.add(balloonHit);
  const climb = spring(0);
  let climbing = 0;
  stage.clickable(balloonHit, () => {
    climbing = 3;
    stage.secret('hire-balloon', at.set(13.5, 9.6, -ROOM.halfDepth + 1.2), 'up, up and away');
  });

  let clockTick = 0;
  return {
    update(dt: number, time: number): void {
      timeline.update(dt);
      if (!still) steam.update(dt);

      // The lights, eased towards on or off.
      glow = still ? Number(lightsOn) : glow + (Number(lightsOn) - glow) * (1 - Math.exp(-dt * 4));
      sky.intensity = 0.09 + glow * 0.66;
      key.intensity = 0.05 + glow * 1.05;
      pendants.forEach((pendant) => {
        pendant.light.intensity = glow * 46;
        if (still) return;
        pull(pendant.sway, 0, 14, 1.1, dt);
        pendant.shade.rotation.z = pendant.sway.value * 0.35;
      });
      floorGlow.intensity = glow * 30;
      bulbMaterial.color.set('#FFE9C4').multiplyScalar(0.12 + glow * 0.88);
      signGlow.intensity = 9 + (1 - glow) * 10;
      screenGlow.intensity = 5 + (1 - glow) * 8;
      stars.show(1 - glow);
      stars.update(time);

      // The cat: breathing while asleep, head up and eyes open while awake.
      awake = Math.max(0, awake - dt);
      const up = awake > 0 ? 1 : 0;
      if (still) lift.value = up;
      else pull(lift, up, 60, 11, dt);
      eyes.visible = lift.value > 0.5;
      catHead.position.set(headHome.x - lift.value * 0.1, headHome.y + lift.value * 0.42, headHome.z);
      catHead.rotation.set(0.25 - lift.value * 0.3, 0.5 + lift.value * 0.55, 0.1 - lift.value * 0.1);
      if (!still) catBody.scale.y = 1 + Math.sin(time * 1.6) * 0.035;

      // The plant, growing on a spring so it wobbles as it settles.
      if (!still) {
        pull(leafSize, 0.8 + growth * 0.17, 70, 7, dt);
        leaves.scale.setScalar(leafSize.value);
        leaves.rotation.z = Math.sin(time * 0.9) * 0.02;
        snowGlobe.update(dt);
      }

      // The clock is only moved once a second: that is all a clock needs.
      clockTick += dt;
      if (clockTick > 1) {
        clockTick = 0;
        setClock();
      }

      // Outside: the balloon bobs and drifts, and climbs for a while after it has been waved at.
      climbing = Math.max(0, climbing - dt);
      if (still) climb.value = climbing > 0 ? 1 : 0;
      else pull(climb, climbing > 0 ? 1 : 0, 3, 2.4, dt);
      const drift = still ? 0 : Math.sin(time * 0.16);
      balloon.position.set(balloonHome.x + drift * 2.2, balloonHome.y + climb.value * 7 + (still ? 0 : Math.sin(time * 0.5) * 0.5), balloonHome.z);
      if (!still) {
        clouds.forEach((cloud, i) => {
          cloud.position.x += dt * (0.25 + i * 0.1);
          if (cloud.position.x > 70) cloud.position.x = -70;
        });
      }
    },
  };
}

const FLOOR = (x: number, z: number): number =>
  // Outside the room there is nothing for words to stand on, so they are left where they are put.
  Math.abs(x) < ROOM.halfWidth && Math.abs(z) < ROOM.halfDepth ? 0 : -200;

export const STUDIO: RoomSet = {
  props: [...MODELS.map((name) => `room/${name}`), ...OUTDOORS],
  views: [
    // Outside, looking in through the missing wall.
    { cam: [-1, 13, 46], look: [-1, 6, -4], narrowCam: [0, 19, 78], narrowLook: [0, 2, -4] },
    // At the desk, under the K.
    { cam: [-18.6, 6.6, 4.5], look: [-10.6, 5.6, -13], narrowCam: [-12, 8.5, 12], narrowLook: [-11.2, 3.4, -13] },
    // Square on to the blackboard.
    { cam: [-5.2, 7.6, 0.5], look: [-22, 7.6, 0.5], narrowCam: [-3, 7.6, 0.5], narrowLook: [-22, 7.0, 0.5] },
    // The sofa corner, with the window behind it.
    { cam: [2.5, 6.8, 9.5], look: [14.5, 3.6, -8], narrowCam: [6, 9.5, 15], narrowLook: [15.5, 2.2, -8] },
  ],
  background: '#0B0D14',
  lean: 0.7,
  arrive: [0, 3, 12],
  ground: FLOOR,
  build,
};
