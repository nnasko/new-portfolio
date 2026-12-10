// The words and the secrets of /cv, "the desk": one long desk the camera travels along, with a
// stop for each part of the CV. The facts come straight from app/cv/content.ts, so the desk, the
// plain page and the PDF cannot drift apart. Kept free of three.js so the page can read it
// without loading the 3D library.

import { CONTACT, EDUCATION, EXPERIENCE, EXTRAS, type Entry } from '../cv/content';
import type { Block, Line } from '../world/content';
import type { RoomContent } from './types';

/** The slot the count of secrets is written into. See the note in hireContent.ts. */
export const SECRETS_FIELD = 'secrets' as const;

/** Things on the desk that do something when clicked. Each one counts as a secret once found. */
export const CV_EGGS = [
  'cv-duck',
  'cv-lamp',
  'cv-mug',
  'cv-cube',
  'cv-laptop',
  'cv-house',
  'cv-plane',
  'cv-stopwatch',
  'cv-keys',
  'cv-globe',
  'cv-passport',
  'cv-dumbbell',
  'cv-snowglobe',
  'cv-plant',
] as const;

// The whole site is set in lower case. The CV's own wording is kept, only the capitals go.
const lower = (text: string): string => text.toLowerCase();

// Propped up on the desk to the left, like a card leaning on a book: it is aimed a little below
// the bottom of the screen and then lifted until it stands on the desk top. On a phone the camera
// looks down from higher up, and the words hang in front of the desk's edge, under the things
// they are about.
const CARD = {
  align: 'left',
  width: 540,
  wide: { x: 0.05, y: 0.99, ax: 0, ay: 1, yaw: -0.08, stand: true },
  narrow: { x: 0.065, y: 0.965, ax: 0, ay: 1, depth: 11 },
} satisfies Pick<Block, 'align' | 'width' | 'wide' | 'narrow'>;

// How far from the camera the words are. It goes with the viewpoints in scene/desk.ts: at this
// distance the bottom of the screen is about where the desk top is.
const DEPTH = 17.5;

/** One job as a block of its own. `index` counts from 0. */
function job(entry: Entry, index: number, stop: number): Block {
  return {
    stop, depth: DEPTH, ...CARD,
    lines: [
      { kind: 'note', text: `work experience, ${index + 1} of ${EXPERIENCE.length}` },
      { kind: 'lead', text: lower(entry.place) },
      { kind: 'strong', text: lower(entry.role) },
      { kind: 'note', text: lower(`${entry.dates}, ${entry.location}`) },
      ...entry.points.map((point): Line => ({ kind: 'body', text: lower(point) })),
    ],
  };
}

const [university, college] = EDUCATION;
const skill = (label: string): string => lower(EXTRAS.find((extra) => extra.label === label)?.text ?? '');

const FIRST_JOB = 2;
const AFTER_JOBS = FIRST_JOB + EXPERIENCE.length;

const BLOCKS: Block[] = [
  {
    stop: 0, depth: DEPTH, ...CARD,
    lines: [
      { kind: 'lead', text: 'atanas kyurkchiev' },
      { kind: 'heading', text: 'cv' },
      { kind: 'body', text: 'the short version is printed on the sheet. the long one is laid out along the desk.' },
      {
        kind: 'links',
        links: CONTACT.map((item) => ({
          // The addresses are long. On the desk each one goes by the name of the place it leads to.
          text: item.href.startsWith('mailto:') ? 'email' : item.text.split('.')[0],
          href: item.href,
        })),
      },
      { kind: 'links', links: [{ text: 'download as a pdf', href: '/cv.pdf' }] },
      { kind: 'note', text: 'scroll along the desk' },
    ],
  },
  {
    stop: 1, depth: DEPTH, ...CARD,
    lines: [
      { kind: 'heading', text: 'education' },
      { kind: 'strong', text: lower(university.place) },
      { kind: 'body', text: lower(`${university.role}, ${university.dates}`) },
      ...university.points.map((point): Line => ({ kind: 'note', text: lower(point) })),
      { kind: 'strong', text: lower(college.place) },
      { kind: 'body', text: lower(`${college.role}, ${college.dates}`) },
    ],
  },
  ...EXPERIENCE.map((entry, i) => job(entry, i, FIRST_JOB + i)),
  {
    stop: AFTER_JOBS, depth: DEPTH, ...CARD,
    lines: [
      { kind: 'heading', text: 'skills' },
      { kind: 'body', text: skill('Technical Skills') },
      { kind: 'note', text: 'one sticky note each, up on the board' },
    ],
  },
  {
    stop: AFTER_JOBS + 1, depth: DEPTH, ...CARD,
    lines: [
      { kind: 'heading', text: 'and the rest' },
      { kind: 'strong', text: 'languages' },
      { kind: 'body', text: skill('Languages') },
      { kind: 'strong', text: 'interests' },
      { kind: 'body', text: skill('Interests') },
      { kind: 'field', field: SECRETS_FIELD, big: false, caret: false },
      { kind: 'links', links: [{ text: 'download as a pdf', href: '/cv.pdf' }, { text: 'hire me', href: '/hire' }, { text: 'back to the trail', href: '/' }] },
    ],
  },
];

export const CV: RoomContent = { blocks: BLOCKS, stops: AFTER_JOBS + 2, eggs: CV_EGGS };
