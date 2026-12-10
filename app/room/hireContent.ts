// The words and the secrets of /hire, "the studio": a small Kyurkchiev Group office the camera
// glides through. Kept free of three.js so the page can read it without loading the 3D library.

import type { Block } from '../world/content';
import type { RoomContent } from './types';

const STUDIO = 'https://kyurkchiev.group';
const EMAIL = 'me@atanaskyurkchiev.info';

// The line of 3D text that shows how many secrets have been found. It is a "field" line, the one
// kind of line whose words can change after it is built, under the same live name the home page
// uses for its own count.
export const SECRETS_FIELD = 'secrets' as const;

/** Things in the office that do something when clicked. Each one counts as a secret once found. */
export const HIRE_EGGS = [
  'hire-dot',
  'hire-cat',
  'hire-lights',
  'hire-plant',
  'hire-clock',
  'hire-coffee',
  'hire-globe',
  'hire-balloon',
  'hire-screen',
  'hire-chair',
  'hire-book',
] as const;

// Standing on the floor to the left, turned a little towards the viewer. On a phone: face on,
// low down and nearer, so the room stays in view above the words.
const FLOOR = {
  align: 'left',
  width: 500,
  wide: { x: 0.055, y: 0.93, ax: 0, ay: 1, yaw: -0.12, stand: true },
  narrow: { x: 0.065, y: 0.955, ax: 0, ay: 1, stand: true, depth: 9, sink: 0.06 },
} satisfies Pick<Block, 'align' | 'width' | 'wide' | 'narrow'>;

const BLOCKS: Block[] = [
  {
    // Outside the room, which is seen whole, like a doll's house with the front wall taken off.
    stop: 0, depth: 17, ...FLOOR,
    wide: { x: 0.055, y: 0.93, ax: 0, ay: 1, yaw: -0.1 },
    narrow: { x: 0.065, y: 0.955, ax: 0, ay: 1 },
    lines: [
      { kind: 'heading', text: 'hire me' },
      { kind: 'body', text: 'this is my personal site. client work goes through kyurkchiev group, my web studio in norwich.' },
      { kind: 'note', text: 'scroll to come in' },
    ],
  },
  {
    // At the desk.
    stop: 1, depth: 13, ...FLOOR,
    lines: [
      { kind: 'heading', text: 'the studio' },
      { kind: 'body', text: 'the studio builds websites, online shops and automation for businesses. 15 clients so far.' },
      { kind: 'note', text: 'some of the things in this room do something if you click them.' },
    ],
  },
  {
    // Written on the blackboard: the text hangs just in front of it rather than standing on the floor.
    // The depths put the words a hand's width in front of the slate, from where the camera stands
    // on a wide screen and on a phone. They go with the viewpoints in scene/studio.ts.
    stop: 2, align: 'left', width: 430, depth: 16.15,
    wide: { x: 0.5, y: 0.5, ax: 0.5, ay: 0.5 },
    narrow: { x: 0.5, y: 0.47, ax: 0.5, ay: 0.5, depth: 18.35 },
    lines: [
      { kind: 'lead', text: 'quotes and prices' },
      { kind: 'body', text: 'those live on the studio site, where you can get:' },
      { kind: 'strong', text: 'an instant estimate' },
      { kind: 'strong', text: 'the service packages' },
      { kind: 'strong', text: 'a project planner' },
      { kind: 'links', links: [{ text: 'visit kyurkchiev.group', href: STUDIO }] },
    ],
  },
  {
    // The sofa corner by the window.
    stop: 3, depth: 13, ...FLOOR,
    lines: [
      { kind: 'heading', text: 'say hello' },
      {
        kind: 'body',
        text: 'if you want to work on something together, or just talk tech, email me.',
      },
      { kind: 'links', links: [{ text: EMAIL, href: `mailto:${EMAIL}` }] },
      { kind: 'field', field: SECRETS_FIELD, big: false, caret: false },
      { kind: 'links', links: [{ text: 'back to the trail', href: '/' }, { text: 'my cv', href: '/cv' }] },
    ],
  },
];

export const HIRE: RoomContent = { blocks: BLOCKS, stops: 4, eggs: HIRE_EGGS };
