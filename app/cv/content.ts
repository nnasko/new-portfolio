// The CV, kept word for word in step with the PDF version (Atanas-Kyurkchiev-CV.pdf).
// Both the /cv page and the printable HTML behind the PDF download (app/api/cv/html) read from
// here, so the two cannot drift apart again.

export type Entry = {
  place: string;
  location: string;
  role: string;
  dates: string;
  points: string[];
};

export type Extra = {
  label: string;
  text: string;
};

// The phone number on the PDF is left out on purpose: the site has never shown it.
export const CONTACT = [
  { text: 'me@atanaskyurkchiev.info', href: 'mailto:me@atanaskyurkchiev.info' },
  {
    text: 'linkedin.com/in/atanas-kyurkchiev-36a609291',
    href: 'https://www.linkedin.com/in/atanas-kyurkchiev-36a609291/',
  },
  { text: 'github.com/nnasko', href: 'https://github.com/nnasko' },
] as const;

export const EDUCATION: Entry[] = [
  {
    place: 'Lancaster University',
    location: 'Lancaster, UK',
    role: 'BSc (Hons) Computer Science',
    dates: 'Oct 2025 – Jun 2028',
    points: [
      'Year 1 Average Grade: 61%',
      'Relevant Modules: Software Development, Fundamentals of Computer Science, Digital Systems, Professionalism in Practice, Entrepreneurship',
    ],
  },
  {
    place: 'Access Creative College',
    location: 'Norwich, UK',
    role: 'T Level in Software Development – Distinction (equivalent to AAA at A Level)',
    dates: 'Sep 2023 – Jun 2025',
    points: [],
  },
];

export const EXPERIENCE: Entry[] = [
  {
    place: 'Lancaster University',
    location: 'Lancaster, UK',
    role: 'Junior Front End Developer (Part-Time)',
    dates: 'Oct 2025 – Present',
    points: [
      'Delivered front-end work across 4 university projects, including iLancaster, the official student app used by 10,000+ students',
      'Built accessible, responsive React, Next.js and TypeScript interfaces in an Agile team alongside designers and back-end developers',
    ],
  },
  {
    place: 'Kyurkchiev Group',
    location: 'Norwich, UK',
    role: 'Founder & CEO',
    dates: 'Feb 2025 – Present',
    points: [
      'Founded a web agency delivering websites, e-commerce platforms and business automation to 15 clients, generating £12k in revenue',
      'Engineered PropScribe, an AI surveying platform converting site notes into RICS Home Survey reports, cutting report writing time from 6 hours to 45 minutes (SwiftUI, Next.js, Supabase, Stripe)',
    ],
  },
  {
    place: 'Surplush',
    location: 'Norwich, UK',
    role: 'Senior Lead Developer',
    dates: 'Nov 2024 – Present',
    points: [
      'Built the entire B2B platform connecting businesses with surplus supplies single-handedly, using Next.js, PostgreSQL and Prisma',
      'Scaled the platform to 60+ businesses processing around 90 orders a month',
    ],
  },
  {
    place: 'Engage Media',
    location: 'Norwich, UK',
    role: 'WordPress Developer',
    dates: 'Mar 2025',
    points: [
      'Developed 10 custom WordPress components for client websites',
      'Streamlined the development workflow, improving page load speed by 20%',
    ],
  },
];

export const EXTRAS: Extra[] = [
  {
    label: 'Technical Skills',
    text: 'JavaScript, TypeScript, React, Next.js, Node.js, Swift, SwiftUI, Python, PostgreSQL, Prisma, Supabase, Tailwind CSS, Git, Figma',
  },
  { label: 'Languages', text: 'Bulgarian (Native), English (Fluent)' },
  {
    label: 'Interests',
    text: 'Travel (recently spent a month travelling around Eastern Europe), swimming, weight training',
  },
];
