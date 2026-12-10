import * as THREE from 'three';
import { FontLoader, type Font } from 'three/examples/jsm/loaders/FontLoader.js';
import type { Block, LiveName, Line } from '../content';

// Outline files written by scripts/fonts/build_world_fonts.py. "logo" is not a real font:
// each of its letters is a company logo, so a logo can be built exactly like a letter.
const FONT_NAMES = ['heading', 'text', 'strong', 'italic', 'logo'] as const;
type FontName = (typeof FONT_NAMES)[number];
export type Fonts = Record<FontName, Font>;
/** How many files loadFonts() fetches, for the loading screen's count. */
export const FONT_FILES = FONT_NAMES.length;

// Extra room after every letter, in thousandths of the text size. Letters with thick sides
// crowd each other when seen at an angle, most of all in the heavy heading cut.
const TRACKING: Record<FontName, number> = { heading: 56, text: 16, strong: 16, italic: 16, logo: 0 };

/** Loads the outlines. `onLoad` is called once for each file as it arrives. */
export async function loadFonts(onLoad?: () => void): Promise<Fonts> {
  const loader = new FontLoader();
  const loaded = await Promise.all(
    FONT_NAMES.map(async (name) => {
      const font = await loader.loadAsync(`/world/fonts/${name}.json`);
      onLoad?.();
      return font;
    }),
  );
  const fonts = {} as Fonts;
  FONT_NAMES.forEach((name, i) => {
    // three.js has no letter-spacing option, so the spacing is added to the letter widths it reads.
    Object.values(loaded[i].data.glyphs).forEach((glyph) => {
      glyph.ha += TRACKING[name];
    });
    fonts[name] = loaded[i];
  });
  return fonts;
}

interface Style {
  font: FontName;
  /** Text size in CSS pixels. All the layout below is done in CSS pixels and scaled into the world afterwards. */
  size: number;
  /** Size on a phone, where the same headline would not fit on one line. */
  narrow: number;
  /** Line height as a multiple of the text size. */
  leading: number;
  /** Space above the line, in CSS pixels. */
  above: number;
  /** How thick the letters are, front to back, as a share of the text size. */
  depth: number;
  /** How many straight pieces each curve of a letter is cut into. Small text gets away with fewer. */
  curves: number;
  /** True when every letter is its own piece that can move by itself. Only worth it for big text. */
  loose: boolean;
}

// What a visitor types comes in two styles of its own: big for a name or an email, small for a message.
type StyleName = Exclude<Line['kind'], 'field'> | 'typedBig' | 'typedSmall';

const STYLES: Record<StyleName, Style> = {
  heading: { font: 'heading', size: 120, narrow: 72, leading: 1, above: 0, depth: 0.24, curves: 6, loose: true },
  lead: { font: 'italic', size: 42, narrow: 32, leading: 1.2, above: 0, depth: 0.36, curves: 4, loose: true },
  body: { font: 'text', size: 21, narrow: 18, leading: 1.5, above: 18, depth: 0.42, curves: 3, loose: false },
  strong: { font: 'strong', size: 21, narrow: 18, leading: 1.5, above: 16, depth: 0.42, curves: 3, loose: false },
  note: { font: 'italic', size: 19, narrow: 17, leading: 1.4, above: 14, depth: 0.42, curves: 3, loose: false },
  links: { font: 'strong', size: 21, narrow: 18, leading: 1.5, above: 18, depth: 0.42, curves: 3, loose: false },
  // More room above than other small text: the logo at the end of the line stands taller than the words.
  role: { font: 'strong', size: 21, narrow: 18, leading: 1.5, above: 26, depth: 0.42, curves: 3, loose: false },
  typedBig: { font: 'heading', size: 68, narrow: 42, leading: 1.15, above: 12, depth: 0.26, curves: 5, loose: true },
  typedSmall: { font: 'text', size: 27, narrow: 20, leading: 1.45, above: 18, depth: 0.4, curves: 3, loose: false },
};

// Front of the letters, their sides, and the colour a link turns under the pointer. Every block
// is white with deep green sides. There used to be a dark set for bright scenery as well, but dark
// letters got lost against the trees and the dusk sky, so now the thick dark sides do that job:
// they outline the white fronts wherever the background is pale.
const COLOURS = { face: '#FFFEF8', side: '#06382B', hover: '#FFD27A' };
// The full stop after every heading: the same green dot the studio's own site signs off with.
// The typing caret borrows it.
const DOT = '#22A862';
// Logos keep their owner's colours whatever the block's own tone is: white with near-black sides.
const LOGO = { face: '#FFFFFF', side: '#191C1F' };
// How tall a logo stands, as a multiple of the size of the text it follows.
const LOGO_HEIGHT = 1.35;

// Gap between links that share a row, as a share of the text size.
const LINK_GAP = 1.4;
// How close the pointer has to be before a letter reacts, in CSS pixels.
const REACH = 150;
// A line too wide for the screen is shrunk to fit, but never below this share of its normal size.
const MIN_ZOOM = 0.3;

// The sides of the letters carry their own lighting, always from over the viewer's right shoulder,
// rather than taking the scene's. The words stand in the world now, and lit by the real sun their
// sides would be blown out at noon and nearly black at dusk. This way the tops and right-hand
// sides (the ones in view) catch the light whichever way the camera faces and whatever the hour.
const SIDE_VERTEX = /* glsl */ `
  varying vec3 vNormal;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const SIDE_FRAGMENT = /* glsl */ `
  uniform vec3 uColour;
  varying vec3 vNormal;
  void main() {
    float lit = max(dot(normalize(vNormal), normalize(vec3(0.45, 0.85, 0.4))), 0.0);
    gl_FragColor = vec4(uColour * (0.5 + lit * 0.8), 1.0);
    #include <colorspace_fragment>
  }
`;

function shaded(colour: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColour: { value: new THREE.Color(colour) } },
    vertexShader: SIDE_VERTEX,
    fragmentShader: SIDE_FRAGMENT,
  });
}

/** A value on a spring: it chases a target, overshoots a little and settles. */
interface Spring {
  value: number;
  speed: number;
}

function pull(spring: Spring, target: number, stiffness: number, damping: number, dt: number): void {
  spring.speed += ((target - spring.value) * stiffness - spring.speed * damping) * dt;
  spring.value += spring.speed * dt;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const easeOut = (t: number): number => 1 - (1 - t) ** 3;
/** Eases out and runs a little past 1 before settling on it, which gives things a "pop". */
const easeOutBack = (t: number): number => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2;

/** One movable piece of a block: a single big letter, a run of small text, a logo, the heading's dot or the typing caret. */
interface Part {
  /** Says which bit of the copy this is, so a rebuild can keep the piece instead of making it again. */
  id: string;
  kind: 'letter' | 'run' | 'dot' | 'logo' | 'caret';
  mesh: THREE.Mesh;
  /** Position in the queue for arriving: the higher, the later it comes in. */
  order: number;
  /** Resting place, in CSS pixels from the middle of the block (x to the right, y up). */
  x: number;
  y: number;
  /** Text size of the piece, which the movements are scaled by. */
  size: number;
  /** For runs: how far the text reaches to the right of x. */
  width: number;
  /** Below 1 when the piece belongs to a line that was shrunk to fit the screen. */
  zoom: number;
  /** True for anything the visitor typed. It arrives faster, so it keeps up with the typing. */
  typed: boolean;
  /** For runs: which words the mesh currently spells. */
  shape: string;
  /** 0 not arrived yet, 1 fully in place. */
  shown: number;
  /** Seconds this piece still has to wait before it starts arriving or leaving. */
  wait: number;
  push: Spring;
  tiltX: Spring;
  tiltY: Spring;
  hop: Spring;
  /** For links: where it leads, its own front material (so it can change colour) and how "hovered" it is, 0 to 1. */
  href?: string;
  face?: THREE.MeshBasicMaterial;
  glow: number;
}

interface Span {
  id: string;
  text: string;
  x: number;
  width: number;
  href?: string;
  /** True when `text` is a letter of the logo font. */
  logo?: boolean;
}

interface Row {
  /** Which line of the block's copy this row came from. */
  line: number;
  spans: Span[];
  style: Style;
  kind: Line['kind'];
  /** The size the letters are built at, and the size they are shown at once the row is shrunk to fit. */
  base: number;
  size: number;
  top: number;
  width: number;
  /** Where the text ends, which is where the caret goes. Unlike `width` it counts a space typed last. */
  end: number;
  /** True for the final row a line of copy was wrapped into. */
  last: boolean;
  typed: boolean;
  caret: boolean;
  /** For rows of loose letters: how many characters of the line came before this row. */
  start: number;
}

export interface Label {
  readonly block: Block;
  /** Stands at the middle of the text. Position, turn and scale it to place the block in the world. */
  readonly group: THREE.Group;
  /** Size of the text in CSS pixels. */
  textWidth: number;
  textHeight: number;
  /** True while any of it is on screen. */
  active: boolean;
  /** True while pieces are arriving or leaving, which is when the shadows they throw need redrawing. */
  moving: boolean;
  /** How big the text would be on a screen this many CSS pixels wide, without building anything. */
  measure(screenWidth: number): { width: number; height: number };
  /** Rebuilds the letters to suit a screen this many CSS pixels wide. Does nothing if the result would be the same. */
  fit(screenWidth: number): void;
  /** Sets what the visitor has typed into a field. Blocks that do not show that field ignore it. */
  type(field: LiveName, text: string): void;
  /** Gives the letters a shake, for "that is not right yet". */
  shake(): void;
  /**
   * Moves everything on by one frame.
   * `present` says whether the block should be on screen, `ray` is the pointer as a line through the
   * world (null when there is no pointer), `poke` is true on the frame of a click or tap.
   */
  update(dt: number, time: number, present: boolean, ray: THREE.Ray | null, poke: boolean, still: boolean): void;
  /** The link the pointer was on at the last update, or null. */
  link(): string | null;
  dispose(): void;
}

/** Width of a piece of text in CSS pixels, from the widths stored with each letter. */
function measure(font: Font, text: string, size: number): number {
  const { glyphs, resolution } = font.data;
  let units = 0;
  for (const character of text) units += (glyphs[character] ?? glyphs['?']).ha;
  return (units * size) / resolution;
}

/**
 * Splits text into lines no wider than `max`, breaking between words.
 * With `breakWords`, a single word that is too wide for a line (a pasted link, say) is cut to fit.
 */
function wrap(font: Font, text: string, size: number, max: number, breakWords = false): string[] {
  const lines: string[] = [];
  let current = '';
  text.split(' ').forEach((word) => {
    let rest = word;
    if (breakWords) {
      while (measure(font, rest, size) > max && rest.length > 1) {
        if (current) lines.push(current);
        let cut = 1;
        while (cut < rest.length && measure(font, rest.slice(0, cut + 1), size) <= max) cut++;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
        current = '';
      }
    }
    const next = current ? `${current} ${rest}` : rest;
    if (current && measure(font, next, size) > max) {
      lines.push(current);
      current = rest;
    } else {
      current = next;
    }
  });
  if (current) lines.push(current);
  return lines;
}

/** One block of copy as solid 3D letters that arrive, react to the pointer and leave again. */
export function createLabel(block: Block, fonts: Fonts): Label {
  const colours = COLOURS;
  // The fronts are unlit so the words keep the same readable colour at every time of day.
  // The sides are shaded, which is what gives the letters their shape.
  const face = new THREE.MeshBasicMaterial({ color: colours.face, fog: false, toneMapped: false });
  const side = shaded(colours.side);
  const dotMaterial = shaded(DOT);
  const logoFace = new THREE.MeshBasicMaterial({ color: LOGO.face, fog: false, toneMapped: false });
  const logoSide = shaded(LOGO.side);
  const restColour = new THREE.Color(colours.face);
  const hoverColour = new THREE.Color(colours.hover);

  const group = new THREE.Group();
  group.visible = false;

  // Shapes are kept between rebuilds: typing a letter rebuilds the layout, and making every
  // shape again on each key press would be far too slow. All three are emptied when the text size changes.
  const glyphs = new Map<string, THREE.BufferGeometry>();
  const runs = new Map<string, THREE.BufferGeometry>();
  const extras = new Map<string, THREE.BufferGeometry>();
  let parts: Part[] = [];
  let builtFor = '';
  let layout = { narrow: false, scale: 1, max: 1 };
  let wasPresent = false;
  let hovered: Part | null = null;
  const localRay = new THREE.Ray();
  const inverse = new THREE.Matrix4();

  const typedText: Record<LiveName, string> = { name: '', email: '', message: '', flag: '', secrets: '', weather: '', caption: '' };
  const fields = new Set(block.lines.flatMap((line) => (line.kind === 'field' ? [line.field] : [])));

  const clear = (): void => {
    [glyphs, runs, extras].forEach((shapes) => {
      shapes.forEach((geometry) => geometry.dispose());
      shapes.clear();
    });
    parts.forEach((part) => part.face?.dispose());
    parts = [];
    hovered = null;
    group.clear();
  };

  /**
   * One letter (or logo) as a solid shape with its own middle at the origin, which is the point
   * it tilts and scales about. `rise` is how far above the baseline that middle is, as a share of the size.
   */
  const glyph = (name: FontName, character: string, size: number, depth: number, curves: number, rise: number): THREE.BufferGeometry => {
    const id = `${name}:${character}:${size}`;
    let geometry = glyphs.get(id);
    if (!geometry) {
      const font = fonts[name];
      geometry = new THREE.ExtrudeGeometry(font.generateShapes(character, size), { depth, curveSegments: curves, bevelEnabled: false });
      geometry.translate(-measure(font, character, size) / 2, -size * rise, -depth / 2);
      glyphs.set(id, geometry);
    }
    return geometry;
  };

  const extra = (id: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry => {
    let geometry = extras.get(id);
    if (!geometry) {
      geometry = make();
      extras.set(id, geometry);
    }
    return geometry;
  };

  /**
   * Lays the copy out and makes (or keeps) a piece for every bit of it.
   * `typing` is true when the only thing that changed is what the visitor typed: pieces that are
   * still wanted then stay exactly as they are, mid-wobble and all, and new ones pop in.
   */
  type Layout = typeof layout;

  /** Breaks the copy into rows for a layout and measures them. Makes no shapes, so it is cheap. */
  const arrange = ({ narrow, scale, max }: Layout): { rows: Row[]; width: number; height: number } => {
    const rows: Row[] = [];
    let y = 0;
    let previous: Line['kind'] | null = null;
    block.lines.forEach((line, index) => {
      const style = line.kind === 'field' ? STYLES[line.big ? 'typedBig' : 'typedSmall'] : STYLES[line.kind];
      const font = fonts[style.font];
      const base = (narrow ? style.narrow : style.size) * scale;
      const found: { spans: Span[]; start: number; end?: number }[] = [];

      if (line.kind === 'links') {
        // Links sit side by side and drop to a new row when they run out of room.
        let row: Span[] = [];
        let x = 0;
        line.links.forEach((link, i) => {
          const width = measure(font, link.text, base);
          if (row.length && x + width > max) {
            found.push({ spans: row, start: 0 });
            row = [];
            x = 0;
          }
          row.push({ id: `${index}/${i}`, text: link.text, x, width, href: link.href });
          x += width + base * LINK_GAP;
        });
        found.push({ spans: row, start: 0 });
      } else if (line.kind === 'role') {
        const width = measure(font, line.text, base);
        const logoWidth = measure(fonts.logo, line.logo, base * LOGO_HEIGHT);
        const words: Span = { id: `${index}/words`, text: line.text, x: 0, width };
        const logo: Span = { id: `${index}/logo`, text: line.logo, x: width + base * 0.45, width: logoWidth, logo: true };
        // The logo follows the words, or goes underneath them where there is no room.
        if (logo.x + logoWidth <= max) {
          found.push({ spans: [words, logo], start: 0 });
        } else {
          logo.x = 0;
          found.push({ spans: [words], start: 0 }, { spans: [logo], start: 0 });
        }
      } else if (line.kind === 'field' && !line.big) {
        // A typed message: every word is a piece of its own, so finishing a word leaves the ones before it alone.
        let word = 0;
        typedText[line.field].split('\n').forEach((paragraph) => {
          const wrapped = wrap(font, paragraph, base, max, true);
          // An empty paragraph still takes up a row, so the caret has somewhere to stand.
          (wrapped.length ? wrapped : ['']).forEach((text) => {
            const spans: Span[] = [];
            let x = 0;
            text.split(' ').forEach((piece) => {
              if (piece) spans.push({ id: `${index}/word${word++}`, text: piece, x, width: measure(font, piece, base) });
              x += measure(font, `${piece} `, base);
            });
            found.push({ spans, start: 0, end: measure(font, text, base) });
          });
        });
      } else {
        // A big typed answer stays on one line however long it gets, and is shrunk to fit below.
        const pieces = line.kind === 'field' ? [typedText[line.field]] : wrap(font, line.text, base, max);
        let start = 0;
        pieces.forEach((text, i) => {
          found.push({ spans: [{ id: `${index}/${i}`, text, x: 0, width: measure(font, text, base) }], start });
          start += text.length + 1;
        });
      }

      // A description sits tight under the name it belongs to. Everything else gets its normal gap.
      const tight = line.kind === 'body' && (previous === 'strong' || previous === 'links');
      if (previous !== null) y += (tight ? 0 : style.above) * scale;
      found.forEach((entry, i) => {
        const final = entry.spans[entry.spans.length - 1];
        const width = final ? final.x + final.width : 0;
        // Only loose letters can be shrunk: each is its own piece, so it is just a matter of scale.
        const zoom = style.loose && width > max ? Math.max(MIN_ZOOM, max / width) : 1;
        rows.push({
          line: index,
          spans: entry.spans,
          style,
          kind: line.kind,
          base,
          size: base * zoom,
          top: y,
          width: width * zoom,
          end: (entry.end ?? width) * zoom,
          last: i === found.length - 1,
          typed: line.kind === 'field',
          caret: line.kind === 'field' && line.caret,
          start: entry.start,
        });
        y += base * zoom * style.leading;
      });
      previous = line.kind;
    });

    return { rows, width: Math.max(1, ...rows.map((row) => row.width)), height: y };
  };

  /** Which layout suits a screen this many CSS pixels wide. */
  const layoutFor = (screenWidth: number): Layout => {
    const narrow = screenWidth < 640;
    // Slightly larger type on big monitors.
    const scale = narrow ? 1 : Math.min(1.3, Math.max(0.9, screenWidth / 1440));
    return { narrow, scale, max: Math.round(Math.min(block.width * scale, screenWidth - 56)) };
  };

  const build = (typing: boolean): void => {
    const { rows, width, height } = arrange(layout);
    label.textWidth = width;
    label.textHeight = height;

    // Second pass: the pieces. Anything left in `before` at the end is no longer part of the text.
    const before = new Map(parts.map((part) => [part.id, part]));
    const wanted = new Set<string>();
    parts = [];
    hovered = null;
    const halfWidth = label.textWidth / 2;
    const halfHeight = label.textHeight / 2;
    let order = 0;

    const piece = (
      id: string,
      kind: Part['kind'],
      at: { order: number; x: number; y: number; size: number; width: number; zoom: number; typed: boolean },
      make: () => THREE.Mesh,
    ): Part => {
      let part = before.get(id);
      if (part && part.kind === kind) {
        before.delete(id);
        Object.assign(part, at);
      } else {
        part = {
          id,
          kind,
          mesh: make(),
          ...at,
          shape: '',
          // A rebuild after a resize must not replay the arrival of text that is already on screen.
          // Something just typed is new, though, and should pop in.
          shown: !typing && wasPresent ? 1 : 0,
          wait: 0,
          push: { value: 0, speed: 0 },
          tiltX: { value: 0, speed: 0 },
          tiltY: { value: 0, speed: 0 },
          hop: { value: 0, speed: 0 },
          glow: 0,
        };
        part.mesh.position.set(at.x, at.y, 0);
        part.mesh.visible = part.shown > 0;
        // The words stand in the world, so they throw shadows on the ground like everything else in it.
        part.mesh.castShadow = true;
        group.add(part.mesh);
      }
      parts.push(part);
      return part;
    };

    rows.forEach((row) => {
      const font = fonts[row.style.font];
      const depth = row.base * row.style.depth;
      const zoom = row.size / row.base;
      const offset = block.align === 'center' ? (label.textWidth - row.width) / 2 : 0;
      // Sits the text in the middle of its line box, the same way CSS line-height does.
      const baseline = halfHeight - (row.top + (row.size * row.style.leading - row.size) / 2 + row.size * 0.8);
      const left = offset - halfWidth;

      const caret = (x: number): void => {
        const height = row.base * 0.95;
        const geometry = extra(`caret:${row.base}`, () => new THREE.BoxGeometry(Math.max(2, row.base * 0.08), height, depth));
        piece(
          `${row.line}/caret`,
          'caret',
          { order: order + 1, x: x + row.size * 0.14, y: baseline + row.size * 0.34, size: row.size, width: 0, zoom, typed: true },
          () => new THREE.Mesh(geometry, dotMaterial),
        );
      };

      if (row.style.loose) {
        // Big text: one piece per letter, each turning about its own middle.
        let x = 0;
        let n = row.start;
        for (const character of row.spans[0]?.text ?? '') {
          const width = measure(font, character, row.size);
          if (character !== ' ') {
            piece(
              `${row.line}/${n}/${character}`,
              'letter',
              { order: order++, x: left + x + width / 2, y: baseline + row.size * 0.3, size: row.size, width: 0, zoom, typed: row.typed },
              // An extruded shape comes in two parts: the flat ends (material 0) and the sides (material 1).
              () => new THREE.Mesh(glyph(row.style.font, character, row.base, depth, row.style.curves, 0.3), [face, side]),
            );
          }
          x += width;
          n++;
        }
        if (row.kind === 'heading' && row.last) {
          // The heading's full stop: a faceted green ball sitting on the baseline.
          const radius = row.base * 0.1;
          // Normals worked out again per face, so the ball is shaded in flat facets like the rest of the world.
          const ball = extra(`dot:${radius}`, () => {
            const geometry = new THREE.IcosahedronGeometry(radius, 1);
            geometry.computeVertexNormals();
            return geometry;
          });
          piece(
            `${row.line}/dot`,
            'dot',
            { order: order + 2, x: left + x + radius * zoom * 0.6, y: baseline + radius * zoom, size: row.size, width: 0, zoom, typed: false },
            () => new THREE.Mesh(ball, dotMaterial),
          );
        }
        if (row.caret && row.last) caret(left + x);
        return;
      }

      // Small text: one piece per run of words. Each link, typed word and logo is a piece of its own.
      row.spans.forEach((span) => {
        if (span.logo) {
          const size = row.base * LOGO_HEIGHT;
          piece(
            span.id,
            'logo',
            { order: order + 1, x: left + span.x + span.width / 2, y: baseline + size / 2, size, width: 0, zoom: 1, typed: false },
            () => new THREE.Mesh(glyph('logo', span.text, size, depth * 0.8, 8, 0.5), [logoFace, logoSide]),
          );
          return;
        }

        const key = `${row.style.font}:${row.base}:${span.href ? 'link' : 'text'}:${span.text}`;
        wanted.add(key);
        let geometry = runs.get(key);
        if (!geometry) {
          const shapes = font.generateShapes(span.text, row.base);
          if (span.href) {
            // The underline is a thin bar extruded along with the letters.
            const thickness = Math.max(2, row.base * 0.09);
            const under = -row.base * 0.2;
            shapes.push(
              new THREE.Shape([
                new THREE.Vector2(0, under),
                new THREE.Vector2(span.width, under),
                new THREE.Vector2(span.width, under + thickness),
                new THREE.Vector2(0, under + thickness),
              ]),
            );
          }
          geometry = new THREE.ExtrudeGeometry(shapes, { depth, curveSegments: row.style.curves, bevelEnabled: false });
          runs.set(key, geometry);
        }
        const shape = geometry;
        const part = piece(
          span.id,
          'run',
          { order, x: left + span.x, y: baseline, size: row.size, width: span.width, zoom: 1, typed: row.typed },
          // A link gets a front material of its own, so it can change colour without the rest doing so.
          () => new THREE.Mesh(shape, [span.href ? face.clone() : face, side]),
        );
        if (part.shape !== key) {
          // A word that is being typed keeps its piece and only swaps its shape, with a small jump for each new letter.
          if (part.shape) part.hop.speed += row.size * 4;
          part.mesh.geometry = shape;
          part.shape = key;
        }
        if (span.href) {
          part.href = span.href;
          part.face = (part.mesh.material as THREE.Material[])[0] as THREE.MeshBasicMaterial;
        }
      });
      if (row.caret && row.last) caret(left + row.end);
      order += 1.6;
    });

    before.forEach((part) => {
      group.remove(part.mesh);
      part.face?.dispose();
    });
    // Half-typed words would otherwise pile up: "h", "he", "hel" and so on are each a shape of their own.
    runs.forEach((geometry, key) => {
      if (wanted.has(key)) return;
      geometry.dispose();
      runs.delete(key);
    });
  };

  const label: Label = {
    block,
    group,
    textWidth: 0,
    textHeight: 0,
    active: false,
    moving: false,

    measure(screenWidth: number): { width: number; height: number } {
      const { width, height } = arrange(layoutFor(screenWidth));
      return { width, height };
    },

    fit(screenWidth: number): void {
      const next = layoutFor(screenWidth);
      const key = `${next.max}:${next.scale}:${next.narrow}`;
      if (key === builtFor) return;
      builtFor = key;
      layout = next;
      // Every shape depends on the text size, so nothing made for the old size can be kept.
      clear();
      build(false);
    },

    type(field: LiveName, text: string): void {
      if (typedText[field] === text) return;
      typedText[field] = text;
      if (fields.has(field) && builtFor) build(true);
    },

    shake(): void {
      parts.forEach((part, i) => {
        if (part.kind === 'letter') part.tiltY.speed += i % 2 ? 16 : -16;
        else if (part.kind === 'run' && part.typed) part.hop.speed += part.size * 8;
      });
    },

    update(dt: number, time: number, present: boolean, ray: THREE.Ray | null, poke: boolean, still: boolean): void {
      if (present !== wasPresent) {
        wasPresent = present;
        // Arriving: pieces come in one after another. Leaving: all but at once.
        parts.forEach((part) => {
          part.wait = still ? 0 : part.order * (present ? 0.045 : 0.008);
        });
      }

      // Where the pointer is on the flat face of the block, in the block's own pixels.
      let px = 0;
      let py = 0;
      let pointing = false;
      if (ray && present) {
        localRay.copy(ray).applyMatrix4(inverse.copy(group.matrixWorld).invert());
        if (Math.abs(localRay.direction.z) > 1e-6) {
          const distance = -localRay.origin.z / localRay.direction.z;
          px = localRay.origin.x + localRay.direction.x * distance;
          py = localRay.origin.y + localRay.direction.y * distance;
          pointing = true;
        }
      }

      hovered = null;
      let anyShown = false;
      let anyMoving = false;
      // Springs fall apart if a frame takes too long, so long frames are treated as short ones.
      const step = Math.min(dt, 1 / 30);

      parts.forEach((part) => {
        if (part.wait > 0) part.wait -= dt;
        else if (still) part.shown = present ? 1 : 0;
        else part.shown = clamp01(part.shown + (present ? dt / (part.typed ? 0.22 : 0.6) : -dt / 0.22));
        const { mesh, shown } = part;
        mesh.visible = shown > 0.001;
        if (!mesh.visible) return;
        anyShown = true;
        if (shown < 0.999) anyMoving = true;

        if (part.kind === 'caret') {
          // Blinks, a little more on than off. Held steady for anyone who has asked for less motion.
          mesh.visible = present && (still || Math.sin(time * 6.5) > -0.3);
          mesh.scale.setScalar(part.zoom);
          mesh.position.set(part.x, part.y, 0);
          return;
        }

        if (part.kind === 'run') {
          const middle = part.y + part.size * 0.3;
          const inside = pointing && px > part.x - 10 && px < part.x + part.width + 10;
          const near = inside ? clamp01(1 - Math.abs(py - middle) / (part.size * 1.5)) : 0;
          const onLink = part.href !== undefined && inside && Math.abs(py - middle) < part.size * 0.75;
          if (onLink) hovered = part;
          // The line under the pointer comes forward a little. A link comes forward a lot.
          pull(part.push, onLink ? part.size * 1.3 : near * part.size * 0.55, 200, 16, step);
          if (onLink && poke) part.hop.speed += part.size * 22;
          pull(part.hop, 0, 260, 13, step);
          if (part.face) {
            part.glow = clamp01(part.glow + (onLink ? dt : -dt) / 0.15);
            part.face.color.copy(restColour).lerp(hoverColour, part.glow);
          }
          // Starts lying on its back and stands up, hinged on the line the letters sit on.
          mesh.rotation.x = (1 - easeOutBack(shown)) * -1.45;
          mesh.scale.setScalar(Math.max(0.0001, clamp01(shown * 3)) * (1 + part.glow * 0.06));
          mesh.position.set(part.x, part.y + part.hop.value, still ? 0 : part.push.value);
          return;
        }

        // Letters, logos and the dot: the nearer the pointer, the more they come forward and lean away from it.
        const dx = part.x - px;
        const dy = part.y - py;
        const near = pointing ? clamp01(1 - Math.hypot(dx, dy) / REACH) ** 2 : 0;
        if (poke && near > 0) {
          // A click sends the nearest letters jumping, with a twist.
          part.hop.speed += near * part.size * 9;
          part.tiltY.speed += near * (dx < 0 ? -22 : 22);
        }
        pull(part.push, near * part.size * 0.5, 190, 11, step);
        pull(part.tiltX, near * (dy / REACH) * 1.5, 170, 10, step);
        pull(part.tiltY, near * (-dx / REACH) * 1.5, 170, 10, step);
        pull(part.hop, 0, 210, 9, step);

        let lift = (1 - easeOut(shown)) * part.size * 0.9 + part.hop.value;
        if (!still) {
          // A slow wave runs along the letters so the heading never sits completely still.
          lift += Math.sin(time * 1.5 + part.order * 0.55) * part.size * 0.018;
          // The dot hops on the spot every few seconds.
          if (part.kind === 'dot') lift += Math.max(0, Math.sin(time * 1.7)) ** 10 * part.size * 0.3;
        }
        mesh.scale.setScalar(Math.max(0.0001, easeOutBack(shown)) * part.zoom);
        mesh.position.set(part.x, part.y + lift, still ? 0 : part.push.value);
        mesh.rotation.set(part.tiltX.value, part.tiltY.value, (1 - shown) * (part.order % 2 ? 0.7 : -0.7));
      });

      // The frame the last piece disappears on counts as moving too: its shadow has to go with it.
      label.moving = anyMoving || anyShown !== label.active;
      label.active = anyShown;
      group.visible = anyShown;
    },

    link(): string | null {
      return hovered?.href ?? null;
    },

    dispose(): void {
      clear();
      [face, side, dotMaterial, logoFace, logoSide].forEach((material) => material.dispose());
    },
  };
  return label;
}
