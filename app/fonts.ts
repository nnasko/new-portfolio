import { Fraunces, Inter } from 'next/font/google';

// The same two typefaces the 3D home page uses, shared here so the plain pages (cv, hire) match it.
// The settings mirror app/page.tsx on purpose: Next.js then serves one set of font files for both.
export const fraunces = Fraunces({
  subsets: ['latin'],
  style: ['normal', 'italic'],
  axes: ['opsz'],
  variable: '--font-fraunces',
});

export const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });
