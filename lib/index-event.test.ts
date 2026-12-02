import { describe, expect, it } from "vitest";
import { opFromCommit, shortDid, type Commit } from "./index-event";

const NSID = "com.kirbyjayes.bookshelf.experimental.review";
const DID = "did:plc:abcdefghijklmnopqrstuvwx";
const RKEY = "3l2s5xxv2ez2a";
const CID = "bafyreib2rxk3rh6kzwq";

const record = {
  $type: NSID,
  bookId: "OL45804W",
  title: "Fantastic Mr Fox",
  authors: ["Roald Dahl"],
  text: "Great.",
  createdAt: "2026-01-02T03:04:05.000Z",
};

const commit = (over: Partial<Commit> = {}): Commit => ({
  did: DID,
  collection: NSID,
  rkey: RKEY,
  operation: "create",
  cid: CID,
  record,
  ...over,
});

const del = { kind: "delete", did: DID, rkey: RKEY };

describe("opFromCommit", () => {
  it("upserts a valid create without optional keys", () => {
    const op = opFromCommit(commit());
    expect(op).toEqual({
      kind: "upsert",
      row: {
        did: DID,
        rkey: RKEY,
        cid: CID,
        bookId: "OL45804W",
        title: "Fantastic Mr Fox",
        authors: ["Roald Dahl"],
        text: "Great.",
        createdAt: "2026-01-02T03:04:05.000Z",
      },
    });
    if (op.kind !== "upsert") return;
    expect("coverId" in op.row).toBe(false);
    expect("rating" in op.row).toBe(false);
  });

  it("upserts an update carrying rating and coverId", () => {
    const op = opFromCommit(
      commit({ operation: "update", record: { ...record, rating: 4, coverId: 12 } }),
    );
    expect(op.kind).toBe("upsert");
    if (op.kind !== "upsert") return;
    expect(op.row.rating).toBe(4);
    expect(op.row.coverId).toBe(12);
  });

  it("maps a delete to a delete op", () => {
    expect(
      opFromCommit({ did: DID, collection: NSID, rkey: RKEY, operation: "delete" }),
    ).toEqual(del);
  });

  it("skips other collections", () => {
    expect(opFromCommit(commit({ collection: "app.bsky.feed.post" }))).toEqual({
      kind: "skip",
      reason: "collection",
    });
  });

  it("skips an invalid did", () => {
    expect(opFromCommit(commit({ did: "not-a-did" }))).toEqual({
      kind: "skip",
      reason: "did",
    });
  });

  it("skips an unknown operation", () => {
    expect(opFromCommit(commit({ operation: "frobnicate" }))).toEqual({
      kind: "skip",
      reason: "operation",
    });
  });

  describe("invalid create/update becomes a delete", () => {
    const { text: _text, ...noText } = record;
    const { $type: _type, ...noType } = record;
    const cases: [string, Partial<Commit>][] = [
      ["missing text", { record: noText }],
      ["rating 6", { record: { ...record, rating: 6 } }],
      ["bookId fails pattern", { record: { ...record, bookId: "abc" } }],
      ["createdAt rejected", { record: { ...record, createdAt: "2026-13-45T00:00:00Z" } }],
      ["missing $type", { record: noType }],
      ["non-TID rkey", { rkey: "not-a-tid" }],
      ["missing cid", { cid: undefined }],
      ["record undefined", { record: undefined }],
    ];
    for (const operation of ["create", "update"]) {
      for (const [name, over] of cases) {
        it(`${operation}: ${name}`, () => {
          const op = opFromCommit(commit({ operation, ...over }));
          expect(op).toEqual({
            kind: "delete",
            did: DID,
            rkey: over.rkey ?? RKEY,
          });
        });
      }
    }
  });

  it("drops unknown extra fields from the row", () => {
    const op = opFromCommit(commit({ record: { ...record, extra: { $link: "x" } } }));
    expect(op.kind).toBe("upsert");
    if (op.kind !== "upsert") return;
    expect("extra" in op.row).toBe(false);
  });

  it("omits $type and crosspost from the row", () => {
    const op = opFromCommit(
      commit({
        record: {
          ...record,
          crosspost: "at://did:plc:abcdefghijklmnopqrstuvwx/app.bsky.feed.post/3l2s5xxv2ez2a",
        },
      }),
    );
    expect(op.kind).toBe("upsert");
    if (op.kind !== "upsert") return;
    expect("$type" in op.row).toBe(false);
    expect("crosspost" in op.row).toBe(false);
  });
});

describe("shortDid", () => {
  it("shortens a long did", () => {
    expect(shortDid(DID)).toBe("did:plc:abcd…uvwx");
  });

  it("leaves a short id unchanged", () => {
    expect(shortDid("did:web:a.com")).toBe("did:web:a.com");
  });
});
