// Scroll maths shared by the page (to pick which card to show) and the 3D scene
// (to place the camera). Kept free of three.js so the page can import it without
// pulling the whole 3D library into the first bundle.

export const STOP_COUNT = 5;

export interface JourneyPoint {
  /** Index of the stop we are leaving (0 to STOP_COUNT - 2). */
  seg: number;
  /** 0 at the stop we are leaving, 1 at the next one, already eased. */
  e: number;
  /** The stop the visitor is closest to, used to pick the visible card. */
  section: number;
  /** True while the camera is resting at a stop, false while it is flying between two. */
  settled: boolean;
}

export function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

export function smoothstep(v: number): number {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
}

/**
 * Turns overall scroll progress (0 to 1) into "which leg of the trip, and how far along it".
 * The camera never parks: a page that stops answering the scroll wheel feels stuck. It only
 * slows down as it passes each stop, to a little under half its cruising speed, which gives
 * the words there their moment without the flight ever coming to a halt.
 */
export function locate(progress: number): JourneyPoint {
  const last = STOP_COUNT - 1;
  const p = clamp01(progress) * last;
  const seg = Math.min(last - 1, Math.floor(p));
  const local = p - seg;
  // Part straight line, part ease. The straight share is what keeps it moving at the stops
  // (speed there is 0.55 of the average, against 1.2 in the middle of a leg).
  const e = local * 0.55 + smoothstep(local) * 0.45;
  return { seg, e, section: local < 0.5 ? seg : seg + 1, settled: local < 0.16 || local > 0.84 };
}
