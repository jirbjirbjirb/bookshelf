import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { IndexOp, IndexRow } from "./index-event";

// A scratch SQLite file per run. getDb reads DB_FILE on first use, so it is set before the import.
const dir = mkdtempSync(join(tmpdir(), "bookshelf-index-"));
process.env.DB_FILE = join(dir, "test.db");
const { getDb } = await import("./db");
const idx = await import("./review-index");

const DID = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const RKEY = "3kaaaaaaaaaa2";
const REV1 = "3kbbbbbbbbbb2";
const REV2 = "3kbbbbbbbbbb3";
const REV3 = "3kbbbbbbbbbb4";
const BOOK = "OL45804W";

const row = (text: string, bookId = BOOK): IndexRow => ({
  did: DID,
  rkey: RKEY,
  cid: "bafyreia",
  bookId,
  title: "From the record",
  authors: ["A"],
  text,
  createdAt: "2026-11-30T00:00:00.000Z",
});
const upsert = (text: string, bookId?: string): IndexOp => ({
  kind: "upsert",
  row: row(text, bookId),
});
const del: IndexOp = { kind: "delete", did: DID, rkey: RKEY };
const texts = () => idx.reviewsForBook(BOOK).map((r) => r.text);

beforeAll(() => {
  getDb();
});
afterAll(() => {
  getDb().close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  getDb().exec("DELETE FROM review; DELETE FROM review_rev; DELETE FROM book;");
});

describe("applyOp ordering by rev", () => {
  it("applies a first change and a newer one", () => {
    expect(idx.applyOp(upsert("v1"), REV1)).toBe("applied");
    expect(idx.applyOp(upsert("v2"), REV2)).toBe("applied");
    expect(texts()).toEqual(["v2"]);
  });

  it("ignores an older update arriving after a newer one", () => {
    idx.applyOp(upsert("v2"), REV2);
    expect(idx.applyOp(upsert("v1"), REV1)).toBe("stale");
    expect(texts()).toEqual(["v2"]);
  });

  it("ignores the same change delivered twice", () => {
    idx.applyOp(upsert("v1"), REV1);
    expect(idx.applyOp(upsert("v1"), REV1)).toBe("stale");
  });

  it("keeps a delete when a lagging create arrives after it", () => {
    idx.applyOp(upsert("v1"), REV1);
    idx.applyOp(del, REV2);
    expect(idx.applyOp(upsert("v1"), REV1)).toBe("stale");
    expect(texts()).toEqual([]);
  });

  it("keeps a delete that arrives before its create", () => {
    idx.applyOp(del, REV2);
    expect(idx.applyOp(upsert("v1"), REV1)).toBe("stale");
    expect(texts()).toEqual([]);
  });

  it("ignores an older delete after a newer update", () => {
    idx.applyOp(upsert("v3"), REV3);
    expect(idx.applyOp(del, REV2)).toBe("stale");
    expect(texts()).toEqual(["v3"]);
  });

  it("does not apply a change without a usable rev", () => {
    expect(idx.applyOp(upsert("v1"), undefined)).toBe("norev");
    expect(idx.applyOp(upsert("v1"), "")).toBe("norev");
    expect(idx.applyOp(upsert("v1"), "not-a-tid")).toBe("norev");
    expect(texts()).toEqual([]);
  });

  it("reports a skip op without touching the index", () => {
    expect(idx.applyOp({ kind: "skip", reason: "collection" }, REV1)).toBe("skip");
  });
});

describe("book cache", () => {
  const found = { id: BOOK, title: "Children of Time", authors: ["Adrian Tchaikovsky"] };

  it("does not add a row for a book no review names", () => {
    idx.storeBook("OL1W", found);
    idx.storeBook("OL2W", null);
    expect(idx.cachedBook("OL1W")).toEqual({ status: "missing" });
    expect(idx.cachedBook("OL2W")).toEqual({ status: "missing" });
    const n = getDb().prepare("SELECT COUNT(*) AS n FROM book").get() as { n: number };
    expect(n.n).toBe(0);
  });

  it("stores a lookup result for a reviewed book", () => {
    idx.applyOp(upsert("v1"), REV1);
    idx.storeBook(BOOK, found);
    expect(idx.cachedBook(BOOK)).toEqual({ status: "found", book: found });
  });

  it("trusts an unknown result only until the retry time", () => {
    idx.applyOp(upsert("v1"), REV1);
    const now = 1_000_000;
    idx.storeBook(BOOK, null, now);
    expect(idx.cachedBook(BOOK, now + 1)).toEqual({ status: "unknown" });
    expect(idx.cachedBook(BOOK, now + idx.UNKNOWN_RETRY_MS)).toEqual({ status: "missing" });
  });

  it("queues an unknown book again after the retry time", () => {
    idx.applyOp(upsert("v1"), REV1);
    const now = 1_000_000;
    idx.storeBook(BOOK, null, now);
    expect(idx.nextPendingBook(now + 1)).toBeUndefined();
    expect(idx.nextPendingBook(now + idx.UNKNOWN_RETRY_MS)).toBe(BOOK);
  });

  it("does not queue a book whose reviews are all gone", () => {
    idx.applyOp(upsert("v1"), REV1);
    expect(idx.nextPendingBook()).toBe(BOOK);
    idx.applyOp(del, REV2);
    expect(idx.nextPendingBook()).toBeUndefined();
  });
});
