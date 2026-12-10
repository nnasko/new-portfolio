'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { BLOCKS, FORM_NEXT, POSTCARD, TRAIL, WORK_STOP, type FieldName, type Line, type PlaceId } from './content';
import type { WorldData } from './data';
import { useLeave } from './leave';
import Loader from './Loader';
import { savePostcard } from './postcard';
import type { World } from './scene/createWorld';
import { clamp01, locate, STOP_COUNT } from './scene/progress';
import { createSound, type Sound } from './scene/sound';

type Status = 'loading' | 'ready' | 'failed';
type Answers = Record<FieldName, string>;
type Field = HTMLInputElement | HTMLTextAreaElement;

// The steps of the contact form that ask for something, and the field each one fills in.
const STEPS: Partial<Record<PlaceId, FieldName>> = {
  'write-name': 'name',
  'write-email': 'email',
  'write-message': 'message',
  'plant-flag': 'flag',
};
// The same limits the server sets in app/api/hello/route.ts and app/api/flags/route.ts.
const LIMITS: Record<FieldName, number> = { name: 40, email: 80, message: 400, flag: 14 };
// Letters from any alphabet, spaces, hyphens and apostrophes. The server checks again.
const FLAG_PATTERN = /^[\p{L}][\p{L} '’-]{1,13}$/u;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Scrolling this far (in CSS pixels) while on a side trip is taken as "carry on along the trail".
const SCROLL_TO_LEAVE = 48;

const PLACE_IDS = new Set<string>(BLOCKS.flatMap((block) => (block.place ? [block.place] : [])));
const isPlace = (value: string): value is PlaceId => PLACE_IDS.has(value);
/** True for links that only mean something inside the scene, such as "fly to the campfire". */
const inWorld = (href: string): boolean => /^(go|stop|form|do):/.test(href);

const NAV_LINK =
  'pointer-events-auto rounded-sm underline-offset-8 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current';
// Over the scene the links are white, like the 3D text, with a soft dark glow that keeps them
// readable over clouds, snow and a bright dusk sky alike. Dark text is only for the plain page
// shown when the scene cannot run, which has a pale background.
const ON_PLAIN_PAGE = 'text-[#14261D] [text-shadow:0_0_14px_rgba(255,248,232,0.9)]';
const ON_SCENE = 'text-[#FFFEF8] [text-shadow:0_0_12px_rgba(6,22,15,0.85),0_1px_2px_rgba(6,22,15,0.6)]';

function PlainLine({ line, first, tabbable }: { line: Line; first: boolean; tabbable: boolean }): React.ReactElement | null {
  if (line.kind === 'field') return null;
  if (line.kind === 'links') {
    // Links that fly the camera somewhere have nowhere to go outside the scene, so they are left as plain names.
    const names = line.links.filter((link) => inWorld(link.href) && !/^(next|back|see|try|send|plant)/.test(link.text));
    const pages = line.links.filter((link) => !inWorld(link.href));
    return (
      <>
        {names.length > 0 && <p className="mt-4 text-lg font-semibold">{names.map((link) => link.text).join(', ')}</p>}
        {pages.length > 0 && (
          <p className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
            {pages.map((link) => (
              <a key={link.href} href={link.href} tabIndex={tabbable ? undefined : -1} className="font-semibold underline underline-offset-4">
                {link.text}
              </a>
            ))}
          </p>
        )}
      </>
    );
  }
  // The big 3D name finishes the opening line in the scene, so the plain copy spells it out.
  if (line.kind === 'lead') return <h1 className="text-3xl italic">{line.text} atanas</h1>;
  if (line.kind === 'heading') return <h2 className={`text-4xl font-black ${first ? '' : 'mt-12'}`}>{line.text}</h2>;
  if (line.kind === 'role') return <p className="mt-4 text-lg font-semibold">{`${line.text} ${line.name}`}</p>;
  if (line.kind === 'strong') return <p className="mt-4 text-lg font-semibold">{line.text}</p>;
  if (line.kind === 'note') return <p className="mt-2 italic">{line.text}</p>;
  return <p className="mt-2 text-lg">{line.text}</p>;
}

interface WorldPageProps {
  /** The weather, GitHub activity and guestbook names, fetched on the server. */
  data: WorldData;
}

export default function WorldPage({ data }: WorldPageProps): React.ReactElement {
  const trackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const worldRef = useRef<World | null>(null);
  const fieldRefs = useRef<Record<FieldName, Field | null>>({ name: null, email: null, message: null, flag: null });
  const soundRef = useRef<Sound | null>(null);
  // The scene is built once, with whatever the server sent when the page first appeared.
  const dataRef = useRef(data);
  // The side trip the visitor is on, and how far down the page they were when they set off on it.
  // Refs as well as state, because the scroll listener below is set up once and has to see the latest.
  const placeRef = useRef<PlaceId | null>(null);
  const setOffRef = useRef(0);
  const { leave, onLinkClick, cover } = useLeave();
  const [section, setSection] = useState(0);
  const [clickable, setClickable] = useState(false);
  const [status, setStatus] = useState<Status>('loading');
  const [loaded, setLoaded] = useState(0);
  const [curtain, setCurtain] = useState(true);
  const [place, setPlace] = useState<PlaceId | null>(null);
  const [answers, setAnswers] = useState<Answers>({ name: '', email: '', message: '', flag: '' });
  const [soundOn, setSoundOn] = useState(false);
  const [sending, setSending] = useState(false);

  /** Flies to a side trip, or back to the trail with null. */
  const go = (next: PlaceId | null): void => {
    placeRef.current = next;
    setOffRef.current = window.scrollY;
    setPlace(next);
    worldRef.current?.goTo(next);
    const field = next ? STEPS[next] : undefined;
    // Done right here, in the same breath as the click or key press that led to it: a phone
    // only opens its keyboard when the focus is a direct result of a touch.
    if (field) fieldRefs.current[field]?.focus({ preventScroll: true });
    else Object.values(fieldRefs.current).forEach((input) => input?.blur());
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const track = trackRef.current;
    if (!canvas || !track) return;

    let world: World | null = null;
    let cancelled = false;

    // How far through the tall scroll track the visitor is, 0 at the top and 1 at the bottom.
    const readProgress = (): number => {
      const range = track.offsetHeight - window.innerHeight;
      return range > 0 ? clamp01(-track.getBoundingClientRect().top / range) : 0;
    };
    const leave = (): void => {
      placeRef.current = null;
      setPlace(null);
      world?.goTo(null);
      Object.values(fieldRefs.current).forEach((input) => input?.blur());
    };
    const onScroll = (): void => {
      const progress = readProgress();
      world?.setProgress(progress);
      setSection(locate(progress).section);
      // Scrolling on is the natural way to say "enough of this, back to the trail".
      if (placeRef.current && Math.abs(window.scrollY - setOffRef.current) > SCROLL_TO_LEAVE) leave();
    };
    const onResize = (): void => {
      world?.resize();
      onScroll();
    };
    const onPointer = (event: PointerEvent): void => {
      world?.setPointer((event.clientX / window.innerWidth) * 2 - 1, (event.clientY / window.innerHeight) * -2 + 1);
    };
    // A press pokes the 3D text under it. Touch screens have no hover, so the press also has to say where it is.
    const onPress = (event: PointerEvent): void => {
      onPointer(event);
      world?.poke();
    };
    // Once the pointer is gone nothing should stay pushed out or lit up as if it were still there.
    const onRelease = (): void => world?.releasePointer();
    // Silent, and without so much as opening an audio device, until the visitor turns it on.
    const sound = createSound();
    soundRef.current = sound;
    // Browsers only let a page make noise after a click or a key press. If sound was left on
    // last visit, the first one of either starts it again.
    const wake = (): void => {
      sound.wake();
      setSoundOn(sound.on);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && placeRef.current) leave();
      // The scene keeps an ear out for a cheat code.
      world?.key(event.key);
    };

    // Loaded on demand so three.js is not part of the first bundle the browser has to parse.
    import('./scene/createWorld')
      .then(({ createWorld }) => {
        if (cancelled) return;
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        world = createWorld(canvas, {
          reducedMotion,
          onHover: setClickable,
          onProgress: setLoaded,
          sound,
          data: dataRef.current,
          // Something in the scene that leads somewhere (the waterfall, say) was clicked.
          onVisit: (next) => {
            placeRef.current = next;
            setOffRef.current = window.scrollY;
            setPlace(next);
            world?.goTo(next);
          },
        });
        worldRef.current = world;
        onScroll();
        return world.ready.then(() => {
          if (!cancelled) setStatus('ready');
        });
      })
      // Covers both "no WebGL on this device" and "a model failed to download".
      .catch((error: unknown) => {
        // Without this a scene that will not start leaves no clue as to why.
        console.error(error);
        if (!cancelled) setStatus('failed');
      });

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('pointerdown', onPress, { passive: true });
    window.addEventListener('pointerdown', wake, { passive: true });
    window.addEventListener('pointercancel', onRelease);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keydown', wake);
    document.documentElement.addEventListener('pointerleave', onRelease);
    return () => {
      cancelled = true;
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerdown', onPress);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('pointercancel', onRelease);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', wake);
      sound.dispose();
      soundRef.current = null;
      document.documentElement.removeEventListener('pointerleave', onRelease);
      world?.dispose();
      worldRef.current = null;
    };
  }, []);

  /** Scrolls the page to a stop of the trail. */
  const toStop = (stop: number): void => {
    const track = trackRef.current;
    if (!track) return;
    const range = track.offsetHeight - window.innerHeight;
    window.scrollTo({ top: track.offsetTop + (range * stop) / (STOP_COUNT - 1), behavior: 'smooth' });
  };

  const answer = (field: FieldName, value: string): void => {
    setAnswers((current) => ({ ...current, [field]: value }));
    worldRef.current?.setField(field, value);
  };

  const send = async (): Promise<void> => {
    if (sending) return;
    setSending(true);
    fieldRefs.current.message?.blur();
    // The plane sets off at once. The wait alongside the request gives it time to get away
    // before the next words arrive, however fast the server answers.
    worldRef.current?.launch();
    const [sent] = await Promise.all([
      fetch('/api/hello', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: answers.name, email: answers.email, message: answers.message }),
      })
        .then((response) => response.ok)
        .catch(() => false),
      new Promise((resolve) => setTimeout(resolve, 1700)),
    ]);
    setSending(false);
    // The visitor may have wandered off while it was sending. Then there is nothing to show them here.
    if (placeRef.current !== 'write-message') return;
    if (sent) {
      answer('message', '');
      go('write-sent');
    } else {
      go('write-failed');
    }
  };

  /** Asks the server to keep a guestbook flag, and stands it at the summit either way. */
  const plant = async (): Promise<void> => {
    const name = answers.flag.trim().toLowerCase();
    fieldRefs.current.flag?.blur();
    const status = await fetch('/api/flags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
      .then((response) => response.status)
      .catch(() => 0);
    // The server did not like the name: the letters shake, and the visitor can try another.
    if (status === 400 || status === 422) {
      worldRef.current?.shake();
      fieldRefs.current.flag?.focus({ preventScroll: true });
      return;
    }
    answer('flag', '');
    go(null);
    // Any other failure (no database, too many flags in one go) still gets a flag to look at.
    // It just says that it will not be there next time.
    worldRef.current?.plantFlag(name, status >= 200 && status < 300);
  };

  /** Enter, or the "next" link: checks the answer to the current question and moves the form on. */
  const advance = (): void => {
    const world = worldRef.current;
    const step = placeRef.current;
    if (step === 'write-name') {
      if (answers.name.trim()) go('write-email');
      else world?.shake();
    } else if (step === 'write-email') {
      if (EMAIL_PATTERN.test(answers.email.trim())) go('write-message');
      else world?.shake();
    } else if (step === 'write-message') {
      if (answers.message.trim()) void send();
      else world?.shake();
    } else if (step === 'plant-flag') {
      if (FLAG_PATTERN.test(answers.flag.trim())) void plant();
      else world?.shake();
    }
  };

  // The links and project boards are drawn inside the canvas, so a click on it is passed on by hand.
  const followLink = (): void => {
    const href = worldRef.current?.linkAt();
    if (!href) {
      // A tap on the scene took the focus away from the hidden field, and on a phone that shuts
      // the keyboard. Put it back, so the visitor can carry on typing.
      const field = placeRef.current ? STEPS[placeRef.current] : undefined;
      if (field) fieldRefs.current[field]?.focus({ preventScroll: true });
      return;
    }
    if (href === TRAIL) {
      go(null);
    } else if (href === FORM_NEXT) {
      advance();
    } else if (href === POSTCARD) {
      const picture = worldRef.current?.snapshot();
      // Written in the same typeface as the rest of the page, whatever name the build gave it.
      if (picture && trackRef.current) void savePostcard(picture, getComputedStyle(trackRef.current).fontFamily);
    } else if (href.startsWith('go:')) {
      const target = href.slice(3);
      if (isPlace(target)) go(target);
    } else if (href.startsWith('stop:')) {
      go(null);
      toStop(Number(href.slice(5)));
    } else if (href.startsWith('/')) {
      leave(href);
    } else if (href.startsWith('mailto:')) {
      window.location.href = href;
    } else {
      window.open(href, '_blank', 'noopener,noreferrer');
    }
  };

  const failed = status === 'failed';
  const navTone = failed ? ON_PLAIN_PAGE : ON_SCENE;
  const asking = place ? STEPS[place] : undefined;
  // Each field can only be reached by keyboard while its question is the one on screen.
  const field = (name: FieldName): { tabIndex: number; maxLength: number; value: string; className: string } => ({
    tabIndex: asking === name ? 0 : -1,
    maxLength: LIMITS[name],
    value: answers[name],
    // 16px, because iPhones zoom the whole page in when a smaller field takes the focus.
    className: 'text-base',
  });

  return (
    // Six screens tall: the extra height is what gives the page something to scroll through
    // while the view itself stays pinned. Black behind the scene, to match the loading screen
    // in the moment before the first frame is drawn.
    <div ref={trackRef} className={`relative text-[#1E2A24] ${failed ? 'bg-[#F8DDB8]' : 'h-[600vh] bg-black'}`}>
      <div className={failed ? 'min-h-dvh' : 'sticky top-0 h-dvh overflow-hidden'}>
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          onClick={followLink}
          className={`absolute inset-0 h-full w-full ${failed ? 'hidden' : ''} ${clickable ? 'cursor-pointer' : ''}`}
        />
        {/* Darkens the corners a touch, which pulls the eye to the middle of the scene. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_55%,rgba(16,35,27,0.2)_100%)]"
        />

        <header
          className={`pointer-events-none absolute inset-x-0 top-0 z-10 flex items-baseline justify-between p-5 text-lg transition-colors duration-700 md:p-8 ${navTone}`}
        >
          <Link
            href="/"
            // Already on this page, so the name takes the visitor back to the start of the trail instead.
            onClick={(event) => {
              event.preventDefault();
              go(null);
              toStop(0);
            }}
            className={`${NAV_LINK} font-semibold`}
          >
            atanas kyurkchiev
          </Link>
          {/* The only on-screen UI: a shortcut along the trail and ways out to the other pages. */}
          <nav aria-label="Pages" className="flex gap-5 md:gap-8">
            {!failed && (
              <button
                type="button"
                onClick={() => {
                  go(null);
                  toStop(WORK_STOP);
                }}
                className={NAV_LINK}
              >
                work
              </button>
            )}
            <Link href="/cv" onClick={onLinkClick} className={NAV_LINK}>
              cv
            </Link>
            <Link href="/hire" onClick={onLinkClick} className={NAV_LINK}>
              hire me
            </Link>
          </nav>
        </header>

        {/* Sound is off until asked for. Tucked in the corner, out of the way of the 3D text. */}
        {!failed && (
          <button
            type="button"
            aria-pressed={soundOn}
            onClick={() => setSoundOn(soundRef.current?.toggle() ?? false)}
            className={`${NAV_LINK} ${ON_SCENE} absolute bottom-5 right-5 z-10 text-base md:bottom-8 md:right-8`}
          >
            {soundOn ? 'sound on' : 'sound off'}
          </button>
        )}

        {/* The contact form's real fields. What is typed here is drawn in the scene as 3D letters,
            so the fields themselves are kept out of sight. Real ones are still needed: they are
            what brings up a phone's keyboard, and they give paste, autofill and spell check for free. */}
        {!failed && (
          <form
            aria-label="Write to me"
            aria-hidden={asking ? undefined : true}
            // The browser's own "please include an @" bubble would point at a field nobody can see.
            // A wrong answer makes the 3D letters shake instead (see advance()).
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              advance();
            }}
            className="pointer-events-none absolute left-4 top-1/4 h-px w-px overflow-hidden opacity-0"
          >
            <label>
              your name
              <input
                ref={(node) => {
                  fieldRefs.current.name = node;
                }}
                type="text"
                autoComplete="name"
                enterKeyHint="next"
                onChange={(event) => answer('name', event.target.value)}
                {...field('name')}
              />
            </label>
            <label>
              your email
              <input
                ref={(node) => {
                  fieldRefs.current.email = node;
                }}
                type="email"
                autoComplete="email"
                autoCapitalize="off"
                enterKeyHint="next"
                onChange={(event) => answer('email', event.target.value)}
                {...field('email')}
              />
            </label>
            <label>
              your message
              <textarea
                ref={(node) => {
                  fieldRefs.current.message = node;
                }}
                enterKeyHint="send"
                onChange={(event) => answer('message', event.target.value)}
                // Enter sends, as it does in a chat. Shift and Enter still starts a new line.
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.shiftKey) return;
                  event.preventDefault();
                  advance();
                }}
                {...field('message')}
              />
            </label>
            <label>
              a name for your flag
              <input
                ref={(node) => {
                  fieldRefs.current.flag = node;
                }}
                type="text"
                autoComplete="given-name"
                enterKeyHint="done"
                onChange={(event) => answer('flag', event.target.value)}
                {...field('flag')}
              />
            </label>
            <button type="submit" tabIndex={-1}>
              next
            </button>
          </form>
        )}

        {/* A plain copy of the words that are drawn inside the scene. Normally only screen readers and
            search engines get it. If the scene cannot run at all, it becomes the page instead. */}
        <main className={failed ? 'mx-auto max-w-xl px-6 pb-16 pt-28' : 'sr-only'}>
          {BLOCKS.filter((block) => !block.place?.startsWith('write-') && block.place !== 'plant-flag').map((block, index) => (
            <section key={index}>
              {block.lines.map((line, i) => (
                <PlainLine key={i} line={line} first={index === 0} tabbable={failed} />
              ))}
            </section>
          ))}
        </main>

        {curtain && !failed && (
          <Loader
            loaded={loaded}
            ready={status === 'ready'}
            onLift={() => worldRef.current?.begin()}
            onGone={() => setCurtain(false)}
          />
        )}
      </div>
      {cover}
    </div>
  );
}
