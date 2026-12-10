import type { Block } from '../world/content';

/** Which of the two indoor scenes a page shows. */
export type RoomId = 'hire' | 'cv';

/** Everything about a room that is not 3D: its words, how many stops they are spread over, and its secrets. */
export interface RoomContent {
  blocks: Block[];
  /** How many places the camera rests at on the way down the page. */
  stops: number;
  /** Ids of the things that can be found by clicking about. Shared with the count kept in the browser. */
  eggs: readonly string[];
}

/** "3 of 11 secrets found", the line each room shows somewhere in its scene. */
export function secretsLine(found: number, total: number): string {
  if (found === 0) return `${total} secrets are hidden in here`;
  if (found >= total) return `all ${total} secrets found. nice`;
  return `${found} of ${total} secrets found`;
}
