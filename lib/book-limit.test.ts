import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Module state (the next free slot) is per import, so each test gets a fresh module.
let bookLookupSlot: typeof import("./book-limit").bookLookupSlot;
let SPACING: number;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  ({ bookLookupSlot, BOOK_LOOKUP_SPACING_MS: SPACING } = await import("./book-limit"));
});
afterEach(() => vi.useRealTimers());

it("gives the first slot at once", async () => {
  await expect(bookLookupSlot(0)).resolves.toBe(true);
});

it("refuses a second slot when the caller cannot wait", async () => {
  await bookLookupSlot(0);
  await expect(bookLookupSlot(0)).resolves.toBe(false);
});

it("makes a second caller wait one spacing", async () => {
  await bookLookupSlot(0);
  let done = false;
  const second = bookLookupSlot(SPACING).then((v) => ((done = true), v));
  await vi.advanceTimersByTimeAsync(SPACING - 1);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await expect(second).resolves.toBe(true);
});

it("does not reserve a slot it refuses", async () => {
  await bookLookupSlot(0);
  await bookLookupSlot(0); // refused
  await vi.advanceTimersByTimeAsync(SPACING);
  await expect(bookLookupSlot(0)).resolves.toBe(true);
});
