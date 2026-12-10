'use client';

import { useEffect, useRef, useState } from 'react';
import { arrivedUnderCover } from './leave';

interface LoaderProps {
  /** Share of the scene's files that have arrived, 0 to 1. */
  loaded: number;
  /** True once the scene is built and can be shown. */
  ready: boolean;
  /** Called as the screen starts to lift away: the cue for the scene to begin its opening. */
  onLift(): void;
  /** Called once the screen is out of view and can be removed. */
  onGone(): void;
  /** The lines that light up as the files come in. Other pages bring their own, the home page's are the default. */
  statement?: readonly string[];
}

// The statement lights up word by word as the files come in.
const STATEMENT = ['just loading', 'a mountain.', 'one sec.'];
// The count never runs faster than this, however quickly the files arrive, so a fast
// connection still gets to see the screen do its thing. Full count in about a second.
const FASTEST = 95;
// Coming from another page of the site, the visitor has already watched one of these, and most
// of the files are in the browser's cache. The count runs through in under half a second.
const FASTEST_AGAIN = 260;

/** Black, bold and bare: the loading screen that covers the scene until it is ready. */
export default function Loader({ loaded, ready, onLift, onGone, statement = STATEMENT }: LoaderProps): React.ReactElement {
  const LINES = statement.map((line) => line.split(' '));
  const WORD_COUNT = LINES.flat().length;
  // How many words come before each line, so every word knows its place in the whole statement.
  const LINE_STARTS = LINES.map((_, i) => LINES.slice(0, i).flat().length);
  const panelRef = useRef<HTMLDivElement>(null);
  const countRef = useRef<HTMLSpanElement>(null);
  const [lit, setLit] = useState(0);
  const [lifting, setLifting] = useState(false);
  // What the count is heading for. It stops just short until the scene is really ready.
  const goalRef = useRef(0);
  const liftRef = useRef(onLift);
  // A ref, because the counting loop below is started once and has to see the latest value.
  const wordCountRef = useRef(WORD_COUNT);

  useEffect(() => {
    goalRef.current = ready ? 100 : Math.min(96, loaded * 100);
    liftRef.current = onLift;
    wordCountRef.current = WORD_COUNT;
  }, [loaded, ready, onLift, WORD_COUNT]);

  useEffect(() => {
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const fastest = arrivedUnderCover() ? FASTEST_AGAIN : FASTEST;
    let shown = 0;
    let last = performance.now();
    let frame = 0;

    const tick = (now: number): void => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      shown = still ? goalRef.current : Math.min(goalRef.current, shown + fastest * dt);
      // The number and the bar change every frame, so they are written straight to the page
      // rather than through React state, which would redraw the whole screen sixty times a second.
      if (countRef.current) countRef.current.textContent = String(Math.floor(shown));
      panelRef.current?.style.setProperty('--loaded', String(shown / 100));
      setLit(Math.floor((shown / 100) * wordCountRef.current));

      if (shown >= 100) {
        setLifting(true);
        liftRef.current();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div
      ref={panelRef}
      role="status"
      // Only the panel's own slide (or fade) counts as "gone", not a word inside it changing colour.
      onTransitionEnd={(event) => {
        if (lifting && event.target === event.currentTarget) onGone();
      }}
      className={`absolute inset-0 z-20 flex flex-col justify-between bg-black p-5 font-[family-name:var(--font-inter)] text-white transition-[transform,opacity,border-radius] duration-[1100ms] ease-[cubic-bezier(0.76,0,0.24,1)] motion-reduce:duration-500 md:p-8 ${
        lifting
          ? 'pointer-events-none -translate-y-full rounded-b-[3rem] motion-reduce:translate-y-0 motion-reduce:opacity-0'
          : ''
      }`}
    >
      <p className="text-base font-semibold tracking-tight">atanas kyurkchiev</p>

      <p aria-hidden="true" className="text-[clamp(2.6rem,9.5vw,9rem)] font-extrabold leading-[0.95] tracking-[-0.045em]">
        {LINES.map((words, line) => (
          <span key={line} className="block">
            {words.map((text, i) => (
              <span
                key={text}
                className={`transition-colors duration-300 ${LINE_STARTS[line] + i < lit ? 'text-white' : 'text-white/20'}`}
              >
                {text}{' '}
              </span>
            ))}
          </span>
        ))}
      </p>

      <div>
        <p className="mb-4 flex items-baseline justify-between text-base font-semibold tracking-tight">
          <span className="sr-only">Loading</span>
          <span aria-hidden="true" className="text-white/50">
            loading
          </span>
          <span aria-hidden="true" className="tabular-nums">
            <span ref={countRef}>0</span>%
          </span>
        </p>
        {/* The bar's width follows --loaded, which the loop above sets on the panel. */}
        <div className="h-1 overflow-hidden rounded-full bg-white/20">
          <div className="h-full origin-left scale-x-[var(--loaded,0)] rounded-full bg-white" />
        </div>
      </div>
    </div>
  );
}
