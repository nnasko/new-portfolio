// Easter eggs: small hidden things to click on, on every 3D page. Which ones a visitor has
// found is remembered in their browser, so the count carries over from page to page and
// from one visit to the next.

const KEY = 'trail-secrets';

function read(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    // Private browsing, storage switched off, or something else wrote to the key: start empty.
    return [];
  }
}

/** The ids of every egg found so far, on any page. */
export function foundEggs(): Set<string> {
  return new Set(read());
}

/** Marks an egg as found. Returns true the first time, false if it had been found before. */
export function findEgg(id: string): boolean {
  const found = read();
  if (found.includes(id)) return false;
  try {
    window.localStorage.setItem(KEY, JSON.stringify([...found, id]));
  } catch {
    // Nowhere to keep it. The egg still does its trick, it just will not be remembered.
  }
  return true;
}

/** How many of a page's eggs have been found. */
export function countFound(ids: readonly string[]): number {
  const found = foundEggs();
  return ids.filter((id) => found.has(id)).length;
}
