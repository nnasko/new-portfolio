// Real-world data for the home page's 3D world: the weather in Norwich, how busy GitHub has been
// lately, and the names on the summit's guestbook flags. Server only: it is called from the page's
// server component, which hands the result down to the scene.
//
// Each of the three is fetched on its own and fails soft. A service being slow or down leaves its
// part empty and never breaks the page or the other two.

/** The account the page already links to. Only its public activity is read, with no token. */
const GITHUB_USER = 'nnasko';
/** Norwich. The same coordinates are printed in the scene's "home base" line. */
const NORWICH = { latitude: 52.63, longitude: 1.3 };

const DAY = 24 * 60 * 60 * 1000;
const DAYS = 28;
const MAX_FLAGS = 12;
/** How long any one service gets before its part is given up on, in milliseconds. */
const PATIENCE = 4000;

export interface WorldData {
  /** Norwich right now, or null when the weather service did not answer. `summary` is a few lowercase words for the scene's 3D text, like "4° and raining" or "17° and sunny". */
  weather: { temperature: number; wet: boolean; snow: boolean; summary: string } | null;
  /**
   * How busy GitHub was on each of the last 28 days, oldest first, today last. Empty when GitHub did
   * not answer. Normally these are the day's contributions, as counted on the profile's calendar.
   * If only the public events feed answers they are the day's public pushes instead.
   */
  pushes: number[];
  /** Names on the summit's guestbook flags, newest first, at most 12. Empty when there is no database. */
  flags: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Turns one of the weather service's WMO codes into a word or two, and says whether anything is
 * falling. `day` only matters for a clear sky, which is not "sunny" at midnight.
 */
function describe(code: number, day: boolean): { words: string; wet: boolean; snow: boolean } {
  const dry = (words: string): { words: string; wet: boolean; snow: boolean } => ({ words, wet: false, snow: false });
  const rain = (words: string): { words: string; wet: boolean; snow: boolean } => ({ words, wet: true, snow: false });
  const snow = (words: string): { words: string; wet: boolean; snow: boolean } => ({ words, wet: false, snow: true });

  if (code <= 1) return dry(day ? 'sunny' : 'clear');
  if (code === 2) return dry('partly cloudy');
  if (code === 3) return dry('grey');
  if (code === 45 || code === 48) return dry('foggy');
  if (code >= 51 && code <= 57) return rain('drizzling');
  if (code >= 61 && code <= 67) return rain('raining');
  if (code >= 71 && code <= 77) return snow('snowing');
  if (code >= 80 && code <= 82) return rain('showery');
  if (code === 85 || code === 86) return snow('snowing');
  if (code >= 95) return rain('stormy');
  // A code this list does not know. Say nothing about the sky rather than guess.
  return dry('quiet');
}

async function loadWeather(): Promise<WorldData['weather']> {
  try {
    const url =
      'https://api.open-meteo.com/v1/forecast' +
      `?latitude=${NORWICH.latitude}&longitude=${NORWICH.longitude}&current=temperature_2m,weather_code,is_day`;
    const response = await fetch(url, {
      // The weather does not change by the second. One call serves every visitor for a quarter of an hour.
      next: { revalidate: 900 },
      signal: AbortSignal.timeout(PATIENCE),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    const current = isRecord(body) ? body.current : null;
    if (!isRecord(current)) return null;
    const { temperature_2m: reading, weather_code: code, is_day: day } = current;
    if (typeof reading !== 'number' || typeof code !== 'number') return null;

    // Rounding -0.4 gives -0, which would print as "-0°".
    const temperature = Math.round(reading) || 0;
    const { words, wet, snow } = describe(code, day !== 0);
    return { temperature, wet, snow, summary: `${temperature}° and ${words}` };
  } catch {
    // Timed out, offline, or not JSON. The scene just leaves the weather out.
    return null;
  }
}

/**
 * The profile's contributions calendar, the green squares. It is the only public source that
 * counts work in private repositories (when the profile is set to show it), and most of the work
 * is private: the events feed below was completely empty when this was written. There is no
 * public API for it without a token, so this reads the same HTML fragment the profile page loads.
 * Returns null if that fragment ever changes shape, and the events feed is tried instead.
 */
async function loadCalendar(oldest: number): Promise<number[] | null> {
  try {
    const response = await fetch(`https://github.com/users/${GITHUB_USER}/contributions`, {
      headers: { 'User-Agent': 'portfolio-site' },
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(PATIENCE),
    });
    if (!response.ok) return null;
    const html = await response.text();

    // Each day is a table cell carrying its date, and a tooltip elsewhere in the page that says
    // "12 contributions on November 30th." (or "No contributions on ..."), tied to the cell by its id.
    const counts = new Map<string, number>();
    for (const tip of html.matchAll(/<tool-tip\b[^>]*\bfor="([^"]+)"[^>]*>([^<]*)</g)) {
      const said = /^\s*([\d,]+)\s+contribution/.exec(tip[2]);
      counts.set(tip[1], said ? Number(said[1].replace(/,/g, '')) : 0);
    }
    const days = new Array<number>(DAYS).fill(0);
    let matched = 0;
    for (const cell of html.matchAll(/<td\b[^>]*\bdata-date="(\d{4}-\d{2}-\d{2})"[^>]*>/g)) {
      const index = Math.round((Date.parse(`${cell[1]}T00:00:00Z`) - oldest) / DAY);
      if (index < 0 || index >= DAYS) continue;
      const id = /\bid="([^"]+)"/.exec(cell[0])?.[1];
      // With no tooltip to read, the square's shade (0 to 4) still says roughly how busy the day was.
      const shade = Number(/\bdata-level="(\d)"/.exec(cell[0])?.[1] ?? 0);
      days[index] = (id !== undefined ? counts.get(id) : undefined) ?? shade;
      matched += 1;
    }
    // The calendar runs on the profile's own clock, so today's square can be missing for a few
    // hours either side of midnight. Fewer days than that means the page is not what we expect.
    return matched >= DAYS - 2 ? days : null;
  } catch {
    return null;
  }
}

async function loadPushes(): Promise<number[]> {
  // Midnight today, UTC. GitHub's timestamps are UTC too, so the buckets line up with its days.
  const today = Math.floor(Date.now() / DAY) * DAY;
  const oldest = today - (DAYS - 1) * DAY;

  const calendar = await loadCalendar(oldest);
  if (calendar) return calendar;

  // Fallback: the public events feed. It only knows about public repositories.
  const days = new Array<number>(DAYS).fill(0);

  // The events feed only goes back 300 events (or 90 days), a hundred to a page.
  for (let page = 1; page <= 3; page++) {
    let events: unknown;
    try {
      const response = await fetch(`https://api.github.com/users/${GITHUB_USER}/events/public?per_page=100&page=${page}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'portfolio-site' },
        // Without a token GitHub allows 60 calls an hour per server address. Once an hour is plenty.
        next: { revalidate: 3600 },
        signal: AbortSignal.timeout(PATIENCE),
      });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
      events = await response.json();
    } catch {
      // No first page means no answer at all. A later page failing still leaves the newer days counted.
      return page === 1 ? [] : days;
    }
    if (!Array.isArray(events)) return page === 1 ? [] : days;

    let reachedTheEnd = events.length < 100;
    for (const event of events) {
      if (!isRecord(event) || typeof event.created_at !== 'string') continue;
      const at = Date.parse(event.created_at);
      if (Number.isNaN(at)) continue;
      if (at < oldest) {
        // Newest first, so everything after this is older still.
        reachedTheEnd = true;
        break;
      }
      // The payload no longer says how many commits a push held, so a push counts as one.
      if (event.type !== 'PushEvent') continue;
      const index = Math.floor((at - oldest) / DAY);
      if (index >= 0 && index < DAYS) days[index] += 1;
    }
    if (reachedTheEnd) break;
  }
  return days;
}

async function loadFlags(): Promise<string[]> {
  // No database on this machine (or this deployment): no flags, and no client is even created.
  if (!process.env.DATABASE_URL) return [];
  try {
    const { prisma } = await import('@/lib/prisma');
    const giveUp = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('The database took too long.')), PATIENCE);
    });
    const flags = await Promise.race([
      prisma.trailFlag.findMany({
        where: { hidden: false },
        orderBy: { createdAt: 'desc' },
        take: MAX_FLAGS,
        select: { name: true },
      }),
      giveUp,
    ]);
    return flags.map((flag) => flag.name);
  } catch {
    // Unreachable, slow, or the table has not been made yet. The summit simply has no flags.
    return [];
  }
}

/** Everything the scene shows that comes from outside. Never throws: a part that fails comes back empty. */
export async function loadWorldData(): Promise<WorldData> {
  const [weather, pushes, flags] = await Promise.all([loadWeather(), loadPushes(), loadFlags()]);
  return { weather, pushes, flags };
}
