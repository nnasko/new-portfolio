import { Fraunces, Inter } from 'next/font/google';
import { loadWorldData } from './world/data';
import WorldPage from './world/WorldPage';

// The weather, the GitHub activity and the guestbook are fetched on the server and kept for a
// quarter of an hour, so a visit never waits on three other websites.
export const revalidate = 900;

// Variable font, so one file covers every weight from the light body text to the black headings.
const fraunces = Fraunces({
  subsets: ['latin'],
  style: ['normal', 'italic'],
  axes: ['opsz'],
  variable: '--font-fraunces',
});

// Only the loading screen is set in this one.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });

export default async function Home(): Promise<React.ReactElement> {
  const data = await loadWorldData();
  return (
    <div className={`${fraunces.variable} ${inter.variable} font-[family-name:var(--font-fraunces)]`}>
      <WorldPage data={data} />
    </div>
  );
}
