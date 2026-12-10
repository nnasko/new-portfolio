import type { Metadata } from 'next';
import RoomPage from '../room/RoomPage';

export const metadata: Metadata = {
  title: 'hire me',
  description:
    'Client work goes through Kyurkchiev Group, my web studio in Norwich: websites, e-commerce platforms and business automation.',
};

// The page is a small 3D studio. Its words as ordinary HTML live in app/room/HirePlain.tsx,
// which is what screen readers get and what is shown if the scene cannot run.
export default function HirePage(): React.ReactElement {
  return <RoomPage room="hire" />;
}
