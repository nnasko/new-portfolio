import { NextResponse } from 'next/server';

// The guestbook at the summit of the home page: a visitor leaves a name and it flies on a little flag.
const MIN_LENGTH = 2;
const MAX_LENGTH = 14;
// Letters from any alphabet, then letters, spaces, hyphens and apostrophes. No digits or symbols,
// which also keeps out links, handles and most ways of disguising a rude word.
const NAME_PATTERN = /^\p{L}[\p{L} '-]*$/u;
// Checked on what was typed, before anything is tidied, to give a clearer answer than "letters only".
const LINK_PATTERN = /[@/\\:]|\.\w|https?|www/i;

// Refused wherever they turn up, even spelled out with spaces between the letters.
const RUDE_ANYWHERE = ['fuck', 'cunt', 'nigg', 'fagg', 'wank', 'hitler', 'whore', 'porn'];
// Refused only as whole words: these also sit inside ordinary names (Hancock, Nazir, Matsushita).
const RUDE_WORDS = ['shit', 'twat', 'cock', 'bitch', 'slut', 'rape', 'nazi', 'penis', 'vagina', 'arse', 'piss', 'sex', 'tits', 'anal', 'cum'];

const DAY = 24 * 60 * 60 * 1000;
const WINDOW = 10 * 60 * 1000;
const PER_WINDOW = 3;
// When each address last planted a flag. Kept in memory, so it only protects a single server
// instance and forgets everything on a restart: a speed bump, not a wall. The `hidden` column
// in the database is the real way to take a flag down.
const planted = new Map<string, number[]>();

function fail(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status });
}

/** True when this address may plant another flag now, and counts it if so. */
function allowed(address: string, now: number): boolean {
  // Clear out addresses that have gone quiet, so the map cannot grow for ever.
  if (planted.size > 500) {
    planted.forEach((times, key) => {
      if (times.every((at) => now - at > WINDOW)) planted.delete(key);
    });
  }
  const recent = (planted.get(address) ?? []).filter((at) => now - at < WINDOW);
  if (recent.length >= PER_WINDOW) {
    planted.set(address, recent);
    return false;
  }
  planted.set(address, [...recent, now]);
  return true;
}

function isRude(name: string): boolean {
  const words = name.split(/[ '-]+/);
  const squashed = words.join('');
  return RUDE_ANYWHERE.some((rude) => squashed.includes(rude)) || words.some((word) => RUDE_WORDS.includes(word));
}

/** Plants a flag with a visitor's name on it at the summit of the home page. */
export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail('That was not a name.', 400);
  }

  const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).name : undefined;
  if (typeof raw !== 'string') return fail('A name is needed.', 400);
  if (LINK_PATTERN.test(raw)) return fail('Just a name, no links or handles.', 400);

  // Curly apostrophes are what a phone types. The site's own words are all lowercase, so the flags are too.
  const name = raw.normalize('NFC').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  // Counted in whole characters, so an accented letter or one outside the basic set counts as one.
  const length = [...name].length;
  if (length < MIN_LENGTH || length > MAX_LENGTH) {
    return fail(`A name is ${MIN_LENGTH} to ${MAX_LENGTH} letters long.`, 400);
  }
  if (!NAME_PATTERN.test(name)) return fail('Letters, spaces, hyphens and apostrophes only.', 400);
  if (isRude(name)) return fail('Not that one. Try another name.', 400);

  if (!process.env.DATABASE_URL) return fail('The guestbook is not set up on this server.', 503);

  const now = Date.now();
  // Behind a proxy the first address in the list is the visitor's own.
  const address = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
  if (!allowed(address, now)) return fail('That is a lot of flags. Try again in a few minutes.', 429);

  try {
    // Loaded here rather than at the top of the file, so a server without a database never creates a client.
    const { prisma } = await import('@/lib/prisma');
    // One flag per name per day: asking twice is fine, it just does not add a second one.
    const already = await prisma.trailFlag.findFirst({
      where: { name, createdAt: { gte: new Date(now - DAY) } },
      select: { id: true },
    });
    if (!already) await prisma.trailFlag.create({ data: { name } });
  } catch {
    // The database is unreachable, or its table has not been made yet.
    return fail('The guestbook is not available right now.', 503);
  }

  return NextResponse.json({ ok: true, name });
}
