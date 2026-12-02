// One pace for every Open Library work lookup this process makes: the indexer's book queue and book
// page cache misses. Open Library allows about 1 request/second for this User-Agent (NOTES.md,
// Sprint 3). Search (lib/openlibrary.ts searchBooks) is user-driven, has its own cache and is not
// paced here.
export const BOOK_LOOKUP_SPACING_MS = 1_100;

let nextSlot = 0;

// Reserves the next free slot and waits for it. Returns false without reserving anything when that
// slot is more than maxWaitMs away, so a burst of page views fails fast instead of queueing up.
export async function bookLookupSlot(maxWaitMs: number, now = Date.now()): Promise<boolean> {
  const at = Math.max(now, nextSlot);
  if (at - now > maxWaitMs) return false;
  nextSlot = at + BOOK_LOOKUP_SPACING_MS;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
  return true;
}
