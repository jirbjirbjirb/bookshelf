import type Database from "better-sqlite3";
import { isValidTid } from "@atproto/syntax";
import { getDb } from "./db";
import type { IndexOp, IndexRow } from "./index-event";
import type { Book } from "./openlibrary";

// SQLite side of the review index. The Jetstream consumer and the write-through path both call
// applyOp, so a review written here looks the same whichever path stored it first.

function prepare(db: Database.Database) {
  return {
    upsert: db.prepare(`
      INSERT INTO review (did, rkey, cid, book_id, title, authors, cover_id, text, rating, created_at)
      VALUES (@did, @rkey, @cid, @bookId, @title, @authors, @coverId, @text, @rating, @createdAt)
      ON CONFLICT (did, rkey) DO UPDATE SET
        cid = excluded.cid, book_id = excluded.book_id, title = excluded.title,
        authors = excluded.authors, cover_id = excluded.cover_id, text = excluded.text,
        rating = excluded.rating, created_at = excluded.created_at`),
    remove: db.prepare("DELETE FROM review WHERE did = ? AND rkey = ?"),
    revGet: db.prepare("SELECT rev FROM review_rev WHERE did = ? AND rkey = ?"),
    revSet: db.prepare(
      "INSERT OR REPLACE INTO review_rev (did, rkey, rev) VALUES (?, ?, ?)",
    ),
    queueBook: db.prepare(
      "INSERT OR IGNORE INTO book (book_id, status) VALUES (?, 'pending')",
    ),
    // One review per author: their newest by record key, and the page in record-key order, as profiles
    // use. Record keys are TIDs, which sort as text in time order.
    forBook: db.prepare(`
      SELECT did, rkey, cid, book_id, title, authors, cover_id, text, rating, created_at
      FROM review r
      WHERE book_id = ?
        AND rkey = (SELECT MAX(rkey) FROM review WHERE did = r.did AND book_id = r.book_id)
      ORDER BY rkey DESC
      LIMIT ?`),
    bookGet: db.prepare(
      "SELECT status, title, authors, cover_id, year, next_try_at FROM book WHERE book_id = ?",
    ),
    // Only books that still have reviews are looked up. An unknown book is looked up again once its
    // next_try_at passes, in case Open Library had not indexed a new work yet.
    nextPending: db.prepare(`
      SELECT book_id FROM book
      WHERE status IN ('pending', 'unknown') AND next_try_at <= ?
        AND EXISTS (SELECT 1 FROM review WHERE review.book_id = book.book_id)
      ORDER BY next_try_at LIMIT 1`),
    // Updates only: a row exists only for a book some review named (queueBook), so a book page visit
    // for any other id never adds a row.
    bookFound: db.prepare(`
      UPDATE book SET status = 'found', title = ?, authors = ?, cover_id = ?, year = ?
      WHERE book_id = ?`),
    bookUnknown: db.prepare(
      "UPDATE book SET status = 'unknown', next_try_at = ? WHERE book_id = ?",
    ),
    bookRetry: db.prepare(
      "UPDATE book SET next_try_at = ? WHERE book_id = ? AND status IN ('pending', 'unknown')",
    ),
    cursorGet: db.prepare("SELECT seq FROM jetstream_cursor WHERE service = ?"),
    cursorSet: db.prepare(
      "INSERT OR REPLACE INTO jetstream_cursor (service, seq) VALUES (?, ?)",
    ),
    cursorDel: db.prepare("DELETE FROM jetstream_cursor WHERE service = ?"),
  };
}

let cached: ReturnType<typeof prepare> | undefined;
let cachedFor: unknown;

function stmts() {
  const db = getDb();
  if (!cached || cachedFor !== db) {
    cached = prepare(db);
    cachedFor = db;
  }
  return cached;
}

// rev is the repo revision of the commit that made the change. A change at or below the rev already
// applied for that record is older than what the index holds, so it is ignored and reported as
// "stale". A missing or malformed rev cannot be ordered, so the change is not applied ("norev").
export type ApplyResult = "applied" | "stale" | "norev" | "skip";

export function applyOp(op: IndexOp, rev: string | undefined): ApplyResult {
  if (op.kind === "skip") return "skip";
  if (!rev || !isValidTid(rev)) return "norev";
  const s = stmts();
  const key = op.kind === "upsert" ? op.row : op;
  return getDb().transaction((): ApplyResult => {
    const stored = (s.revGet.get(key.did, key.rkey) as { rev: string } | undefined)?.rev;
    if (stored !== undefined && stored >= rev) return "stale";
    s.revSet.run(key.did, key.rkey, rev);
    if (op.kind === "delete") {
      s.remove.run(op.did, op.rkey);
      return "applied";
    }
    const r = op.row;
    s.upsert.run({
      ...r,
      authors: JSON.stringify(r.authors),
      coverId: r.coverId ?? null,
      rating: r.rating ?? null,
    });
    s.queueBook.run(r.bookId);
    return "applied";
  })();
}

type ReviewDbRow = {
  did: string;
  rkey: string;
  cid: string;
  book_id: string;
  title: string;
  authors: string;
  cover_id: number | null;
  text: string;
  rating: number | null;
  created_at: string;
};

export const BOOK_PAGE_LIMIT = 100;

export function reviewsForBook(bookId: string): IndexRow[] {
  const rows = stmts().forBook.all(bookId, BOOK_PAGE_LIMIT) as ReviewDbRow[];
  return rows.map((r) => ({
    did: r.did,
    rkey: r.rkey,
    cid: r.cid,
    bookId: r.book_id,
    title: r.title,
    authors: JSON.parse(r.authors) as string[],
    ...(r.cover_id !== null && { coverId: r.cover_id }),
    text: r.text,
    ...(r.rating !== null && { rating: r.rating }),
    createdAt: r.created_at,
  }));
}

// Open Library's details for a work, as cached. "missing" means not looked up yet, or an unknown
// result old enough to look up again.
export type CachedBook =
  | { status: "found"; book: Book }
  | { status: "unknown" }
  | { status: "missing" };

export function cachedBook(bookId: string, now = Date.now()): CachedBook {
  const row = stmts().bookGet.get(bookId) as
    | {
        status: string;
        title: string | null;
        authors: string | null;
        cover_id: number | null;
        year: number | null;
        next_try_at: number;
      }
    | undefined;
  if (row?.status === "unknown")
    return row.next_try_at > now ? { status: "unknown" } : { status: "missing" };
  if (row?.status !== "found" || row.title === null) return { status: "missing" };
  return {
    status: "found",
    book: {
      id: bookId,
      title: row.title,
      authors: JSON.parse(row.authors ?? "[]") as string[],
      ...(row.cover_id !== null && { coverId: row.cover_id }),
      ...(row.year !== null && { year: row.year }),
    },
  };
}

// How long "no such work" is trusted. Open Library's search index can lag behind a new work.
export const UNKNOWN_RETRY_MS = 60 * 60 * 1000;

// Records a lookup result for a book some review named; any other id is ignored (see bookFound). A
// null book means Open Library has no such work, which is looked up again after UNKNOWN_RETRY_MS.
export function storeBook(bookId: string, book: Book | null, now = Date.now()): void {
  const s = stmts();
  if (!book) s.bookUnknown.run(now + UNKNOWN_RETRY_MS, bookId);
  else
    s.bookFound.run(
      book.title,
      JSON.stringify(book.authors),
      book.coverId ?? null,
      book.year ?? null,
      bookId,
    );
}

export function nextPendingBook(now = Date.now()): string | undefined {
  return (stmts().nextPending.get(now) as { book_id: string } | undefined)
    ?.book_id;
}

export function retryBookLater(bookId: string, at: number): void {
  stmts().bookRetry.run(at, bookId);
}

export const cursorStore = (service: string) => ({
  get: (): number | undefined =>
    (stmts().cursorGet.get(service) as { seq: number } | undefined)?.seq,
  set: (seq: number): void => void stmts().cursorSet.run(service, seq),
  clear: (): void => void stmts().cursorDel.run(service),
});
