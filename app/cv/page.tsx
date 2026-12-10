import type { Metadata } from 'next';
import RoomPage from '../room/RoomPage';

export const metadata: Metadata = {
  title: 'cv',
  description:
    'CV of Atanas Kyurkchiev: computer science student at Lancaster University, junior front end developer and founder of Kyurkchiev Group.',
};

// The page is a 3D desk with the CV laid out along it. The CV as ordinary HTML lives in
// app/room/CvPlain.tsx, which is what screen readers get and what is shown if the scene cannot run.
export default function CV(): React.ReactElement {
  return <RoomPage room="cv" />;
}
