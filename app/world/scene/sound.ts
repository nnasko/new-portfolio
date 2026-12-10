// Sound for the home world. Nothing here is a recording: every noise is put together from
// oscillators and filtered hiss with the Web Audio API, so there are no audio files to download.
// It stays silent, and does not even open an audio device, until the visitor asks for sound.
// Kept free of three.js so the page can import it without pulling the 3D library in with it.

export type SoundName =
  | 'find' // a secret found: a soft rising two or three note chime
  | 'all' // every secret found: a longer happy little fanfare
  | 'pop' // a balloon popped
  | 'ding' // the summit bell: a warm bronze bell with a long tail
  | 'splash' // something hits the water
  | 'skip' // a skimming stone touches the water: a short light plip
  | 'whoosh' // the paper plane, the kite's loop, the UFO leaving
  | 'honk' // the van and the tractor: a comic two tone horn
  | 'hoot' // the owl
  | 'baa' // a sheep
  | 'croak' // the frog
  | 'quack' // a duck
  | 'yip' // the fox
  | 'thump' // a soft landing: letters, rabbits, the snowman wobbling
  | 'firework' // a distant firework: whistle up, soft crackly burst
  | 'sizzle' // a marshmallow catching fire
  | 'tick' // hovering or pressing a link: very quiet wooden tick
  | 'zap'; // the UFO beam

export interface Ambience {
  /** Daytime birdsong: sparse, varied chirps and trills, never a loop of one bird. */
  birds: number;
  /** Campfire crackle: low rumble plus random snaps. */
  fire: number;
  /** Lapping lake and the mill stream. */
  water: number;
  /** The waterfall: fuller, deeper rush. */
  fall: number;
  /** High mountain wind, slowly gusting. */
  wind: number;
  /** A light shower. */
  rain: number;
  /** Crickets and the odd far owl. */
  night: number;
}

export interface Sound {
  readonly on: boolean;
  /** Turns sound on or off. Must be called from a click or key press, browsers only start audio then. Returns the new state. */
  toggle(): boolean;
  /** Call from any click or key press. If the visitor had sound on last visit (remembered in localStorage under 'trail-sound'), this starts it again. Does nothing otherwise. */
  wake(): void;
  /** How loud each background layer should be, each 0 to 1. Called every frame, so it must be cheap and must glide (no zipper noise). */
  ambience(mix: Ambience): void;
  /** Plays a one-off. `volume` 0 to 1, default 1. Safe to call when sound is off (does nothing). */
  play(name: SoundName, volume?: number): void;
  dispose(): void;
}

const STORE_KEY = 'trail-sound';
// Everything is mixed quietly and then turned down again: this is background, not a soundtrack.
const MASTER = 0.6;
const FADE = 0.5;
// How far ahead of the audio clock random events (chirps, snaps, drops) are booked, and how often
// the booking runs. Timers in a browser are too loose to fire each one on time themselves.
const LOOK_AHEAD = 0.4;
const BOOK_EVERY = 150;

const LAYERS = ['birds', 'fire', 'water', 'fall', 'wind', 'rain', 'night'] as const;
type LayerName = (typeof LAYERS)[number];
// How loud each layer is when it is asked for in full. Set by measuring them against each other:
// the steady, bassy ones (fire, waterfall, wind) carry much more energy than the sparse ones.
const TRIM: Record<LayerName, number> = { birds: 1, fire: 0.5, water: 0.9, fall: 0.55, wind: 0.6, rain: 0.85, night: 1 };

/** Plays one sound into `out`, starting at `at` on the audio clock. */
type Voice = (ctx: BaseAudioContext, out: AudioNode, at: number, volume: number) => void;

interface Layer {
  /** Everything in the layer goes through this. Its gain is the layer's loudness, 0 to 1. */
  level: GainNode;
  /** Books one random event at `at`, and says how many seconds to leave before the next. Beds with no events leave it out. */
  event?: (at: number, amount: number) => number;
  /** When the next event is due, on the audio clock. */
  next: number;
}

interface Output {
  /** One-offs go in here. They get a touch of echo, as if heard across a valley. */
  fx: GainNode;
  /** Background layers go in here, dry. */
  bed: GainNode;
  /** The last gain before the speakers. Faded up and down when sound is switched on and off. */
  master: GainNode;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
const rand = (from: number, to: number): number => from + Math.random() * (to - from);

// --- building blocks ---------------------------------------------------------------

interface Hiss {
  white: AudioBuffer;
  brown: AudioBuffer;
}

const hissCache = new WeakMap<BaseAudioContext, Hiss>();
// Spare samples after the end of each loop of hiss, holding a copy of its first few. See hissSource().
const GUARD = 16;

/**
 * A few seconds of hiss, made once per audio context and shared by everything that needs some.
 * White is the bright kind (rain, spray, snaps), brown the deep kind (rumble, thumps).
 */
function hissOf(ctx: BaseAudioContext): Hiss {
  const made = hissCache.get(ctx);
  if (made) return made;
  const fill = (seconds: number, brown: boolean): AudioBuffer => {
    const length = Math.floor(ctx.sampleRate * seconds);
    const overlap = Math.floor(ctx.sampleRate * 0.05);
    const raw = new Float32Array(length + overlap);
    let last = 0;
    for (let i = 0; i < raw.length; i++) {
      const white = Math.random() * 2 - 1;
      if (brown) {
        // A leaky running total of white noise: each sample only strays a little from the one before.
        last = (last + 0.02 * white) / 1.02;
        raw[i] = last * 3.5;
      } else {
        raw[i] = white;
      }
    }
    const buffer = ctx.createBuffer(1, length + GUARD, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    data.set(raw.subarray(0, length));
    // The start is blended with what would have come after the end, so the loop joins up with
    // no click. Brown noise wanders, and without this its two ends sit at different heights.
    for (let i = 0; i < overlap; i++) {
      const k = i / overlap;
      data[i] = raw[i] * Math.sqrt(k) + raw[length + i] * Math.sqrt(1 - k);
    }
    for (let i = 0; i < GUARD; i++) data[length + i] = data[i];
    return buffer;
  };
  // Different lengths, so two loops playing together never come round in step.
  const fresh = { white: fill(4.3, false), brown: fill(5.9, true) };
  hissCache.set(ctx, fresh);
  return fresh;
}

function gainOf(ctx: BaseAudioContext, value: number, out?: AudioNode): GainNode {
  const node = ctx.createGain();
  node.gain.value = value;
  if (out) node.connect(out);
  return node;
}

function filterOf(ctx: BaseAudioContext, type: BiquadFilterType, hz: number, q: number, out: AudioNode): BiquadFilterNode {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = hz;
  node.Q.value = q;
  node.connect(out);
  return node;
}

/** Somewhere between hard left (-1) and hard right (1). Falls back to the middle where panning is missing. */
function panned(ctx: BaseAudioContext, out: AudioNode, pan: number): AudioNode {
  if (typeof ctx.createStereoPanner !== 'function') return out;
  const node = ctx.createStereoPanner();
  node.pan.value = pan;
  node.connect(out);
  return node;
}

/**
 * A loudness shape for one sound: up to `peak` over `attack` seconds, held for `hold`, then dying
 * away over `decay`. Whatever is connected to the node it returns is heard through that shape.
 */
function shape(
  ctx: BaseAudioContext, out: AudioNode, at: number, peak: number, attack: number, decay: number, hold = 0,
): GainNode {
  const node = ctx.createGain();
  const top = Math.max(peak, 0.0002);
  node.gain.setValueAtTime(0, at);
  node.gain.linearRampToValueAtTime(top, at + attack);
  if (hold > 0) node.gain.setValueAtTime(top, at + attack + hold);
  // An exponential fall sounds natural, but it can never reach nought, so it is cut off at the end.
  node.gain.exponentialRampToValueAtTime(0.0001, at + attack + hold + decay);
  node.gain.setValueAtTime(0, at + attack + hold + decay + 0.001);
  node.connect(out);
  return node;
}

/** A pitched note lasting `length` seconds. If `to` is given the pitch slides there over `bend` seconds. */
function tone(
  ctx: BaseAudioContext, out: AudioNode, type: OscillatorType, at: number, length: number, from: number, to = from,
  bend = length,
): OscillatorNode {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(from, at);
  if (to !== from) osc.frequency.exponentialRampToValueAtTime(to, at + bend);
  osc.connect(out);
  osc.start(at);
  osc.stop(at + length + 0.05);
  return osc;
}

/**
 * Hiss going round and round, feeding `out` from `at`, starting from a random place in the buffer.
 *
 * The loop is told to end a few samples short of the buffer's real end, and those last samples
 * repeat the first ones. Left to loop "the whole buffer", Chrome works the end out as
 * duration x sample rate, and for some lengths (5.9 seconds at 44.1 kHz is one) that rounds to a
 * hair past the last sample: the playhead then never wraps and the source sticks on one value
 * for good. With the guard samples there, a hair past the loop's end is still inside the buffer.
 */
function hissSource(ctx: BaseAudioContext, out: AudioNode, brown: boolean, at: number): AudioBufferSourceNode {
  const buffer = brown ? hissOf(ctx).brown : hissOf(ctx).white;
  const round = (buffer.length - GUARD) / buffer.sampleRate;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.loopStart = 0;
  source.loopEnd = round;
  source.connect(out);
  source.start(at, Math.random() * round * 0.98);
  return source;
}

/** A stretch of hiss lasting `length` seconds. */
function hiss(ctx: BaseAudioContext, out: AudioNode, at: number, length: number, brown = false): void {
  hissSource(ctx, out, brown, at).stop(at + length + 0.05);
}

/** Hiss that never stops, for a background layer. A `rate` other than 1 shifts its whole colour up or down. */
function hissLoop(ctx: BaseAudioContext, out: AudioNode, brown: boolean, rate = 1): void {
  hissSource(ctx, out, brown, 0).playbackRate.value = rate;
}

/**
 * Slowly pushes a setting up and down by `depth` either side of where it is, `hz` times a second.
 * Give it a `stop` time for a one-off, or leave it running for a background layer. Two of these
 * at unrelated speeds on the same setting make a swell that does not audibly repeat.
 */
function sway(ctx: BaseAudioContext, param: AudioParam, hz: number, depth: number, at = 0, stop?: number): void {
  const osc = ctx.createOscillator();
  osc.frequency.value = hz;
  const amount = ctx.createGain();
  amount.gain.value = depth;
  osc.connect(amount);
  amount.connect(param);
  osc.start(at);
  if (stop !== undefined) osc.stop(stop);
}

/** One struck note of a chime bar: the note itself and two quieter, shorter overtones. */
function chime(ctx: BaseAudioContext, out: AudioNode, at: number, hz: number, peak: number, decay: number): void {
  const partials: [number, number, number][] = [[1, 1, 1], [2, 0.28, 0.55], [3.01, 0.1, 0.3]];
  partials.forEach(([ratio, level, life]) => {
    tone(ctx, shape(ctx, out, at, peak * level, 0.006, decay * life), 'sine', at, decay * life + 0.01, hz * ratio);
  });
}

/** A tiny click of filtered hiss: one snap of the fire, one crackle of a firework. */
function snap(ctx: BaseAudioContext, out: AudioNode, at: number, hz: number, peak: number, length: number): void {
  hiss(ctx, filterOf(ctx, 'bandpass', hz, 2, shape(ctx, out, at, peak, 0.0006, length)), at, length + 0.01);
}

// --- one-offs ----------------------------------------------------------------------

const VOICES: Record<SoundName, Voice> = {
  // Three notes of a bright chord going up, on something like a glockenspiel.
  find(ctx, out, at, v) {
    [659.25, 880, 1108.73].forEach((hz, i) => chime(ctx, out, at + i * 0.09, hz, 0.2 * v, 0.9));
  },

  // The same chord run up over an octave, with the top of it left ringing.
  all(ctx, out, at, v) {
    [523.25, 659.25, 783.99, 1046.5].forEach((hz, i) => chime(ctx, out, at + i * 0.11, hz, 0.16 * v, 0.7));
    [783.99, 1046.5, 1318.51].forEach((hz) => chime(ctx, out, at + 0.5, hz, 0.13 * v, 2));
  },

  // A snap of hiss for the skin splitting and a pitch dropping away for the air leaving.
  pop(ctx, out, at, v) {
    hiss(ctx, filterOf(ctx, 'highpass', 800, 0.7, shape(ctx, out, at, 0.4 * v, 0.001, 0.07)), at, 0.08);
    tone(ctx, shape(ctx, out, at, 0.35 * v, 0.001, 0.09), 'sine', at, 0.1, 520, 90, 0.06);
  },

  // A bell is a stack of pure notes that are not quite in tune with each other, the low ones
  // ringing longest. These are the ratios of a cast church bell, around the F above middle C.
  ding(ctx, out, at, v) {
    const strike = 349.23;
    const partials: [number, number, number][] = [
      [0.5, 0.45, 5.5], [1, 0.6, 4], [1.003, 0.2, 4], [1.2, 0.4, 3], [1.5, 0.15, 2.2],
      [2, 0.5, 2.4], [2.5, 0.12, 1.4], [3, 0.1, 1.1], [4.07, 0.07, 0.8],
    ];
    partials.forEach(([ratio, level, life]) => {
      tone(ctx, shape(ctx, out, at, 0.12 * level * v, 0.004, life), 'sine', at, life + 0.01, strike * ratio);
    });
    // The clapper landing.
    snap(ctx, out, at, 2200, 0.12 * v, 0.02);
  },

  // A rush of hiss that gets duller as it dies, a low slap under it and a few bubbles after.
  splash(ctx, out, at, v) {
    const dull = filterOf(ctx, 'lowpass', 3500, 0.7, shape(ctx, out, at, 0.4 * v, 0.012, 0.65));
    dull.frequency.setValueAtTime(3500, at);
    dull.frequency.exponentialRampToValueAtTime(600, at + 0.5);
    hiss(ctx, dull, at, 0.7);
    hiss(ctx, filterOf(ctx, 'lowpass', 500, 0.7, shape(ctx, out, at, 0.5 * v, 0.008, 0.3)), at, 0.32, true);
    [0.16, 0.25, 0.37].forEach((gap) => {
      const hz = rand(420, 620);
      tone(ctx, shape(ctx, out, at + gap, 0.07 * v, 0.004, 0.06), 'sine', at + gap, 0.07, hz, hz * 1.7, 0.05);
    });
  },

  // A drop of water: a short note that bends upwards.
  skip(ctx, out, at, v) {
    tone(ctx, shape(ctx, out, at, 0.28 * v, 0.002, 0.08), 'sine', at, 0.09, 700, 1500, 0.05);
    snap(ctx, out, at, 3000, 0.1 * v, 0.04);
  },

  // Hiss through a narrow filter that sweeps up and back down as the thing goes past.
  whoosh(ctx, out, at, v) {
    const swell = gainOf(ctx, 0, out);
    swell.gain.setValueAtTime(0, at);
    swell.gain.linearRampToValueAtTime(Math.max(0.5 * v, 0.0002), at + 0.3);
    swell.gain.exponentialRampToValueAtTime(0.0001, at + 0.8);
    swell.gain.setValueAtTime(0, at + 0.801);
    const band = filterOf(ctx, 'bandpass', 250, 1.2, swell);
    band.frequency.setValueAtTime(250, at);
    band.frequency.exponentialRampToValueAtTime(1600, at + 0.3);
    band.frequency.exponentialRampToValueAtTime(500, at + 0.75);
    hiss(ctx, band, at, 0.8);
  },

  // Two parps, high then low. Each is a pair of buzzy notes a third apart, like a two trumpet car horn.
  honk(ctx, out, at, v) {
    const parp = (start: number, hz: number, length: number): void => {
      const soft = filterOf(ctx, 'lowpass', 1400, 0.7, shape(ctx, out, start, 0.11 * v, 0.012, 0.06, length));
      tone(ctx, soft, 'sawtooth', start, length + 0.08, hz);
      tone(ctx, soft, 'sawtooth', start, length + 0.08, hz * 1.26);
    };
    parp(at, 392, 0.13);
    parp(at + 0.21, 311.13, 0.28);
  },

  // "Hoo, hoo-hoo": a rounded low note that sags a little, with breath round it.
  hoot(ctx, out, at, v) {
    const hoo = (start: number, length: number): void => {
      const round = filterOf(ctx, 'lowpass', 900, 0.7, shape(ctx, out, start, 0.16 * v, 0.05, 0.18, length));
      tone(ctx, round, 'triangle', start, length + 0.25, 372, 338, length + 0.2);
      hiss(ctx, filterOf(ctx, 'bandpass', 520, 2, shape(ctx, out, start, 0.08 * v, 0.05, 0.15, length)), start, length + 0.25);
    };
    hoo(at, 0.22);
    hoo(at + 0.5, 0.06);
    hoo(at + 0.72, 0.3);
  },

  // A buzzy note with a fast wobble in both pitch and loudness, pushed through two "mouth" filters.
  baa(ctx, out, at, v) {
    const end = at + 0.75;
    const voice = shape(ctx, out, at, 0.55 * v, 0.04, 0.22, 0.38);
    const bleat = gainOf(ctx, 0.65, voice);
    sway(ctx, bleat.gain, 8.5, 0.35, at, end);
    const mouth = gainOf(ctx, 1, bleat);
    const osc = tone(ctx, filterOf(ctx, 'bandpass', 800, 4, mouth), 'sawtooth', at, 0.7, 292, 250);
    osc.connect(filterOf(ctx, 'bandpass', 1500, 5, mouth));
    sway(ctx, osc.frequency, 8.5, 14, at, end);
  },

  // "Rib-bit": a very low buzz is heard as a rattle, and the filter over it gives it a throat.
  croak(ctx, out, at, v) {
    const part = (start: number, length: number, low: number, high: number, throat: number, open: number): void => {
      const band = filterOf(ctx, 'bandpass', throat, 3, shape(ctx, out, start, 0.9 * v, 0.01, 0.05, length));
      band.frequency.setValueAtTime(throat, start);
      band.frequency.linearRampToValueAtTime(open, start + length);
      tone(ctx, band, 'sawtooth', start, length + 0.06, low, high);
    };
    part(at, 0.08, 75, 75, 900, 900);
    part(at + 0.14, 0.15, 70, 95, 650, 1100);
  },

  // Two short nasal honks, each falling in pitch.
  quack(ctx, out, at, v) {
    [0, 0.2].forEach((gap) => {
      const start = at + gap;
      const voice = shape(ctx, out, start, 0.6 * v, 0.008, 0.09, 0.05);
      const osc = tone(ctx, filterOf(ctx, 'bandpass', 1300, 2.5, voice), 'sawtooth', start, 0.16, 380, 300);
      osc.connect(filterOf(ctx, 'bandpass', 2600, 4, voice));
    });
  },

  // Two quick yelps: the pitch jumps up and falls back, with a little rasp on top.
  yip(ctx, out, at, v) {
    [0, 0.17].forEach((gap, i) => {
      const start = at + gap;
      const lift = 1 + i * 0.08;
      const yelp = shape(ctx, out, start, 0.26 * v, 0.008, 0.14);
      const osc = tone(ctx, yelp, 'triangle', start, 0.16, 650 * lift, 1250 * lift, 0.05);
      osc.frequency.exponentialRampToValueAtTime(800 * lift, start + 0.14);
      const rasp = tone(ctx, filterOf(ctx, 'lowpass', 2500, 0.7, gainOf(ctx, 0.25, yelp)), 'sawtooth', start, 0.16, 650 * lift, 1250 * lift, 0.05);
      rasp.frequency.exponentialRampToValueAtTime(800 * lift, start + 0.14);
    });
  },

  // A low note that drops fast, like a soft drum, and a dull pat of hiss.
  thump(ctx, out, at, v) {
    tone(ctx, shape(ctx, out, at, 0.55 * v, 0.004, 0.2), 'sine', at, 0.22, 120, 50, 0.12);
    hiss(ctx, filterOf(ctx, 'lowpass', 300, 0.7, shape(ctx, out, at, 0.5 * v, 0.002, 0.08)), at, 0.1, true);
  },

  // A thin whistle climbing, a far-off soft boom, then a scatter of little crackles.
  firework(ctx, out, at, v) {
    const whistle = tone(ctx, shape(ctx, out, at, 0.05 * v, 0.3, 0.08, 0.3), 'sine', at, 0.7, 500, 1700, 0.65);
    sway(ctx, whistle.frequency, 30, 40, at, at + 0.75);
    const burst = at + 0.72;
    hiss(ctx, filterOf(ctx, 'lowpass', 500, 0.7, shape(ctx, out, burst, 0.9 * v, 0.005, 0.7)), burst, 0.72, true);
    for (let i = 0; i < 26; i++) {
      snap(ctx, out, burst + 0.04 + Math.random() * Math.random() * 1.1, rand(3000, 7000), rand(0.05, 0.16) * v, 0.03);
    }
  },

  // A soft "fwoomp" as it catches, then bright spitting hiss that fades.
  sizzle(ctx, out, at, v) {
    hiss(ctx, filterOf(ctx, 'lowpass', 400, 0.7, shape(ctx, out, at, 0.6 * v, 0.04, 0.25)), at, 0.3, true);
    const spit = gainOf(ctx, 0.6, shape(ctx, out, at, 0.22 * v, 0.05, 0.7, 0.3));
    // Two wobbles at speeds that share no beat make the hiss flutter unevenly.
    sway(ctx, spit.gain, 23, 0.25, at, at + 1.1);
    sway(ctx, spit.gain, 37, 0.15, at, at + 1.1);
    hiss(ctx, filterOf(ctx, 'highpass', 5000, 0.7, spit), at, 1.06);
    for (let i = 0; i < 8; i++) snap(ctx, out, at + rand(0.05, 0.8), rand(2500, 6000), rand(0.04, 0.1) * v, 0.02);
  },

  // Two bits of wood touching. Very short and very quiet: it is heard a lot.
  tick(ctx, out, at, v) {
    tone(ctx, shape(ctx, out, at, 0.09 * v, 0.001, 0.035), 'sine', at, 0.04, 1250, 900, 0.02);
    snap(ctx, out, at, 2200, 0.08 * v, 0.012);
  },

  // A buzzy note sliding down with a fast flutter on it, and a thin pure one sliding with it.
  zap(ctx, out, at, v) {
    const beam = shape(ctx, out, at, 0.2 * v, 0.005, 0.2, 0.2);
    const flutter = gainOf(ctx, 0.6, beam);
    sway(ctx, flutter.gain, 45, 0.4, at, at + 0.45);
    tone(ctx, filterOf(ctx, 'lowpass', 2200, 0.7, flutter), 'sawtooth', at, 0.42, 1500, 180, 0.38);
    tone(ctx, gainOf(ctx, 0.3, beam), 'sine', at, 0.42, 2200, 600, 0.38);
  },
};

// --- background layers -------------------------------------------------------------

/** One bird saying one thing. There are four kinds of call, each at a pitch and place of its own. */
function bird(ctx: BaseAudioContext, out: AudioNode, at: number): number {
  const where = panned(ctx, out, rand(-0.8, 0.8));
  // Some birds are near and some a long way off.
  const loud = rand(0.03, 0.1);
  const pitch = rand(2200, 4200);
  const kind = Math.random();
  let length: number;
  if (kind < 0.3) {
    // Tweet: a few quick notes, each falling.
    const notes = 2 + Math.floor(Math.random() * 3);
    const step = rand(0.11, 0.16);
    for (let i = 0; i < notes; i++) {
      const start = at + i * step;
      tone(ctx, shape(ctx, where, start, loud, 0.008, 0.08), 'sine', start, 0.09, pitch * 1.25, pitch, 0.07);
    }
    length = notes * step;
  } else if (kind < 0.55) {
    // Trill: a fast run between two notes close together.
    const notes = 6 + Math.floor(Math.random() * 8);
    const step = rand(0.045, 0.07);
    for (let i = 0; i < notes; i++) {
      const start = at + i * step;
      tone(ctx, shape(ctx, where, start, loud * 0.8, 0.005, 0.035), 'sine', start, 0.04, pitch * (i % 2 ? 1.12 : 1));
    }
    length = notes * step;
  } else if (kind < 0.8) {
    // Song: two or three slower whistled notes, lower in pitch.
    const notes = 2 + Math.floor(Math.random() * 2);
    const low = pitch * 0.6;
    let start = at;
    for (let i = 0; i < notes; i++) {
      const hz = low * [1, 0.8, 0.9][i] * rand(0.98, 1.02);
      const held = rand(0.14, 0.24);
      tone(ctx, shape(ctx, where, start, loud, 0.03, 0.09, held), 'sine', start, held + 0.12, hz, hz * 1.04);
      start += held + rand(0.1, 0.2);
    }
    length = start - at;
  } else {
    // "Wheet": one note sliding up.
    tone(ctx, shape(ctx, where, at, loud, 0.03, 0.2), 'sine', at, 0.23, pitch * 0.7, pitch * 1.3, 0.18);
    length = 0.25;
  }
  return length;
}

/**
 * Builds every background layer, silent, feeding `out`. Nothing is connected to `out` yet: the
 * caller connects a layer's `level` while it can be heard and takes it off again when it cannot,
 * so that layers nobody is near are not worked out at all.
 */
function buildLayers(ctx: BaseAudioContext): Record<LayerName, Layer> {
  const layer = (event?: Layer['event']): Layer => ({ level: gainOf(ctx, 0), event, next: 0 });

  // Birds: nothing but events.
  const birds = layer((at, amount) => {
    const length = bird(ctx, birds.level, at);
    // Mostly a short wait, now and then a long hush. More birds join in as the amount goes up.
    const pause = Math.random() < 0.15 ? rand(3, 6) : rand(0.5, 2.6);
    return length + pause / (0.35 + amount * 0.65);
  });

  // Fire: a low wavering rumble, a trace of hiss, and snaps at random.
  const fire = layer((at, amount) => {
    const big = Math.random() < 0.12;
    snap(ctx, panned(ctx, fire.level, rand(-0.3, 0.3)), at, rand(1200, 5000), big ? rand(0.2, 0.34) : rand(0.04, 0.16), rand(0.008, 0.04));
    // A big one is a knot bursting: it has a low thud under it.
    if (big) tone(ctx, shape(ctx, fire.level, at, 0.12, 0.002, 0.06), 'sine', at, 0.07, 200, 90);
    // Gaps like this bunch up and thin out by themselves, the way a real fire's do.
    return Math.min(1.2, -Math.log(1 - Math.random()) * 0.2) / (0.3 + amount * 0.7);
  });
  const rumble = gainOf(ctx, 0.3, fire.level);
  sway(ctx, rumble.gain, 0.9, 0.07);
  sway(ctx, rumble.gain, 2.3, 0.05);
  hissLoop(ctx, filterOf(ctx, 'lowpass', 500, 0.7, rumble), true);
  hissLoop(ctx, filterOf(ctx, 'bandpass', 1800, 0.6, gainOf(ctx, 0.012, fire.level)), false, 0.9);

  // Water: a mid band of hiss that swells and sinks like small waves, a brighter trickle over it,
  // and the odd "blup".
  const water = layer((at, amount) => {
    const hz = rand(350, 700);
    tone(ctx, shape(ctx, panned(ctx, water.level, rand(-0.6, 0.6)), at, rand(0.02, 0.05), 0.004, 0.07), 'sine', at, 0.08, hz, hz * 1.6, 0.05);
    return rand(0.4, 2.5) / (0.4 + amount * 0.6);
  });
  const lap = gainOf(ctx, 0.075, water.level);
  sway(ctx, lap.gain, 0.11, 0.04);
  sway(ctx, lap.gain, 0.27, 0.02);
  hissLoop(ctx, filterOf(ctx, 'bandpass', 650, 0.8, lap), false);
  const trickle = gainOf(ctx, 0.024, water.level);
  sway(ctx, trickle.gain, 0.43, 0.012);
  sway(ctx, trickle.gain, 0.19, 0.006);
  hissLoop(ctx, filterOf(ctx, 'bandpass', 2400, 1.2, trickle), false, 0.8);
  hissLoop(ctx, filterOf(ctx, 'lowpass', 300, 0.7, gainOf(ctx, 0.1, water.level)), true);

  // Waterfall: the same idea but wider, deeper and steadier, with spray on top.
  const fall = layer();
  const rush = gainOf(ctx, 0.07, fall.level);
  sway(ctx, rush.gain, 0.31, 0.01);
  hissLoop(ctx, filterOf(ctx, 'lowpass', 2600, 0.5, filterOf(ctx, 'highpass', 150, 0.7, rush)), false);
  const deep = gainOf(ctx, 0.33, fall.level);
  sway(ctx, deep.gain, 0.17, 0.05);
  hissLoop(ctx, filterOf(ctx, 'lowpass', 350, 0.7, deep), true);
  hissLoop(ctx, filterOf(ctx, 'bandpass', 5000, 0.7, gainOf(ctx, 0.014, fall.level)), false, 1.1);

  // Wind: hiss through a filter whose pitch drifts, getting louder and quieter in slow gusts,
  // over a low buffeting rumble.
  const wind = layer();
  const gust = gainOf(ctx, 0.1, wind.level);
  sway(ctx, gust.gain, 0.05, 0.045);
  sway(ctx, gust.gain, 0.13, 0.025);
  const howl = filterOf(ctx, 'bandpass', 520, 1.3, gust);
  sway(ctx, howl.frequency, 0.07, 220);
  sway(ctx, howl.frequency, 0.19, 120);
  hissLoop(ctx, howl, false);
  const buffet = gainOf(ctx, 0.22, wind.level);
  sway(ctx, buffet.gain, 0.09, 0.1);
  hissLoop(ctx, filterOf(ctx, 'lowpass', 200, 0.7, buffet), true);

  // Rain: a bright steady patter, with single drops picked out. The drops are booked a quarter
  // of a second's worth at a time.
  const rain = layer((at, amount) => {
    const drops = 2 + Math.floor(amount * 5);
    for (let i = 0; i < drops; i++) {
      const start = at + Math.random() * 0.25;
      const hz = rand(1800, 4500);
      tone(ctx, shape(ctx, panned(ctx, rain.level, rand(-0.9, 0.9)), start, rand(0.012, 0.04), 0.001, 0.022), 'sine', start, 0.03, hz, hz * 0.8);
    }
    return 0.25;
  });
  hissLoop(ctx, filterOf(ctx, 'highpass', 3000, 0.7, filterOf(ctx, 'lowpass', 9000, 0.7, gainOf(ctx, 0.05, rain.level))), false);
  hissLoop(ctx, filterOf(ctx, 'bandpass', 900, 0.5, gainOf(ctx, 0.03, rain.level)), false, 0.7);

  // Night: three crickets, each with a pitch, a place and a rhythm of its own, taking turns.
  const crickets = [
    { hz: 4300, pan: -0.6, every: 0.62 },
    { hz: 4750, pan: 0.5, every: 0.81 },
    { hz: 3900, pan: 0.1, every: 1.07 },
  ];
  let turn = 0;
  const night = layer((at, amount) => {
    const cricket = crickets[turn % crickets.length];
    turn += 1;
    // Now and then one of them rests for a beat.
    if (Math.random() > 0.12) {
      const where = panned(ctx, night.level, cricket.pan);
      for (let i = 0; i < 3; i++) {
        const start = at + i * 0.036;
        tone(ctx, shape(ctx, where, start, 0.045, 0.004, 0.016), 'sine', start, 0.022, cricket.hz);
      }
    }
    // About once in half a minute an owl calls from a long way off.
    if (Math.random() < 0.012) VOICES.hoot(ctx, filterOf(ctx, 'lowpass', 700, 0.7, panned(ctx, night.level, rand(-0.7, 0.7))), at + 0.3, 0.3);
    return (cricket.every / crickets.length) * rand(0.9, 1.1) / (0.5 + amount * 0.5);
  });

  return { birds, fire, water, fall, wind, rain, night };
}

/** The last stretch before the speakers: a soft limiter, so a pile-up of sounds cannot clip, and the master fader. */
function buildOutput(ctx: BaseAudioContext): Output {
  const master = gainOf(ctx, 0, ctx.destination);
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -20;
  limiter.knee.value = 12;
  limiter.ratio.value = 5;
  limiter.attack.value = 0.004;
  limiter.release.value = 0.25;
  limiter.connect(master);

  const bed = gainOf(ctx, 1, limiter);
  const fx = gainOf(ctx, 1, limiter);
  // One quiet, dulled repeat a quarter of a second later, feeding back a little: the far side of the valley.
  const echo = ctx.createDelay(0.5);
  echo.delayTime.value = 0.23;
  const dulled = filterOf(ctx, 'lowpass', 1800, 0.7, limiter);
  echo.connect(dulled);
  // Round again, quieter each time.
  dulled.connect(gainOf(ctx, 0.28, echo));
  fx.connect(gainOf(ctx, 0.16, echo));
  return { fx, bed, master };
}

// --- the switch --------------------------------------------------------------------

const SILENT: Sound = {
  on: false,
  toggle: () => false,
  wake: () => undefined,
  ambience: () => undefined,
  play: () => undefined,
  dispose: () => undefined,
};

function remembered(): boolean {
  try {
    return window.localStorage.getItem(STORE_KEY) === '1';
  } catch {
    // Private browsing or storage switched off: sound simply starts off every visit.
    return false;
  }
}

function remember(on: boolean): void {
  try {
    window.localStorage.setItem(STORE_KEY, on ? '1' : '0');
  } catch {
    // Nowhere to keep it. Sound still works for this visit.
  }
}

/** The world's sound. Silent, and holding no audio device, until toggle() or wake() turns it on. */
export function createSound(): Sound {
  if (typeof window === 'undefined') return SILENT;
  // Older Safari only has the prefixed name.
  const AudioCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return SILENT;

  let ctx: AudioContext | null = null;
  let output: Output | null = null;
  let layers: Record<LayerName, Layer> | null = null;
  let on = false;
  let wanted = remembered();
  let booking: number | null = null;
  let sleepTimer: number | null = null;
  let disposed = false;

  // What the scene last asked for, what was last sent to the audio graph, which layers are
  // plugged in, and since when each has been asked to be silent.
  const asked: Record<LayerName, number> = { birds: 0, fire: 0, water: 0, fall: 0, wind: 0, rain: 0, night: 0 };
  const sent: Record<LayerName, number> = { birds: 0, fire: 0, water: 0, fall: 0, wind: 0, rain: 0, night: 0 };
  const live: Record<LayerName, boolean> = { birds: false, fire: false, water: false, fall: false, wind: false, rain: false, night: false };
  const quietSince: Record<LayerName, number> = { birds: 0, fire: 0, water: 0, fall: 0, wind: 0, rain: 0, night: 0 };
  const lastPlayed: Partial<Record<SoundName, number>> = {};

  /** Sends the asked-for levels on to the audio graph. Runs every frame, so it only speaks to the graph when something has changed. */
  const apply = (): void => {
    if (!ctx || !output || !layers || !on) return;
    const now = ctx.currentTime;
    for (const name of LAYERS) {
      const target = asked[name];
      const layer = layers[name];
      if (target > 0.001) {
        if (!live[name]) {
          layer.level.connect(output.bed);
          live[name] = true;
        }
        quietSince[name] = now;
      } else if (live[name] && now - quietSince[name] > 1.5) {
        // Faded right out a while ago: unplug it, so the browser stops working it out.
        layer.level.disconnect();
        live[name] = false;
      }
      if (Math.abs(target - sent[name]) > 0.01 || (target === 0 && sent[name] !== 0)) {
        // Glides there over about a quarter of a second, however jumpy the numbers coming in are.
        layer.level.gain.setTargetAtTime(target * TRIM[name], now, 0.25);
        sent[name] = target;
      }
    }
  };

  /** Books each layer's random events for the next moment or so. */
  const book = (): void => {
    if (!ctx || !layers || !on || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    for (const name of LAYERS) {
      const layer = layers[name];
      const amount = asked[name];
      if (!layer.event || amount < 0.02) continue;
      // Coming back from silence: start from now, a little staggered, not from when it left off.
      if (layer.next < now) layer.next = now + 0.05 + Math.random() * 0.3;
      // The count is a backstop only. A layer books a handful at most in one pass.
      for (let i = 0; i < 40 && layer.next < now + LOOK_AHEAD; i++) layer.next += Math.max(0.02, layer.event(layer.next, amount));
    }
  };

  const start = (): boolean => {
    if (disposed) return false;
    if (!ctx) {
      try {
        ctx = new AudioCtor();
        output = buildOutput(ctx);
        layers = buildLayers(ctx);
      } catch {
        // No audio device, or the browser has run out of contexts. Stay silent.
        ctx = null;
        output = null;
        layers = null;
        return false;
      }
    }
    if (!output) return false;
    on = true;
    if (sleepTimer !== null) window.clearTimeout(sleepTimer);
    sleepTimer = null;
    // Not while the tab is in the background: it is woken again when the tab comes back.
    if (!document.hidden) void ctx.resume().catch(() => undefined);
    const now = ctx.currentTime;
    output.master.gain.cancelScheduledValues(now);
    output.master.gain.setValueAtTime(output.master.gain.value, now);
    output.master.gain.linearRampToValueAtTime(MASTER, now + FADE);
    apply();
    if (booking === null) booking = window.setInterval(book, BOOK_EVERY);
    return true;
  };

  const stop = (): void => {
    on = false;
    if (booking !== null) window.clearInterval(booking);
    booking = null;
    if (!ctx || !output) return;
    const now = ctx.currentTime;
    output.master.gain.cancelScheduledValues(now);
    output.master.gain.setValueAtTime(output.master.gain.value, now);
    output.master.gain.linearRampToValueAtTime(0, now + FADE);
    // Once the fade is over, hand the audio device back. Left running, a silent context still costs battery.
    const closing = ctx;
    sleepTimer = window.setTimeout(() => {
      sleepTimer = null;
      if (!on) void closing.suspend().catch(() => undefined);
    }, FADE * 1000 + 100);
  };

  const onVisibility = (): void => {
    if (!ctx || !on) return;
    if (document.hidden) void ctx.suspend().catch(() => undefined);
    else void ctx.resume().catch(() => undefined);
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    get on(): boolean {
      return on;
    },

    toggle(): boolean {
      if (on) stop();
      else start();
      wanted = on;
      remember(on);
      return on;
    },

    wake(): void {
      if (on) {
        // Some browsers park the context until the first real click, even after it has been started.
        if (ctx && ctx.state === 'suspended' && !document.hidden) void ctx.resume().catch(() => undefined);
        return;
      }
      if (wanted) start();
    },

    ambience(mix: Ambience): void {
      for (const name of LAYERS) asked[name] = clamp01(mix[name]);
      apply();
    },

    play(name: SoundName, volume = 1): void {
      // A parked context would save everything up and play it all at once on waking.
      if (!on || !ctx || !output || ctx.state !== 'running') return;
      const now = ctx.currentTime;
      // The same sound twice within a moment (a whole flock clicked, a pointer racing over links) is heard once.
      if (now - (lastPlayed[name] ?? -1) < 0.06) return;
      lastPlayed[name] = now;
      VOICES[name](ctx, output.fx, now + 0.02, clamp01(volume));
    },

    dispose(): void {
      disposed = true;
      on = false;
      document.removeEventListener('visibilitychange', onVisibility);
      if (booking !== null) window.clearInterval(booking);
      if (sleepTimer !== null) window.clearTimeout(sleepTimer);
      booking = null;
      sleepTimer = null;
      if (ctx) void ctx.close().catch(() => undefined);
      ctx = null;
      output = null;
      layers = null;
    },
  };
}
