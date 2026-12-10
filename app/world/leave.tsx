'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

// Moving between the three 3D pages. Every one of them opens behind a black loading screen that
// lifts away upwards, so leaving is the other half of the same move: a black sheet rises from the
// bottom of the screen, the page is swapped behind it, and the next page's loading screen (also
// black, also full screen) carries on from there. The visitor sees one sheet come up and go on up.

// When the sheet last finished covering a page, on the browser's own clock. Kept outside React
// because it has to outlive the page that set it: the next page reads it.
let coveredAt = -Infinity;

/** True on a page that was reached under the sheet a moment ago, not by typing its address or reloading. */
export function arrivedUnderCover(): boolean {
  return performance.now() - coveredAt < 10000;
}

interface Leave {
  /** Covers the page, then goes to `href`. */
  leave(href: string): void;
  /** For links: runs leave() in place of the browser's own jump. Modified clicks (new tab and so on) are left alone. */
  onLinkClick(event: React.MouseEvent<HTMLAnchorElement>): void;
  /** The sheet itself. Render it last in the page, it is nothing until leave() is called. */
  cover: React.ReactElement | null;
}

export function useLeave(): Leave {
  const router = useRouter();
  const [to, setTo] = useState<string | null>(null);

  const leave = (href: string): void => {
    if (to) return;
    // No sheet for people who have asked for less motion: the next page simply opens.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      router.push(href);
      return;
    }
    // Fetched while the sheet is on its way up, so the swap behind it is quick.
    router.prefetch(href);
    setTo(href);
  };

  return {
    leave,
    onLinkClick(event: React.MouseEvent<HTMLAnchorElement>): void {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      leave(new URL(event.currentTarget.href).pathname);
    },
    cover: to ? (
      <div
        aria-hidden="true"
        onAnimationEnd={() => {
          coveredAt = performance.now();
          router.push(to);
        }}
        className="fixed inset-0 z-50 animate-cover bg-black"
      />
    ) : null,
  };
}
