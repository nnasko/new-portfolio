'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { SitePage } from '../components/SitePage';
import { fraunces, inter } from '../fonts';
import { useLeave } from '../world/leave';
import Loader from '../world/Loader';
import { clamp01 } from '../world/scene/progress';
import { CV } from './cvContent';
import CvPlain from './CvPlain';
import { HIRE } from './hireContent';
import HirePlain from './HirePlain';
import type { Room } from './scene/createRoom';
import type { RoomContent, RoomId } from './types';

type Status = 'loading' | 'ready' | 'failed';

interface RoomPageProps {
  room: RoomId;
}

const PATHS: Record<RoomId, '/hire' | '/cv'> = { hire: '/hire', cv: '/cv' };
const CONTENT: Record<RoomId, RoomContent> = { hire: HIRE, cv: CV };
// How tall the page is: the extra height is what there is to scroll through while the view
// itself stays pinned. About one and a quarter screens for each leg between two stops.
const TRACK: Record<RoomId, string> = { hire: 'h-[480vh]', cv: 'h-[980vh]' };
// What the loading screen says while the room's files come in.
const STATEMENT: Record<RoomId, string[]> = {
  hire: ['just loading', 'the studio.', 'one sec.'],
  cv: ['just loading', 'the desk.', 'one sec.'],
};

const NAV_LINK =
  'pointer-events-auto rounded-sm underline-offset-8 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current';

const PAGES = [
  // The work lives inside the 3D world, so this one goes home.
  { href: '/', label: 'work' },
  { href: '/cv', label: 'cv' },
  { href: '/hire', label: 'hire me' },
] as const;

/**
 * One of the two indoor pages as a 3D scene: /hire is a small studio, /cv is a desk. The words
 * are solid letters standing in the scene, so the only HTML on show is the row of links at the top.
 * If the scene cannot run, or the visitor asks for it, the same words are shown as a plain page.
 */
export default function RoomPage({ room }: RoomPageProps): React.ReactElement {
  const trackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const roomRef = useRef<Room | null>(null);
  const { leave, onLinkClick, cover } = useLeave();
  const [clickable, setClickable] = useState(false);
  const [status, setStatus] = useState<Status>('loading');
  const [loaded, setLoaded] = useState(0);
  const [curtain, setCurtain] = useState(true);
  // Set by the "plain version" link, which only shows up for people moving about with the keyboard.
  const [plain, setPlain] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const track = trackRef.current;
    if (plain || !canvas || !track) return;

    let scene: Room | null = null;
    let cancelled = false;

    // How far through the tall scroll track the visitor is, 0 at the top and 1 at the bottom.
    const onScroll = (): void => {
      const range = track.offsetHeight - window.innerHeight;
      scene?.setProgress(range > 0 ? clamp01(-track.getBoundingClientRect().top / range) : 0);
    };
    const onResize = (): void => {
      scene?.resize();
      onScroll();
    };
    const onPointer = (event: PointerEvent): void => {
      scene?.setPointer((event.clientX / window.innerWidth) * 2 - 1, (event.clientY / window.innerHeight) * -2 + 1);
    };
    // A press pokes the 3D text under it. Touch screens have no hover, so the press also has to say where it is.
    const onPress = (event: PointerEvent): void => {
      onPointer(event);
      scene?.poke();
    };
    // Once the pointer is gone nothing should stay pushed out or lit up as if it were still there.
    const onRelease = (): void => scene?.releasePointer();

    // Loaded on demand so three.js is not part of the first bundle the browser has to parse.
    Promise.all([
      import('./scene/createRoom'),
      room === 'hire' ? import('./scene/studio').then((file) => file.STUDIO) : import('./scene/desk').then((file) => file.DESK),
    ])
      .then(([{ createRoom }, set]) => {
        if (cancelled) return;
        const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        scene = createRoom(canvas, CONTENT[room], set, { reducedMotion, onHover: setClickable, onProgress: setLoaded });
        roomRef.current = scene;
        onScroll();
        return scene.ready.then(() => {
          if (!cancelled) setStatus('ready');
        });
      })
      // Covers both "no WebGL on this device" and "a model failed to download".
      .catch(() => {
        if (!cancelled) setStatus('failed');
      });

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    window.addEventListener('pointermove', onPointer, { passive: true });
    window.addEventListener('pointerdown', onPress, { passive: true });
    window.addEventListener('pointercancel', onRelease);
    document.documentElement.addEventListener('pointerleave', onRelease);
    return () => {
      cancelled = true;
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerdown', onPress);
      window.removeEventListener('pointercancel', onRelease);
      document.documentElement.removeEventListener('pointerleave', onRelease);
      scene?.dispose();
      roomRef.current = null;
    };
  }, [room, plain]);

  // The links, and the things with secrets, are drawn inside the canvas, so a click on it is passed on by hand.
  const onCanvasClick = (): void => {
    const href = roomRef.current?.click();
    if (!href) return;
    if (href.startsWith('mailto:')) window.location.href = href;
    // The PDF is a file, not a page of the site, so the router is not asked to show it.
    else if (href.startsWith('/') && !href.endsWith('.pdf')) leave(href);
    else window.open(href, '_blank', 'noopener,noreferrer');
  };

  const Plain = room === 'hire' ? HirePlain : CvPlain;

  if (plain || status === 'failed') {
    return (
      <SitePage current={PATHS[room]}>
        <Plain tabbable />
      </SitePage>
    );
  }

  return (
    // Black behind the scene, to match the loading screen in the moment before the first frame is drawn.
    <div
      ref={trackRef}
      className={`relative bg-black ${fraunces.variable} ${inter.variable} font-[family-name:var(--font-fraunces)] ${TRACK[room]}`}
    >
      <div className="sticky top-0 h-dvh overflow-hidden">
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          onClick={onCanvasClick}
          className={`absolute inset-0 h-full w-full ${clickable ? 'cursor-pointer' : ''}`}
        />

        <header className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-baseline justify-between p-5 text-lg text-[#FFFEF8] [text-shadow:0_0_12px_rgba(0,0,0,0.85),0_1px_2px_rgba(0,0,0,0.6)] md:p-8">
          <Link href="/" onClick={onLinkClick} className={`${NAV_LINK} font-semibold`}>
            atanas kyurkchiev
          </Link>
          <nav aria-label="Pages" className="flex gap-5 md:gap-8">
            {PAGES.map((page) => (
              <Link
                key={page.href}
                href={page.href}
                // The link to the page already on show goes nowhere, so it brings up no sheet.
                onClick={page.href === PATHS[room] ? undefined : onLinkClick}
                aria-current={page.href === PATHS[room] ? 'page' : undefined}
                className={`${NAV_LINK} ${page.href === PATHS[room] ? 'underline decoration-[#22A862] decoration-2' : ''}`}
              >
                {page.label}
              </Link>
            ))}
          </nav>
        </header>

        {/* The words in the scene cannot be reached with the Tab key. This link can: it is out of
            sight until it has the focus, and swaps the scene for the same words as an ordinary page. */}
        <button
          type="button"
          onClick={() => setPlain(true)}
          className="sr-only rounded-sm bg-[#FFFEF8] px-3 py-2 text-[#14261D] focus:not-sr-only focus:absolute focus:bottom-5 focus:left-5 focus:z-30"
        >
          read this page as plain text
        </button>

        {/* A plain copy of the words that are drawn inside the scene, for screen readers and search engines. */}
        <main className="sr-only">
          <Plain tabbable={false} />
        </main>

        {curtain && (
          <Loader
            loaded={loaded}
            ready={status === 'ready'}
            statement={STATEMENT[room]}
            onLift={() => roomRef.current?.begin()}
            onGone={() => setCurtain(false)}
          />
        )}
      </div>
      {cover}
    </div>
  );
}
