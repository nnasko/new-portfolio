// Every word shown in the world lives here. The 3D scene builds it as solid white letters standing
// in the world, and the page keeps a plain copy for screen readers and for devices that cannot run the scene.
// Kept free of three.js so the page can import it without pulling the 3D library into the first bundle.

/**
 * Side trips off the main trail. Each one is a spot in the world with its own view and its own
 * text, reached by picking a link in the scene rather than by scrolling. Where each one is in the
 * world is set in scene/places.ts.
 */
export type PlaceId =
  | 'design'
  | 'build'
  | 'apps'
  | 'care'
  | 'now'
  | 'propscribe'
  | 'brandemic'
  | 'merch-hive'
  | 'write-name'
  | 'write-email'
  | 'write-message'
  | 'write-sent'
  | 'write-failed'
  | 'plant-flag';

/** The things a visitor types at the summit: the contact form's answers, and the name for a guestbook flag. */
export type FieldName = 'name' | 'email' | 'message' | 'flag';
/**
 * Text in the scene that changes while the page is open: the typed fields, the count of secrets
 * found, the weather in Norwich, and the few words that pop up over something that was clicked.
 */
export type LiveName = FieldName | 'secrets' | 'weather' | 'caption';

// Easter eggs hidden along the trail. Each is something in the scene that does a trick when
// clicked (the festival also answers to the old cheat code on a keyboard).
export const SECRETS = [
  'home-name', 'home-fox', 'home-rabbit', 'home-deer', 'home-duck', 'home-fire', 'home-tent', 'home-signpost',
  'home-boat', 'home-mill', 'home-easel', 'home-cabin', 'home-lookout', 'home-balloon', 'home-sun', 'home-postbox',
  'home-flag', 'home-festival',
  'home-sheep', 'home-van', 'home-kite', 'home-frog', 'home-nessie', 'home-snowman', 'home-telescope',
  'home-owl', 'home-gondola', 'home-ufo',
  'home-hiker', 'home-waterfall',
  'home-skim', 'home-marshmallow', 'home-bell', 'home-tractor', 'home-bottle', 'home-tools', 'home-flowers',
  'home-season',
] as const;
export type SecretId = (typeof SECRETS)[number];

// Links inside the scene can do more than open a page. These made-up prefixes say what:
// "go:" flies to a side trip (or back to the trail), "stop:" scrolls on to a stop of the trail,
// "form:" moves the contact form on a step. The page reads them in followLink().
export const TRAIL = 'go:trail';
const go = (place: PlaceId): string => `go:${place}`;
export const FORM_NEXT = 'form:next';
/** Saves a picture of the view as a postcard. */
export const POSTCARD = 'do:postcard';

// What clients said, word for word, from the reviews on kyurkchiev.group. Each one is a message
// in a bottle on the lake. Lower case like the rest of the site.
export const QUOTES = [
  { text: 'he just understands modern design and completely gets the vibe you’re trying to achieve from the outset.', by: 'joel, merch hive' },
  { text: 'very fast and great comms ... works like a dream.', by: 'jake, surplush' },
  { text: 'excellent services, hassle free and very prompt.', by: 'vasil, qantori' },
];

/** Shown when the tool board in the cabin's yard is clicked. */
/** What the tractor's field is doing on a mountain. Said when the tractor is clicked. */
export const FARM = 'norwich is ringed by fields like this one.';

export const STACK = 'my usual tools: typescript, react, next.js, postgres, prisma and swift.';

export const EMAIL = 'hello@kyurkchiev.group';

export interface Project {
  place: PlaceId;
  name: string;
  detail: string;
  /** A couple of sentences for the project's own spot, taken from its write-up on the studio site. */
  story: string;
  scope: string;
  href: string;
}

// Same order as the trail boards in the scene, left to right. These are the studio's most recent
// builds, and each links to its write-up on the studio site.
export const PROJECTS: Project[] = [
  {
    place: 'propscribe',
    name: 'propscribe',
    detail: 'proptech saas, 2026',
    story:
      'an ios app and a web dashboard that turn a surveyor’s site notes into a rics home survey report. it works offline, and every ai edit is logged.',
    scope: 'ai, saas and ios, 2026',
    href: 'https://kyurkchiev.group/work/propscribe',
  },
  {
    place: 'brandemic',
    name: 'brandemic',
    detail: 'e-commerce and packaging, 2026',
    story:
      'an online shop for custom branded packaging in norwich. customers pick a product, upload their artwork, approve a proof and pay on the site, so nobody has to email back and forth.',
    scope: 'e-commerce, 3d and automation, 2026',
    href: 'https://kyurkchiev.group/work/brandemic',
  },
  {
    place: 'merch-hive',
    name: 'merch hive',
    detail: 'brand and merchandise, 2026',
    story:
      'a site for a merchandise and print studio based at norwich airport. big type, big photos, and animation that follows the scroll.',
    scope: 'brand, motion and shopify, 2026',
    href: 'https://kyurkchiev.group/work/merch-hive',
  },
];

interface Skill {
  place: PlaceId;
  name: string;
  detail: string;
  /** The longer version, shown at the skill's own spot in the world. */
  story: string;
  /** A closing line that ties the skill to what the camera is looking at there. */
  aside: string;
}

const SKILLS: Skill[] = [
  {
    // Seen at the giant easel on the painter's knoll.
    place: 'design',
    name: 'design',
    detail: 'designed from scratch for each business',
    story:
      'i don’t use templates. each site gets designed from scratch, and i sort out the type, colours and layout before i write any code.',
    aside: 'the easel is painting the mountain behind it.',
  },
  {
    // Seen at the log cabin that is still going up.
    place: 'build',
    name: 'build',
    detail: 'written in next.js, react and typescript',
    story:
      'i write the code myself in next.js, react and typescript, with no page builders, so the sites load fast. this page is three.js, and the models were built in blender.',
    aside: 'the cabin isn’t finished yet. try clicking it.',
  },
  {
    // Seen at the watermill on the lake.
    place: 'apps',
    name: 'web apps',
    detail: 'logins, payments and admin dashboards',
    story:
      'the stuff behind the login: user accounts, payments, admin screens, and hooking into whatever other systems the business already uses.',
    aside: 'the wheel really does drive those cogs.',
  },
  {
    // Seen under the lookout tower.
    place: 'care',
    name: 'care',
    detail: 'hosting, updates and fixes after launch',
    story: 'after a site goes live i host it, keep it updated and fix things when they break. if something’s wrong, you message me directly.',
    aside: 'there’s usually an owl up there too.',
  },
];

// What is going on at the moment. Shown at the hidden den behind the waterfall, which is only
// found by clicking the falls. Kept as a short list so it is quick to bring up to date.
const NOW = [
  'interning as an engineer at revolut, and studying computer science at lancaster.',
  'building sites and web apps for clients at kyurkchiev group in between.',
  'lately i’ve been learning three.js and blender, which is how this page happened.',
];

export interface TextLink {
  text: string;
  href: string;
}

export type Line =
  | { kind: 'heading' | 'lead' | 'body' | 'strong' | 'note'; text: string }
  /** One row of links, side by side. */
  | { kind: 'links'; links: TextLink[] }
  /** A job title followed by the employer's logo. `logo` is that logo's letter in fonts/logo.json. */
  | { kind: 'role'; text: string; logo: string; name: string }
  /**
   * Whatever the visitor has typed into one field of the contact form, as 3D letters.
   * `big` is for short answers shown large on one line, otherwise it wraps like body text.
   * `caret` adds the blinking marker after the last letter.
   */
  | { kind: 'field'; field: LiveName; big: boolean; caret: boolean };

/**
 * Where a block stands. It is worked out for the camera resting at the block's own stop or side
 * trip, as a position on that view's screen, and the block is then left standing at that spot
 * in the world while the camera moves about (see scene/anchors.ts).
 */
export interface Placement {
  /** Where the block is pinned on screen, as a share of it: 0,0 is the top left, 1,1 the bottom right. */
  x: number;
  y: number;
  /** Which point of the block sits on that pin: 0 is its left or top edge, 1 its right or bottom edge. */
  ax: number;
  ay: number;
  /** Turns the block about its upright axis, in radians. Negative brings the ends of the lines towards the viewer. */
  yaw?: number;
  /** Tips the block, in radians. Positive leans its top towards the viewer, which shows more of the tops of the letters. */
  pitch?: number;
  /**
   * Rests the bottom of the block on the ground, wherever the ground is at the block's distance,
   * instead of holding it at `y`. `y` then only says how low on the screen it may go when the
   * ground falls away beneath it.
   */
  stand?: boolean;
  /** Overrides the block's own `depth`, for a screen shape that wants the text nearer or further. */
  depth?: number;
  /**
   * For a standing block: how far above `y` the ground may hold it, as a share of the screen's
   * height. If the ground at its distance is higher up the screen than that, the block is
   * brought nearer, where the ground is lower.
   */
  sink?: number;
}

export interface Block {
  /** The stop of the trail this text belongs to. */
  stop: number;
  /** Set when the text belongs to a side trip. It is then shown there, and not on the trail. */
  place?: PlaceId;
  align: 'left' | 'center';
  /** Widest the text may run before wrapping, in CSS pixels. */
  width: number;
  /**
   * How far from its stop's camera the text stands, in world units. Further away means bigger
   * letters in the world, which stay readable for more of the walk up to them and past them.
   */
  depth: number;
  wide: Placement;
  narrow: Placement;
  lines: Line[];
}

type Layout = Pick<Block, 'align' | 'width' | 'wide' | 'narrow'>;

// Standing on the ground to the left on a desktop screen, turned so the lines run towards the
// viewer. On a phone: face on, nearer, so the words stand low and leave the top of the view clear.
const SIDE: Layout = {
  align: 'left',
  width: 520,
  wide: { x: 0.055, y: 0.94, ax: 0, ay: 1, yaw: -0.14, stand: true },
  narrow: { x: 0.065, y: 0.965, ax: 0, ay: 1, stand: true, depth: 13, sink: 0.07 },
};

// The contact form hangs in the sky from the top instead, so it grows downwards as the visitor
// types and stays clear of a phone's keyboard, which covers the bottom half of the screen.
const FORM: Layout = {
  align: 'left',
  width: 660,
  wide: { x: 0.07, y: 0.2, ax: 0, ay: 0, yaw: -0.1 },
  narrow: { x: 0.065, y: 0.12, ax: 0, ay: 0 },
};

const BACK_TO_TRAIL: TextLink = { text: 'back to the trail', href: TRAIL };
const BACK_TO_SUMMIT: TextLink = { text: 'back to the summit', href: TRAIL };

const SKILLS_STOP = 2;
export const WORK_STOP = 3;
const CONTACT_STOP = 4;

const skillBlocks: Block[] = SKILLS.map((skill, i) => {
  const next = SKILLS[i + 1];
  return {
    stop: SKILLS_STOP, place: skill.place, depth: 19, ...SIDE,
    lines: [
      { kind: 'heading', text: skill.name },
      { kind: 'body', text: skill.story },
      { kind: 'note', text: skill.aside },
      {
        kind: 'links',
        links: [
          // The last one leads on to the proof instead of round in a circle.
          next ? { text: `next: ${next.name}`, href: go(next.place) } : { text: 'see the work', href: `stop:${WORK_STOP}` },
          BACK_TO_TRAIL,
        ],
      },
    ],
  };
});

const nowBlock: Block = {
  stop: SKILLS_STOP, place: 'now', depth: 20, ...SIDE,
  lines: [
    { kind: 'heading', text: 'now' },
    ...NOW.map((text): Line => ({ kind: 'body', text })),
    { kind: 'note', text: 'you found the den behind the waterfall.' },
    { kind: 'links', links: [BACK_TO_TRAIL] },
  ],
};

const projectBlocks: Block[] = PROJECTS.map((project, i) => {
  const next = PROJECTS[(i + 1) % PROJECTS.length];
  return {
    stop: WORK_STOP, place: project.place, depth: 20, ...SIDE,
    lines: [
      { kind: 'heading', text: project.name },
      { kind: 'body', text: project.story },
      { kind: 'note', text: project.scope },
      {
        kind: 'links',
        links: [
          { text: 'read the write-up', href: project.href },
          { text: `next: ${next.name}`, href: go(next.place) },
          BACK_TO_TRAIL,
        ],
      },
    ],
  };
});

// The contact form, one question at a time. Each step is its own side trip a few paces further
// round the summit, so answering walks the visitor round the flag.
const formBlocks: Block[] = [
  {
    stop: CONTACT_STOP, place: 'write-name', depth: 22, ...FORM,
    lines: [
      { kind: 'lead', text: 'what’s your name?' },
      { kind: 'field', field: 'name', big: true, caret: true },
      { kind: 'note', text: 'type it, then press enter' },
      { kind: 'links', links: [{ text: 'next', href: FORM_NEXT }, BACK_TO_SUMMIT] },
    ],
  },
  {
    stop: CONTACT_STOP, place: 'write-email', depth: 22, ...FORM,
    lines: [
      { kind: 'lead', text: 'and where can i write back?' },
      { kind: 'field', field: 'email', big: true, caret: true },
      { kind: 'note', text: 'your email, then enter' },
      { kind: 'links', links: [{ text: 'next', href: FORM_NEXT }, BACK_TO_SUMMIT] },
    ],
  },
  {
    stop: CONTACT_STOP, place: 'write-message', depth: 22, ...FORM,
    lines: [
      { kind: 'lead', text: 'what’s on your mind?' },
      { kind: 'field', field: 'message', big: false, caret: true },
      { kind: 'note', text: 'enter sends it. shift and enter starts a new line.' },
      { kind: 'links', links: [{ text: 'send it', href: FORM_NEXT }, BACK_TO_SUMMIT] },
    ],
  },
  {
    stop: CONTACT_STOP, place: 'write-sent', depth: 22, ...FORM,
    lines: [
      { kind: 'lead', text: 'sent. thanks,' },
      { kind: 'field', field: 'name', big: true, caret: false },
      { kind: 'body', text: 'your message is on its way. i’ll write back soon.' },
      { kind: 'links', links: [BACK_TO_SUMMIT] },
    ],
  },
  {
    stop: CONTACT_STOP, place: 'write-failed', depth: 22, ...FORM,
    lines: [
      { kind: 'lead', text: 'that didn’t send.' },
      { kind: 'body', text: `nothing is lost, your message is still here. try again, or email me at ${EMAIL} instead.` },
      {
        kind: 'links',
        links: [{ text: 'try again', href: go('write-message') }, { text: 'email me', href: `mailto:${EMAIL}` }, BACK_TO_SUMMIT],
      },
    ],
  },
];

export const BLOCKS: Block[] = [
  {
    // Hung in the air just in front of the name, so it stays with the name as the camera moves.
    stop: 0, align: 'center', width: 320, depth: 40,
    wide: { x: 0.5, y: 0.29, ax: 0.5, ay: 0.5 },
    narrow: { x: 0.5, y: 0.29, ax: 0.5, ay: 0.5 },
    lines: [{ kind: 'lead', text: 'hi, i’m' }],
  },
  {
    // On the slope of the hill below the name.
    stop: 0, align: 'center', width: 560, depth: 19,
    wide: { x: 0.5, y: 0.95, ax: 0.5, ay: 1, pitch: 0.12, stand: true },
    narrow: { x: 0.5, y: 0.95, ax: 0.5, ay: 1, pitch: 0.12, stand: true },
    lines: [
      { kind: 'body', text: 'i design and build websites and web apps in norwich, and run a small studio called kyurkchiev group.' },
      { kind: 'note', text: 'scroll to set off' },
    ],
  },
  {
    stop: 1, depth: 23, ...SIDE,
    lines: [
      { kind: 'heading', text: 'about' },
      { kind: 'body', text: 'i’m 19 and study computer science at lancaster. i started kyurkchiev group in 2025 to build websites for businesses. i travel when i can, most recently a month round eastern europe.' },
      { kind: 'role', text: 'engineering intern at', logo: 'r', name: 'revolut' },
      { kind: 'note', text: 'home base: norwich, 52.63°N 1.30°E' },
      // What it is doing in Norwich right now. Left empty when the weather service does not answer.
      { kind: 'field', field: 'weather', big: false, caret: false },
    ],
  },
  {
    stop: SKILLS_STOP, depth: 26, ...SIDE,
    lines: [
      { kind: 'heading', text: 'what i do' },
      ...SKILLS.flatMap((skill): Line[] => [
        { kind: 'links', links: [{ text: skill.name, href: go(skill.place) }] },
        { kind: 'body', text: skill.detail },
      ]),
      { kind: 'note', text: 'pick one to wander off the trail' },
    ],
  },
  ...skillBlocks,
  nowBlock,
  {
    stop: WORK_STOP, depth: 22, ...SIDE,
    lines: [
      { kind: 'heading', text: 'work' },
      ...PROJECTS.flatMap((project): Line[] => [
        { kind: 'links', links: [{ text: project.name, href: go(project.place) }] },
        { kind: 'body', text: project.detail },
      ]),
      { kind: 'note', text: 'pick one, or a board, for a closer look' },
    ],
  },
  ...projectBlocks,
  {
    stop: CONTACT_STOP, depth: 26, ...SIDE,
    lines: [
      { kind: 'heading', text: 'say hello' },
      { kind: 'body', text: 'got a project in mind? i do the design and the code myself, so you’d be talking to the person building it.' },
      { kind: 'links', links: [{ text: 'write to me right here', href: go('write-name') }] },
      {
        kind: 'links',
        links: [
          { text: 'email', href: `mailto:${EMAIL}` },
          { text: 'the studio', href: 'https://kyurkchiev.group' },
          { text: 'github', href: 'https://github.com/nnasko' },
          { text: 'linkedin', href: 'https://www.linkedin.com/in/atanas-kyurkchiev-36a609291/' },
        ],
      },
      { kind: 'links', links: [{ text: 'plant a flag', href: go('plant-flag') }, { text: 'send a postcard', href: POSTCARD }] },
      // How many of the trail's secrets this visitor has found so far. The scene fills it in.
      { kind: 'field', field: 'secrets', big: false, caret: false },
    ],
  },
  ...formBlocks,
  {
    // The guestbook: a name, and a little flag with it on goes in the ground at the top.
    stop: CONTACT_STOP, place: 'plant-flag', depth: 22, ...FORM,
    lines: [
      { kind: 'lead', text: 'leave a flag at the top' },
      { kind: 'field', field: 'flag', big: true, caret: true },
      { kind: 'note', text: 'your first name, then enter' },
      { kind: 'links', links: [{ text: 'plant it', href: FORM_NEXT }, BACK_TO_SUMMIT] },
    ],
  },
];

/**
 * The few words that pop up over a secret the first time it is found. Not one of BLOCKS: the
 * scene stands it wherever the secret is, facing the viewer, and takes it away again.
 */
export const SECRET_TOAST: Block = {
  stop: 0, align: 'center', width: 420, depth: 10,
  wide: { x: 0.5, y: 0.5, ax: 0.5, ay: 0.5 },
  narrow: { x: 0.5, y: 0.5, ax: 0.5, ay: 0.5 },
  lines: [{ kind: 'field', field: 'secrets', big: false, caret: false }],
};

/**
 * A few words that pop up over something that has more to say than a trick: a client's words
 * from a bottle, a name from a guestbook flag. Stood in the world the same way as the toast.
 */
export const CAPTION: Block = {
  stop: 0, align: 'center', width: 440, depth: 10,
  wide: { x: 0.5, y: 0.5, ax: 0.5, ay: 0.5 },
  narrow: { x: 0.5, y: 0.5, ax: 0.5, ay: 0.5 },
  lines: [{ kind: 'field', field: 'caption', big: false, caret: false }],
};
