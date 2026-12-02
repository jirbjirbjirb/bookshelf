import { subscribeEvents, type CursorStore } from "@atcute/jetstream";
import { bookLookupSlot } from "./book-limit";
import { REVIEW_NSID } from "./config";
import { opFromCommit, type IndexOp } from "./index-event";
import { getBook } from "./openlibrary";
import {
  applyOp,
  type ApplyResult,
  cursorStore,
  nextPendingBook,
  retryBookLater,
  storeBook,
} from "./review-index";

// Node-only. Started once from instrumentation.ts and never awaited: it runs for the life of the process.

// us-east is nearest the Fly region (iad). A saved seq is only valid on the host that issued it, so the
// cursor is stored per host and changing this starts from the live tip.
const SERVICE =
  process.env.JETSTREAM_URL ?? "wss://jetstream.us-east.bsky.network";
const SUBSCRIBE_PATH = "/xrpc/network.bsky.jetstream.subscribeEvents";
const CURSOR_SAVE_INTERVAL_MS = 1_000;
const RESTART_DELAY_MS = 5_000;
const PROBE_TIMEOUT_MS = 5_000;
// Retries for an index write that throws (for example a transient SQLite I/O error): 0.25 s doubling,
// about 8 s in all, before the consumer stops and restarts from the saved cursor.
const APPLY_ATTEMPTS = 6;
const APPLY_FIRST_DELAY_MS = 250;
// The queue checks for work this often; the lookups themselves are paced by bookLookupSlot.
const BOOK_TICK_MS = 1_100;
const BOOK_RETRY_MS = 60_000;

export type IndexerStatus = {
  started: boolean;
  connected: boolean;
  lastEventAt: string | null;
};

const g = globalThis as unknown as {
  __bookshelfIndexer?: IndexerStatus;
};

export const indexerStatus = (): IndexerStatus =>
  g.__bookshelfIndexer ?? { started: false, connected: false, lastEventAt: null };

// A Jetstream server refuses a cursor below its replay floor with HTTP 400 CursorTooOld before the
// WebSocket upgrade. The client library cannot see that body and retries forever, so the same URL is
// fetched over plain HTTPS first: a usable cursor gets 426 (upgrade required), a stale one gets 400.
// Checked live on 2026-11-17. Anything else, including a network failure, keeps the cursor.
async function cursorTooOld(seq: number): Promise<boolean> {
  const url = new URL(SUBSCRIBE_PATH, SERVICE.replace(/^ws/, "http"));
  url.searchParams.set("collections", REVIEW_NSID);
  url.searchParams.set("cursor", String(seq));
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (res.status !== 400) {
      await res.body?.cancel();
      return false;
    }
    const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
    return body?.error === "CursorTooOld";
  } catch {
    return false;
  }
}

// load() runs before every connection attempt, including reconnects.
function sqliteCursor(): CursorStore {
  const store = cursorStore(SERVICE);
  return {
    async load() {
      const seq = store.get();
      if (seq === undefined) return undefined;
      if (await cursorTooOld(seq)) {
        // Decided 2026-11-17: fall back to the live tip. Reviews written in the gap are not indexed.
        console.warn(
          `jetstream cursor ${seq} is older than the replay window; resuming at the live tip. Reviews written in the gap are missing from the index.`,
        );
        store.clear();
        return undefined;
      }
      return seq;
    },
    save(seq) {
      store.set(seq);
    },
  };
}

async function consume(status: IndexerStatus): Promise<void> {
  const events = subscribeEvents({
    service: SERVICE,
    collections: [REVIEW_NSID],
    kinds: ["commit"],
    cursor: sqliteCursor(),
    // The library marks a seq for saving only once the loop below asks for the next event, so a saved
    // cursor always names an event already applied. On reconnect it drops any event at or below that
    // seq (node_modules/@atcute/jetstream/dist/subscribe-events.js), so nothing is replayed. An event
    // whose handling throws out of the loop is never marked, so after the restart in runForever it is
    // delivered again.
    cursorSaveInterval: CURSOR_SAVE_INTERVAL_MS,
    onConnectionOpen: () => {
      status.connected = true;
      console.log("jetstream connected");
    },
    onConnectionClose: () => {
      status.connected = false;
    },
    onConnectionError: (e) => {
      status.connected = false;
      console.error("jetstream connection error", e.message ?? e);
    },
    onError: (err) => console.error("jetstream error", err),
  });

  for await (const msg of events) {
    if (msg.$type !== "network.bsky.jetstream.subscribeEvents#commit") continue;
    status.lastEventAt = new Date().toISOString();
    const op = opFromCommit(msg);
    const result = await applyWithRetry(op, msg.rev, msg.did, msg.rkey);
    if (op.kind === "skip")
      console.warn("jetstream event skipped", op.reason, msg.did, msg.rkey);
    if (result === "norev")
      console.warn("jetstream event skipped: bad rev", msg.rev, msg.did, msg.rkey);
  }
}

// An event that still fails after the retries is thrown out of the consume loop rather than skipped,
// so its seq is never saved and it is delivered again after the restart. Skipping would lose it for
// good, and a lost delete leaves a deleted review on the book page. An event that always fails stalls
// the indexer; that shows as "connected": false on /api/health and in the logs.
async function applyWithRetry(
  op: IndexOp,
  rev: string,
  did: string,
  rkey: string,
): Promise<ApplyResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return applyOp(op, rev);
    } catch (err) {
      console.error(`index write failed (attempt ${attempt}/${APPLY_ATTEMPTS})`, did, rkey, err);
      if (attempt >= APPLY_ATTEMPTS) throw err;
      await new Promise((r) => setTimeout(r, APPLY_FIRST_DELAY_MS * 2 ** (attempt - 1)));
    }
  }
}

// The iterator ends on a cursor store failure or an index write that keeps failing; the library
// reconnects on its own otherwise.
async function runForever(status: IndexerStatus): Promise<void> {
  for (;;) {
    try {
      await consume(status);
    } catch (err) {
      console.error("jetstream consumer stopped; restarting", err);
    }
    status.connected = false;
    await new Promise((r) => setTimeout(r, RESTART_DELAY_MS));
  }
}

// Looks up one queued work key per tick, when a lookup slot is free (book page lookups share the
// pace). A null result means Open Library has no such work: that book's page is a 404 until the
// lookup is repeated an hour later. An outage leaves the book queued and tries again later.
function startBookQueue(): void {
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const bookId = nextPendingBook();
      if (!bookId) return;
      if (!(await bookLookupSlot(0))) return;
      const res = await getBook(bookId);
      if (res.ok) storeBook(bookId, res.value);
      else retryBookLater(bookId, Date.now() + BOOK_RETRY_MS);
    } catch (err) {
      console.error("book lookup failed", err);
    } finally {
      busy = false;
    }
  }, BOOK_TICK_MS).unref();
}

export function startIndexer(): void {
  if (g.__bookshelfIndexer) return; // once per process, even if register() runs again
  const status: IndexerStatus = { started: true, connected: false, lastEventAt: null };
  g.__bookshelfIndexer = status;
  console.log(`indexer starting on ${SERVICE}`);
  void runForever(status);
  startBookQueue();
}
