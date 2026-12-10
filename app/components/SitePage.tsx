import Link from 'next/link';
import { fraunces, inter } from '../fonts';

// Colours are lifted from the 3D world (app/world/scene/labels.ts): the cream of its letters is the
// paper here, its dark green is the ink, and the green dot is the one that ends every 3D heading.
const LINK =
  'rounded-sm underline-offset-8 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current';

/** Shared class for links inside the copy of these pages. */
export const TEXT_LINK =
  'rounded-sm underline decoration-[#22A862] decoration-2 underline-offset-4 hover:text-[#0A5F47] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current';

const PAGES = [
  // The work lives inside the 3D world, so this one goes home.
  { href: '/', label: 'work' },
  { href: '/cv', label: 'cv' },
  { href: '/hire', label: 'hire me' },
] as const;

type DotHeadingProps = {
  level: 1 | 2;
  children: string;
};

/**
 * A lower-case Fraunces heading that ends in the small green dot, like the 3D headings in the world.
 * The stacked text shadow fakes the extruded side of those letters.
 */
export function DotHeading({ level, children }: DotHeadingProps): React.ReactElement {
  const Tag = level === 1 ? 'h1' : 'h2';
  const cut = children.lastIndexOf(' ') + 1;
  const start = children.slice(0, cut);
  const last = children.slice(cut);
  const size =
    level === 1
      ? 'text-5xl leading-none tracking-tight [text-shadow:1px_1px_0_#2F7D67,2px_2px_0_#2F7D67,3px_3px_0_#2F7D67] md:text-7xl'
      : 'text-3xl leading-tight [text-shadow:1px_1px_0_#2F7D67,2px_2px_0_#2F7D67] md:text-4xl';
  return (
    <Tag
      className={`font-[family-name:var(--font-fraunces)] font-black text-[#0C3327] print:[text-shadow:none] ${size}`}
    >
      {start}
      {/* The last word and the dot are kept together, so the dot never wraps on to a line of its own. */}
      <span className="whitespace-nowrap">
        {last}
        <span
          aria-hidden="true"
          className="ml-[0.08em] inline-block h-[0.2em] w-[0.2em] rounded-full bg-[#22A862] [box-shadow:1px_1px_0_#0A5F47]"
        />
      </span>
    </Tag>
  );
}

/** The low-poly ridge along the bottom of the page: a flat echo of the hills on the home page. */
function Ridge(): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 2400 200"
      // Crops the sides on narrow screens instead of squashing the trees.
      preserveAspectRatio="xMidYMax slice"
      className="mt-24 block h-32 w-full md:h-44 print:hidden"
    >
      <polygon
        fill="#BFD9BE"
        points="0,200 0,120 180,70 330,110 520,40 700,105 860,75 1040,125 1210,50 1400,110 1560,60 1750,115 1930,45 2110,100 2260,70 2400,115 2400,200"
      />
      <polygon
        fill="#2F7D67"
        points="0,200 0,150 140,115 300,150 470,100 640,145 800,120 990,160 1150,105 1330,150 1500,118 1680,158 1860,108 2040,148 2220,120 2400,152 2400,200"
      />
      <polygon
        fill="#0A5F47"
        points="0,200 0,178 220,150 420,176 640,146 860,180 1080,152 1300,178 1520,150 1740,180 1960,154 2180,178 2400,156 2400,200"
      />
      {/* A few pines standing on the front ridge. */}
      <g fill="#0C3327">
        <polygon points="596,150 612,96 628,150" />
        <polygon points="640,148 660,82 680,148" />
        <polygon points="1050,156 1066,104 1082,156" />
        <polygon points="1490,154 1510,88 1530,154" />
        <polygon points="1536,152 1550,106 1564,152" />
        <polygon points="1930,158 1946,108 1962,158" />
      </g>
    </svg>
  );
}

type SitePageProps = {
  /** Which page this is, so its own link in the header can be marked. */
  current: '/cv' | '/hire';
  children: React.ReactNode;
};

/** Frame for the plain pages: the same small header as the 3D home page, on cream paper. */
export function SitePage({ current, children }: SitePageProps): React.ReactElement {
  return (
    <div
      className={`${fraunces.variable} ${inter.variable} flex min-h-screen flex-col bg-[#FFF8E8] font-[family-name:var(--font-inter)] text-[#14261D] print:bg-white`}
    >
      <header className="flex items-baseline justify-between p-5 font-[family-name:var(--font-fraunces)] text-lg md:p-8 print:hidden">
        <Link href="/" className={`${LINK} font-semibold`}>
          atanas kyurkchiev
        </Link>
        <nav aria-label="Pages" className="flex gap-5 md:gap-8">
          {PAGES.map((page) => (
            <Link
              key={page.href}
              href={page.href}
              aria-current={page.href === current ? 'page' : undefined}
              className={`${LINK} ${page.href === current ? 'underline decoration-[#22A862] decoration-2' : ''}`}
            >
              {page.label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 pt-10 md:px-8 md:pt-16 print:max-w-none print:p-0">
        {children}
      </main>
      <Ridge />
    </div>
  );
}
